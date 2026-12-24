/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseDesign } from '../out/forms.js';
import { issueMember } from '../runtime/access.mjs';
import { endpoint } from '../test/http.mjs';

// Read the exported design unchanged. Member tokens and example records exist only in the temporary database.
const design = parseDesign(JSON.parse(readFileSync(process.argv[2], 'utf8')));
const { access, site } = design.app;
assert.equal(site.pages.length, 79);
using directory = mkdtempDisposableSync(join(tmpdir(), 'estate-check-'));
const filename = join(directory.path, 'records.sqlite');
{
	const { finance, repair } = await exercise();
	using reopened = new DatabaseSync(filename);
	const api = endpoint(reopened, design);
	assert.equal((await api('/api/invoices/1', 200, finance)).field8, 'Paid');
	assert.equal((await api('/api/requests/1', 200, repair)).field10, 'Valve replaced');
	assert.equal((await api('/api/invoices/1/history', 200, finance)).length, 1);
	assert.equal((await api('/api/requests/1/history', 200, repair)).length, 3);
	console.log('SQLite 重开后核销、维修结果及 4 条流转历史通过');
}

/** Exercise the real HTTP handler. Numeric field IDs are the exported column keys, including gaps after removal. */
async function exercise() {
	using database = new DatabaseSync(filename);
	const api = endpoint(database, design);
	const member = (name, organization = '默认组织') => issueMember(database, access, organization + name,
		access.organizations.find(org => org.name === organization).id, access.roles.find(role => role.name === name).id);
	const ops = member('运营');
	const finance = member('财务');
	const repair = member('维修');
	const other = member('运营', '隔离测试');
	const create = (table, values) => api('/api/' + table, 201, ops, 'POST', values);
	// Verify the projected site, not just the grants stored by the editor.
	const pagesFor = async token => (await api('/api/schema', 200, token)).site.pages;
	const operations = await pagesFor(ops);
	const billing = await pagesFor(finance);
	const maintenance = await pagesFor(repair);
	assert.deepEqual(operations.map(page => page.meta.name), ['All Properties', 'Add Property', 'Units', 'Tenants', 'Add Tenant',
		'Leases', 'Create Lease', 'Maintenance Requests', 'New Request', 'Vendors', 'Invoices']);
	assert.deepEqual(billing.map(page => page.meta.name), ['Rent Collection', 'Payments', 'Record Payment', 'Invoices']);
	assert.deepEqual(maintenance.map(page => page.meta.name), ['Maintenance Requests', 'Work Orders']);
	const withOption = (pages, option) => pages.filter(page => page.components[0].children.some(node => node.props[option])).map(page => page.meta.name);
	assert.deepEqual(withOption(operations, 'data-open-on-entry'), ['Add Property', 'Add Tenant', 'Create Lease', 'New Request']);
	assert.deepEqual(withOption(billing, 'data-start-filter'), ['Rent Collection', 'Record Payment']);
	assert.deepEqual(withOption(billing, 'data-create'), []);
	assert.deepEqual(withOption(maintenance, 'data-create'), []);
	console.log('三角色页面范围、办理筛选及新增入口通过');
	await api('/api/properties', 401);
	const property = await create('properties', { field1: 'Park' });
	const room = { field1: 'A-101', field2: property.id, field9: 2000 };
	await api('/api/properties/1', 404, other);
	await api('/api/units', 400, other, 'POST', room);
	const unit = await create('units', room);
	const tenant = await create('tenants', { field1: 'Test', field2: '1234' });
	assert.equal((await api('/api/tenants/1', 200, repair)).field2, undefined);
	const lease = await create('leases', { field1: 'L1', field2: tenant.id, field4: unit.id,
		field5: '2027-01-01T00:00', field6: '2028-01-01T00:00', field7: 2000 });
	console.log('租约关联、匿名拒绝、跨组织隔离和字段隐藏通过');
	const invoice = await create('invoices', { field1: 'I1', field2: lease.id, field6: 2000, field7: '2027-01-05T12:00' });
	assert.equal(invoice.field8, 'Pending');
	const pay = '/api/invoices/1/transitions/step1';
	const payment = { fields: { field3: 'P1', field4: 'Transfer' } };
	await api(pay, 403, ops, 'POST', payment);
	await api(pay, 400, finance, 'POST', { fields: { field4: 'Transfer' } });
	assert.equal((await api(pay, 200, finance, 'POST', payment)).field8, 'Paid');
	await api(pay, 409, finance, 'POST', payment);
	assert.deepEqual(await api('/api/invoices?field8=Pending', 200, finance), []);
	assert.equal((await api('/api/invoices?field8=Paid', 200, finance))[0].field3, 'P1');
	await api('/api/invoices/1', 403, repair);
	console.log('整单核销、缺凭证、越权和重复操作校验通过');
	const vendor = await create('vendors', { field1: 'Plumbing' });
	const request = await create('requests', { field1: 'R1', field2: 'Leak', field3: unit.id, field4: tenant.id });
	assert.equal(request.field9, 'Open');
	const step = '/api/requests/1/transitions/step';
	await api(step + '2', 409, repair, 'POST');
	await api(step + '1', 400, repair, 'POST');
	assert.equal((await api(step + '1', 200, repair, 'POST', { fields: { field7: vendor.id } })).field9, 'Assigned');
	assert.equal((await api(step + '2', 200, repair, 'POST')).field9, 'In Progress');
	await api(step + '3', 400, repair, 'POST');
	assert.equal((await api(step + '3', 200, repair, 'POST', { fields: { field10: 'Valve replaced' } })).field9, 'Completed');
	console.log('维修派单、开工、完工、必填及跳步拒绝通过');
	return { finance, repair };
}
