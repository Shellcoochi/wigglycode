/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp, emptyApp, tablePageId, validateApplication } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { buildSource } from '../out/generation.js';
import { openApi } from '../out/openApi.js';
import { blankSitePage } from '../out/site.js';
import { expenseApproval } from '../out/starters.js';

const body = response => response.content['application/json'].schema;
const token = { bearerAuth: [] };

test('启用访问权限时仅已授权的公开读接口允许匿名请求，定义不泄露角色与组织', () => {
	const app = customerApp();
	app.access = {
		publicRoleId: 'publicReader',
		roles: [{ id: 'publicReader', name: '访客', grants: [{ pageId: tablePageId('customers'), actions: ['view'] }] }],
		organizations: [{ id: 'office', name: '内部部门', roleIds: [] }]
	};
	const spec = openApi(validateApplication(app));
	const { paths } = spec;
	assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
	assert.deepEqual(spec.security, [token]);
	assert.deepEqual(paths['/health'].get.security, []);
	for (const path of ['/auth/session', '/api/schema', '/forms.json', '/api/customers', '/api/customers/{id}', '/api/customers/count']) {
		const { security, responses } = paths[path].get;
		assert.deepEqual(security, [{}, token], path);
		assert.ok(responses[401] && responses[403]);
	}
	for (const operation of [
		paths['/api/followups'].get, paths['/api/followups/count'].get, paths['/api/customers/export'].get,
		paths['/api/customers'].post, paths['/api/customers/{id}'].patch
	]) {
		assert.deepEqual(operation.security ?? spec.security, [token]);
		assert.ok(operation.responses[401] && operation.responses[403]);
	}
	const [guest, member] = body(paths['/auth/session'].get.responses[200]).oneOf;
	assert.ok(guest.required.includes('guest'));
	assert.deepEqual(member.properties.member.required, ['name', 'organization', 'role']);
	const publicGrant = guest.properties.grants.items.properties;
	assert.deepEqual(publicGrant.actions.items.enum, ['view']);
	assert.deepEqual(publicGrant.scope.enum, ['all']);
	assert.equal(publicGrant.writeFields.maxItems, 0);
	const grant = member.properties.grants.items;
	assert.deepEqual(grant.required, ['pageId', 'actions']);
	assert.deepEqual(grant.properties.actions.items.enum, ['view', 'open', 'export', 'create', 'update', 'disable', 'enable', 'order', 'manageOrders', 'fulfill']);
	assert.deepEqual(grant.properties.scope.enum, ['all', 'own', 'organization', 'subtree']);
	for (const key of ['readFields', 'writeFields']) {
		assert.equal(grant.properties[key].uniqueItems, true);
		assert.equal(grant.properties[key].items.type, 'string');
	}
	assert.doesNotMatch(JSON.stringify(spec), /publicReader|内部部门/);
});

test('列表、导出和详情使用单个逗号分隔的投影参数，计数只接收筛选条件', () => {
	const { paths } = openApi(customerApp());
	const list = paths['/api/customers'].get;
	const detail = paths['/api/customers/{id}'].get;
	const download = paths['/api/customers/export'].get;
	const count = paths['/api/customers/count'].get;
	const select = list.parameters.find(item => item.name === '$select');
	assert.equal(select.in, 'query');
	assert.equal(select.style, 'form');
	assert.equal(select.explode, false);
	assert.equal(select.schema.type, 'array');
	assert.equal(select.schema.minItems, 1);
	assert.equal(select.schema.uniqueItems, true);
	assert.deepEqual(select.schema.items.enum, ['id', 'createdAt', 'code', 'name', 'phone', 'active']);
	assert.deepEqual(detail.parameters, [select]);
	assert.deepEqual(download.parameters, list.parameters);
	assert.deepEqual(body(download.responses[200]), { type: 'array', items: body(detail.responses[200]) });
	assert.deepEqual(body(list.responses[200]), body(download.responses[200]));
	assert.deepEqual(count.parameters, list.parameters.filter(item => !['$select', '$limit', '$before'].includes(item.name)));
	assert.deepEqual(body(count.responses[200]).required, ['count']);
	assert.deepEqual(body(count.responses[200]).properties.count, { type: 'integer', minimum: 0 });
	for (const operation of [list, detail, download, count]) {
		assert.ok(operation.responses[400]);
		assert.equal(operation.responses[401], undefined);
	}
});

