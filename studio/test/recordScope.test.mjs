/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { customerApp, tablePageId } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { expenseApproval, storefront } from '../out/starters.js';
import { issueMember, revokeMember } from '../runtime/access.mjs';
import { endpoint } from './http.mjs';

const customers = '/api/customers';
const followups = '/api/followups';

/** The same application exercises every scope. The reader can edit names without seeing phones. */
function sales(database) {
	const app = customerApp();
	const role = (id, scope, fields) => ({
		id, name: id, grants: [
			{
				pageId: tablePageId('customers'), scope,
				actions: ['view', 'update', 'disable', 'export', ...(fields ? [] : ['create'])],
				...fields
			},
			{ pageId: tablePageId('followups'), actions: ['view', 'create', 'update', 'export'] }
		]
	});
	const roles = [
		role('agent', 'own'), role('team', 'organization'), role('lead', 'subtree'), role('admin', 'all'),
		role('reader', 'organization', { readFields: ['code', 'name', 'active'], writeFields: ['name'] })
	];
	const roleIds = roles.map(item => item.id);
	app.access = {
		roles, organizations: [
			{ id: 'main', name: '总部', roleIds },
			{ id: 'north', name: '北区', roleIds, parentId: 'main' },
			{ id: 'shop', name: '门店', roleIds, parentId: 'north' },
			{ id: 'south', name: '南区', roleIds, parentId: 'main' }
		]
	};
	const design = materialize(app);
	const api = endpoint(database, design);
	const member = (name, organization, role) => issueMember(database, design.app.access, name, organization, role);
	const create = (token, code, phone) => api(customers, 201, token, 'POST', { code, name: '客户' + code, phone });
	return { api, member, create };
}

test('本人、本组织和下级组织按创建时的身份隔离，禁止跨范围查看、编辑、停用和导出', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, member, create } = sales(database);
	const first = member('小林', 'north', 'agent');
	const second = member('小王', 'north', 'agent');
	const team = member('北区同事', 'north', 'team');
	const lead = member('北区负责人', 'north', 'lead');
	const head = member('总部负责人', 'main', 'lead');
	const a = await create(first, 'A');
	const b = await create(second, 'B');
	const c = await create(member('小张', 'shop', 'agent'), 'C');
	const d = await create(member('小李', 'south', 'agent'), 'D');
	for (const [token, rows] of [[first, [a]], [team, [b, a]], [lead, [c, b, a]], [head, [d, c, b, a]]]) {
		assert.deepEqual(await api(customers, 200, token), rows);
		assert.deepEqual(await api(customers + '/count', 200, token), { count: rows.length });
		assert.deepEqual(await api(customers + '/export', 200, token), rows);
	}
	await api(customers + '/' + b.id, 404, first);
	await api(customers + '/' + c.id, 404, team, 'PATCH', { name: '越界修改' });
	await api(customers + '/' + d.id + '/disable', 404, lead, 'POST');
	assert.deepEqual(await api(customers + '/' + d.id, 200, head), d);
	assert.deepEqual(await api(customers + '/export?q=客户D', 200, lead), []);
	assert.deepEqual(await api(customers + '/count?id=' + d.id, 200, lead), { count: 0 });
	const transferred = member('小林', 'south', 'agent');
	assert.deepEqual(await api(customers, 200, transferred), [a]);
	assert.deepEqual(await api(customers, 200, team), [b, a]);
	revokeMember(database, '小林');
	assert.deepEqual(await api(customers, 200, member('小林', 'north', 'agent')), []);
});

test('升级不推断旧数据的归属，只有全部范围可见，修改不会变更所有者', async () => {
	using database = new DatabaseSync(':memory:');
	const initial = endpoint(database, materialize(customerApp()));
	const saved = await initial(customers, 201, undefined, 'POST', { code: 'old', name: '老客户' });
	const { member, api } = sales(database);
	const admin = member('管理员', 'main', 'admin');
	const lead = member('总经理', 'main', 'lead');
	assert.deepEqual(await api(customers, 200, admin), [saved]);
	await api(customers + '/' + saved.id, 200, admin, 'PATCH', { name: '老客户修改' });
	assert.deepEqual(await api(customers, 200, lead), []);
});

test('隐藏字段不能通过投影、关键词、条件、统计、导出或写入回执读取，属性只读独立生效', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, member, create } = sales(database);
	const admin = member('管理员', 'north', 'admin');
	const reader = member('客服', 'north', 'reader');
	const { phone, ...visible } = await create(admin, 'A', '仅管理员可见');
	const one = customers + '/' + visible.id;
	const selected = { id: visible.id, createdAt: visible.createdAt, name: visible.name };
	assert.deepEqual(await api(customers, 200, reader), [visible]);
	assert.deepEqual(await api(one, 200, reader), visible);
	assert.deepEqual(await api(one + '?$select=name', 200, reader), selected);
	assert.deepEqual(await api(customers + '/export?$select=name', 200, reader), [selected]);
	assert.deepEqual(await api(customers + '?q=' + phone, 200, reader), []);
	assert.deepEqual(await api(customers + '/count?q=' + phone, 200, reader), { count: 0 });
	assert.deepEqual(await api(customers + '/export?q=' + phone, 200, reader), []);
	for (const path of [customers, customers + '/count', customers + '/export']) {
		await api(path + '?phone=' + phone, 403, reader);
	}
	for (const path of [customers, one, customers + '/export']) {
		await api(path + '?$select=phone', 403, reader);
	}
	await api(one, 403, reader, 'PATCH', { phone: '改写' });
	await api(one, 403, reader, 'PATCH', { code: 'B' });
	assert.deepEqual(await api(one, 200, reader, 'PATCH', { name: '已更名' }), { ...visible, name: '已更名' });
	assert.deepEqual(await api(one + '/disable', 200, reader, 'POST'), { ...visible, name: '已更名', active: false });
	assert.equal((await api(one, 200, admin)).phone, phone);
});

