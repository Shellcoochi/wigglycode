/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { customerApp, tablePageId, validateApplication } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { cardField, collectionBlock, siteBlock } from '../out/site.js';
import { storefront } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

const products = '/api/products';

/** Include explicit references to the internal field in each source of public metadata. */
test('同一张商品表只对店员显示进价、管理页、写入表单和导出入口', async () => {
	using database = new DatabaseSync(':memory:');
	const app = storefront();
	const [table] = app.tables;
	const [binding] = app.pages;
	binding.path = 'staff/products';
	binding.display = '{{name}} · {{cost}}';
	const [home] = app.site.pages;
	home.meta.path = 'catalog';
	const cards = collectionBlock('cards', table, undefined, ['name']);
	cards.children.push(cardField(table.fields.find(field => field.id === 'cost')));
	home.components[0].children.push(cards, collectionBlock('board', table, 'cost'), siteBlock('button', tablePageId(table.id)));
	const design = materialize(app);
	const api = endpoint(database, design);
	const [members, staff] = app.access.organizations;
	const buyer = issueMember(database, app.access, '会员', members.id, members.roleIds[0]);
	const staffToken = issueMember(database, app.access, '店员', staff.id, staff.roleIds[0]);
	const item = { name: '咖啡壶', price: 278, cost: 138.79, stock: 4 };
	const row = await api(products, 201, staffToken, 'POST', item);
	assert.equal(row.cost, item.cost);
	const { cost, ...catalog } = row;
	const admin = await api('/api/schema', 200, staffToken);
	assert.equal(admin.pages[0].path, binding.path);
	assert.equal(admin.pages[0].display, binding.display);
	assert.match(JSON.stringify(await api('/forms.json', 200, staffToken)), /进价/);
	assert.deepEqual(await api(products + '/export?q=' + cost, 200, staffToken), [row]);
	for (const token of [undefined, buyer]) {
		const schema = await api('/api/schema', 200, token);
		assert.equal(schema.site.pages[0].meta.path, 'catalog');
		assert.equal(schema.pages[0].display, '');
		assert.doesNotMatch(JSON.stringify(schema), /cost|进价|staff\/products|table:products/);
		assert.deepEqual(await api('/forms.json', 200, token), {});
		assert.deepEqual(await api(products, 200, token), [catalog]);
		assert.deepEqual(await api(products + '/1', 200, token), catalog);
		assert.deepEqual(await api(products + '?q=' + cost, 200, token), []);
		assert.deepEqual(await api(products + '/count?q=' + cost, 200, token), { count: 0 });
		assert.deepEqual(await api(products + '/count?name=咖啡壶', 200, token), { count: 1 });
		for (const path of ['?cost=138.79', '/count?cost=138.79', '?%24select=cost', '/1?$select=name,cost', '/export']) {
			await api(products + path, 403, token);
		}
		await api(products, 403, token, 'POST', item);
		await api(products + '/1', 403, token, 'PATCH', { price: 0 });
		await api(products + '/1/disable', 403, token, 'POST');
	}
	for (const query of ['?$select=', '?$select=name,name', '?$select=name&$select=price', '?$select=missing']) {
		await api(products + query, 400);
	}
	assert.deepEqual(await api(products + '/1', 200, staffToken), row);
});

test('路径与页面标识分离，非站内地址、空段和管理页重名均拒绝发布', () => {
	const app = storefront();
	const [home] = app.site.pages;
	for (const invalid of ['https://example.org', 'shop/', 'shop//list', '../admin', 'shop?x', '#/shop']) {
		home.meta.path = invalid;
		assert.throws(() => validateApplication(app), /路径/);
	}
	home.meta.path = 'store/Products';
	app.pages[0].path = 'store/products';
	assert.throws(() => validateApplication(app), /页面路径/);
	delete home.meta.path;
	app.pages[0].path = home.meta.id;
	assert.throws(() => validateApplication(app), /页面路径/);
});