test('投影只保证系统字段，关联记录不可见时可返回 null，写入和查询仍须提供有效编号', () => {
	const app = customerApp();
	const plain = openApi(app).components.schemas['Record.followups'];
	assert.deepEqual(plain.required, ['id', 'createdAt']);
	assert.equal(plain.properties.customerId.type, 'integer');
	app.access = { roles: [], organizations: [] };
	const { paths, components: { schemas } } = openApi(validateApplication(app));
	const row = schemas['Record.followups'];
	assert.deepEqual(row.required, ['id', 'createdAt']);
	assert.deepEqual(row.properties.customerId.type, ['integer', 'null']);
	assert.equal(row.properties.content.type, 'string');
	assert.deepEqual(row.properties.owner.type, ['string', 'null']);
	assert.deepEqual(schemas['Create.followups'].required, ['customerId', 'content']);
	for (const key of ['Create.followups', 'Patch.followups']) {
		assert.equal(schemas[key].properties.customerId.type, 'integer');
	}
	assert.equal(paths['/api/followups'].get.parameters.find(item => item.name === 'customerId').schema.type, 'integer');
});

test('启用状态保留旧版匿名写入，开启权限后只能经专用操作修改', () => {
	const app = customerApp();
	const legacy = openApi(app);
	assert.equal(legacy.security, undefined);
	assert.equal(legacy.components.schemas['Create.customers'].properties.active.default, true);
	assert.equal(legacy.components.schemas['Patch.customers'].properties.active.type, 'boolean');
	app.access = { roles: [], organizations: [] };
	const spec = openApi(validateApplication(app));
	const schemas = spec.components.schemas;
	assert.equal(schemas['Record.customers'].properties.active.readOnly, true);
	assert.equal(schemas['Create.customers'].properties.active, undefined);
	assert.equal(schemas['Patch.customers'].properties.active, undefined);
	assert.deepEqual(schemas['Create.customers'].required, ['code', 'name']);
	assert.ok(spec.paths['/api/customers/{id}/disable'].post.responses[403]);
	assert.equal(spec.paths['/api/followups/{id}/disable'], undefined);
	assert.equal(spec.paths['/api/customers/{id}/history'], undefined);
	assert.equal(spec.paths['/api/customers/{id}/actions'], undefined);
});

test('报销流程声明状态枚举、独立流转与只读审批历史，未登录时可先探测会话', () => {
	const spec = openApi(expenseApproval());
	const { paths, components: { schemas } } = spec;
	const session = body(paths['/auth/session'].get.responses[200]);
	assert.deepEqual(session.oneOf[0].required, ['required']);
	assert.equal(session.oneOf[0].properties.required.const, true);
	const status = schemas['Record.expenses'].properties.status;
	assert.equal(status.readOnly, true);
	assert.equal(status.default, '草稿');
	assert.equal(status.type, 'string');
	assert.deepEqual(status.enum, ['草稿', '待审批', '已通过']);
	for (const key of ['Create.expenses', 'Patch.expenses']) {
		assert.equal(schemas[key].properties.status, undefined);
		assert.equal(schemas[key].additionalProperties, false);
	}
	const action = paths['/api/expenses/{id}/transitions/{transitionId}'];
	assert.deepEqual(action.parameters.map(item => item.name), ['id', 'transitionId']);
	assert.deepEqual(action.parameters[1].schema.enum, ['submit', 'approve', 'return']);
	assert.equal(action.post.requestBody, undefined);
	assert.equal(body(action.post.responses[200]).$ref, '#/components/schemas/Record.expenses');
	for (const code of [401, 403, 404, 409, 422]) { assert.ok(action.post.responses[code]); }
	const history = paths['/api/expenses/{id}/history'].get;
	assert.deepEqual(history.security ?? spec.security, [token]);
	assert.equal(body(history.responses[200]).items.$ref, '#/components/schemas/HistoryEntry');
	assert.deepEqual(schemas.HistoryEntry.required, ['id', 'createdAt', 'member', 'organization', 'role', 'action', 'from', 'to']);
	const available = paths['/api/expenses/{id}/actions'];
	assert.deepEqual(available.parameters.map(item => item.name), ['id']);
	assert.deepEqual(available.get.security ?? spec.security, [token]);
	assert.deepEqual(body(available.get.responses[200]).items, action.parameters[1].schema);
	assert.equal(body(available.get.responses[200]).uniqueItems, true);
	for (const code of [401, 403, 404]) { assert.ok(available.get.responses[code]); }
});