test('子表可见时隐藏超范围的关联键，不能按该键筛选、统计、导出或重新关联', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, member, create } = sales(database);
	const admin = member('管理员', 'main', 'admin');
	const team = member('北区同事', 'north', 'team');
	const local = await create(team, '北');
	const other = await create(member('小李', 'south', 'agent'), '南');
	const data = { content: '门店回访', customerId: other.id };
	const saved = await api(followups, 201, admin, 'POST', data);
	const masked = { ...saved, customerId: null };
	const filter = '?customerId=' + other.id;
	assert.deepEqual(await api(followups, 200, team), [masked]);
	assert.deepEqual(await api(followups + '/' + saved.id, 200, team), masked);
	assert.deepEqual(await api(followups + filter, 200, team), []);
	assert.deepEqual(await api(followups + '/count' + filter, 200, team), { count: 0 });
	assert.deepEqual(await api(followups + '/export' + filter, 200, team), []);
	await api(followups, 400, team, 'POST', data);
	await api(followups + '/' + saved.id, 400, team, 'PATCH', data);
	assert.deepEqual(await api(followups + '/' + saved.id, 200, team, 'PATCH', { owner: '小林' }), { ...masked, owner: '小林' });
	assert.equal((await api(followups, 201, team, 'POST', { ...data, customerId: local.id })).customerId, local.id);
});

test('跨部门不能审批或查阅历史，获准流转后的回执也按负责人字段范围裁剪', async () => {
	using database = new DatabaseSync(':memory:');
	const app = expenseApproval();
	const [author, reviewer] = app.access.roles;
	const [office] = app.access.organizations;
	app.access.organizations.push({ id: 'branch', name: '分部', roleIds: [reviewer.id] });
	reviewer.grants[0].readFields = ['applicant', 'purpose', 'status'];
	const api = endpoint(database, materialize(app));
	const owner = issueMember(database, app.access, '小赵', office.id, author.id);
	const allowed = issueMember(database, app.access, '主管', office.id, reviewer.id);
	const denied = issueMember(database, app.access, '分部主管', 'branch', reviewer.id);
	await api('/api/expenses', 201, owner, 'POST', { applicant: '小赵', purpose: '差旅', amount: 100 });
	const colleague = issueMember(database, app.access, '同事', office.id, author.id);
	const path = '/api/expenses/1';
	await api(path, 404, colleague);
	await api(path, 404, colleague, 'PATCH', { purpose: '代改' });
	await api(path + '/transitions/submit', 200, owner, 'POST');
	await api(path + '/history', 404, denied);
	await api(path + '/transitions/approve', 404, denied, 'POST');
	const approved = await api(path + '/transitions/approve', 200, allowed, 'POST');
	assert.equal(approved.status, '已通过');
	assert.equal(Object.hasOwn(approved, 'amount'), false);
	assert.equal((await api(path + '/history', 200, allowed)).length, 2);
});

test('缩小商品范围后收藏和订单不再返回外部商品，重试及混合下单均不能跨范围扣库存', async () => {
	using database = new DatabaseSync(':memory:');
	const app = storefront();
	const [, buyer, seller] = app.access.roles;
	const [, first] = app.access.organizations;
	first.roleIds.push(buyer.id);
	app.access.organizations.push({ id: 'second', name: '分店', roleIds: [seller.id] });
	const design = materialize(app);
	const api = endpoint(database, design);
	const shopper = issueMember(database, app.access, '顾客', first.id, buyer.id);
	const shop = issueMember(database, app.access, '店员', first.id, seller.id);
	const branch = issueMember(database, app.access, '分店店员', 'second', seller.id);
	const path = '/api/products';
	for (const [token, name] of [[shop, '咖啡'], [branch, '茶包']]) {
		await api(path, 201, token, 'POST', { name, price: 12, stock: 10 });
	}
	const item = { productId: 2, favorite: true };
	const cart = { requestId: randomUUID(), items: [1, 2].map(productId => ({ productId, quantity: 1 })) };
	await api(path + '/favorites', 200, shopper, 'POST', item);
	await api(path + '/orders', 201, shopper, 'POST', cart);
	for (const role of design.app.access.roles.slice(1)) {
		role.grants.find(grant => grant.pageId === tablePageId('products')).scope = 'organization';
	}
	assert.deepEqual(await api(path + '/favorites', 200, shopper), []);
	assert.deepEqual(await api(path + '/orders', 200, shopper), []);
	assert.deepEqual(await api(path + '/orders', 200, shop), []);
	await api(path + '/favorites', 404, shopper, 'POST', item);
	await api(path + '/orders', 404, shopper, 'POST', cart);
	await api(path + '/orders', 404, shopper, 'POST', { ...cart, requestId: randomUUID() });
	assert.equal((await api(path + '/1', 200, shop)).stock, 9);
	assert.equal((await api(path + '/2', 200, branch)).stock, 9);
});