/** Submit a real session form, keeping the token in the emitted client's request headers. */
async function login(t, api, token) {
	const document = openApp(t, api);
	const find = selector => document.querySelector(selector);
	const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	await wait(() => button('成员登录') || find('input[name="token"]'));
	button('成员登录')?.click();
	await wait(() => find('input[name="token"]'));
	find('input[name="token"]').value = token;
	button('登录').click();
	await wait(() => button('退出登录'));
	return { document, find, button, wait };
}

test('店员走自定义地址进入管理页，导出沿用搜索条件且包含已授权进价', async t => {
	using database = new DatabaseSync(':memory:');
	const app = storefront();
	app.pages[0].path = 'staff/products';
	app.site.pages[0].meta.hideNavigation = true;
	const api = endpoint(database, materialize(app));
	const staff = app.access.organizations[1];
	const token = issueMember(database, app.access, '店员', staff.id, staff.roleIds[0]);
	for (const name of ['咖啡壶', '手冲杯']) {
		await api(products, 201, token, 'POST', { name, cost: 35, price: 43, stock: 2 });
	}
	const { document, find, button, wait } = await login(t, api, token);
	assert.equal(find('a[href="#/store"]'), null);
	find('a[href="#/staff/products"]').click();
	await wait(() => document.querySelectorAll('tbody tr').length === 2);
	assert.match(find('thead').textContent, /进价/);
	find('input[name="q"]').value = '咖啡';
	button('查询').click();
	await wait(() => document.querySelectorAll('tbody tr').length === 1);
	const window = document.defaultView;
	let downloaded, name;
	// Replace only the save destination. No browser, filesystem or network is involved.
	window.Blob = Blob;
	window.URL.createObjectURL = blob => { downloaded = blob; return 'blob:offline'; };
	window.URL.revokeObjectURL = () => {};
	window.HTMLAnchorElement.prototype.click = function () { name = this.download; };
	button('导出数据').click();
	await wait(() => name === '商品.json');
	const rows = JSON.parse(await downloaded.text());
	assert.deepEqual(rows.map(row => [row.name, row.cost]), [['咖啡壶', 35]]);
});

test('跨部门编辑保留不可见的关联，选择框只显示可选客户，未停用记录没有错误提示', async t => {
	using database = new DatabaseSync(':memory:');
	const app = customerApp();
	const grants = [
		{ pageId: tablePageId('customers'), actions: ['view', 'create'], scope: 'organization' },
		{ pageId: tablePageId('followups'), actions: ['view', 'open', 'create', 'update'] }
	];
	app.access = {
		roles: [{ id: 'staff', name: '销售', grants }],
		organizations: ['north', 'south'].map(id => ({ id, name: id, roleIds: ['staff'] }))
	};
	const api = endpoint(database, materialize(app));
	const north = issueMember(database, app.access, '北区', 'north', 'staff');
	const south = issueMember(database, app.access, '南区', 'south', 'staff');
	await api('/api/customers', 201, north, 'POST', { name: '本地客户', code: 'N' });
	const other = await api('/api/customers', 201, south, 'POST', { name: '外地客户', code: 'S' });
	await api('/api/followups', 201, south, 'POST', { customerId: other.id, content: '初次拜访' });
	const { find, wait, button } = await login(t, api, north);
	await wait(() => button('编辑'));
	button('编辑').click();
	await wait(() => find('dialog [name="customerId"]'));
	const selector = find('dialog [name="customerId"]');
	assert.match(selector.textContent, /保留原关联.*本地客户/);
	assert.doesNotMatch(selector.textContent, /外地客户|已停用/);
	find('dialog [name="content"]').value = '回访完成';
	find('dialog button[type="submit"]').click();
	await wait(() => !find('dialog[open]') && find('tbody')?.textContent.includes('回访完成'));
	assert.equal((await api('/api/followups/1', 200, south)).customerId, other.id);
});