test('回填和流程专属字段禁止普通写入，流转请求按操作声明可填值和合并后的必填约束', () => {
	const app = expenseApproval();
	const directory = customerApp();
	app.tables.push(directory.tables[0]);
	app.pages.push(directory.pages[0]);
	app.access.roles[0].grants.push({ pageId: tablePageId('customers'), actions: ['view'] });
	const [expenses] = app.tables;
	expenses.form = { lookups: [{
		field: 'applicant', tableId: 'customers', match: 'code', assign: [{ source: 'name', target: 'purpose' }], checks: []
	}] };
	const flow = expenses.workflow;
	flow.nodeOnly = ['notes'];
	app.pages[0].fields = app.pages[0].fields.filter(id => id !== 'notes');
	Object.assign(flow.transitions[1], { handler: 'organization', fields: ['notes'], required: ['notes'] });
	flow.transitions[2].fields = ['amount', 'notes'];
	const { paths, components: { schemas } } = openApi(validateApplication(app));
	assert.deepEqual(schemas['Create.expenses'].required, ['applicant', 'amount']);
	for (const id of ['purpose', 'notes']) {
		assert.equal(schemas['Record.expenses'].properties[id].readOnly, true);
		assert.equal(schemas['Create.expenses'].properties[id], undefined);
		assert.equal(schemas['Patch.expenses'].properties[id], undefined);
	}
	const { requestBody, responses } = paths['/api/expenses/{id}/transitions/{transitionId}'].post;
	assert.equal(requestBody.required, false);
	assert.deepEqual(body(requestBody).required, ['fields']);
	assert.equal(body(requestBody).additionalProperties, false);
	const variants = body(requestBody).properties.fields.anyOf;
	assert.equal(variants.length, 2);
	const [approve, sendBack] = variants;
	assert.match(approve.title, /approve/);
	assert.match(approve.description, /notes/);
	assert.deepEqual(Object.keys(approve.properties), ['notes']);
	assert.equal(approve.properties.notes.type, 'string');
	assert.equal(approve.properties.notes.readOnly, undefined);
	assert.equal(approve.required, undefined);
	assert.equal(approve.additionalProperties, false);
	assert.equal(sendBack.properties.amount.type, 'number');
	assert.deepEqual(sendBack.properties.notes.type, ['string', 'null']);
	for (const code of [400, 403, 409, 413, 415, 422]) { assert.ok(responses[code]); }
	assert.ok(!schemas.HistoryEntry.required.includes('changes'));
	assert.deepEqual(schemas.HistoryEntry.properties.changes.additionalProperties.type, ['string', 'number', 'boolean', 'null']);
});

test('纯门户构建产物保留页面、会话和健康检查，表单为空且没有业务接口', async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-openapi-'));
	const site = { accent: '#123456', footer: '联系', pages: [blankSitePage('首页')], header: { brand: '工作室', sticky: true } };
	const design = materialize({ ...emptyApp(), site });
	const { files } = await buildSource(join(import.meta.dirname, '..'), process.execPath, directory.path, 'portal', design);
	const spec = JSON.parse(files['openapi.json']);
	assert.deepEqual(spec.tags, []);
	assert.deepEqual(Object.keys(spec.paths).sort(), ['/api/schema', '/auth/session', '/forms.json', '/health']);
	assert.equal(body(spec.paths['/auth/session'].get.responses[200]).properties.required.const, false);
	const schema = body(spec.paths['/api/schema'].get.responses[200]);
	assert.ok(schema.required.includes('site'));
	const header = schema.properties.site.properties.header;
	assert.equal(header.properties.sticky.type, 'boolean');
	assert.equal(header.properties.brand.type, 'string');
	assert.equal(header.additionalProperties, false);
	assert.deepEqual(body(spec.paths['/forms.json'].get.responses[200]).properties, {});
	assert.deepEqual(JSON.parse(files['public/forms.json']), {});
});
