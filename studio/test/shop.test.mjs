/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaultPage, tablePageId } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { openApi } from '../out/openApi.js';
import { productTable, storefront } from '../out/starters.js';
import { authenticate, issueMember, revokeMember } from '../runtime/access.mjs';
import { migrationPlan, placeOrder } from '../runtime/database.mjs';
import { endpoint } from './http.mjs';

const products = '/api/products';
const orders = products + '/orders';
const favorites = products + '/favorites';
const product = { name: '杯子', price: 0.29, stock: 10 };
const line = (productId = 1, quantity = 1) => ({ productId, quantity });
const cart = (...items) => ({ requestId: randomUUID(), items });

function shop(database, app = storefront(), validate) {
	const design = materialize(app);
	const api = endpoint(database, design, validate);
	const { access } = design.app;
	const member = name => issueMember(database, access, name, access.organizations[0].id, access.roles[1].id);
	const staff = issueMember(database, access, '店员', access.organizations[1].id, access.roles[2].id);
	return { api, member, staff, buyer: member('小李'), app: design.app };
}

test('小店访客只能浏览，会员按库内单价下单，店员可查全店订单但不能代购', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, buyer, staff, app } = shop(database);
	await api(products, 201, staff, 'POST', product);
	await api(products, 201, staff, 'POST', { name: '茶壶', price: 12.5, stock: 2 });
	const request = cart(line(1, 3), line(2, 2));
	await api(products, 200);
	await api(orders, 403);
	await api(orders, 403, undefined, 'POST', request);
	await api(orders, 403, staff, 'POST', request);
	await api(products + '/1', 403, buyer, 'PATCH', { price: 1 });
	const order = await api(orders, 201, buyer, 'POST', request);
	assert.equal(new Date(order.createdAt).toISOString(), order.createdAt);
	assert.deepEqual(order, {
		id: 1, createdAt: order.createdAt, member: '小李', totalCents: 2587, events: [],
		items: [
			{ productId: 1, name: '杯子', priceCents: 29, quantity: 3 },
			{ productId: 2, name: '茶壶', priceCents: 1250, quantity: 2 }
		]
	});
	assert.equal((await api(products + '/1', 200)).stock, 7);
	assert.equal((await api(products + '/2', 200)).stock, 0);
	assert.deepEqual(await api(orders, 200, buyer), [order]);
	assert.deepEqual(await api(orders, 200, staff), [order]);
	assert.deepEqual(migrationPlan(database, app), { sql: [], blocked: [] });
});

test('重试命中首次快照，轮换令牌保留订单，撤销后同名成员不能取回旧订单', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, member, buyer, staff } = shop(database);
	await api(products, 201, staff, 'POST', product);
	await api(products, 201, staff, 'POST', { ...product, name: '茶碗' });
	const request = cart(line(1), line(2));
	const order = await api(orders, 201, buyer, 'POST', request);
	await api(products + '/1', 200, staff, 'PATCH', { name: '新款', price: 8 });
	await api(products + '/2/disable', 200, staff, 'POST');
	const rotated = member('小李');
	await api(orders, 401, buyer);
	assert.deepEqual(await api(orders, 200, rotated, 'POST', { ...request, items: request.items.toReversed() }), order);
	await api(orders, 409, rotated, 'POST', { ...request, items: [line(1, 2), line(2)] });
	assert.equal((await api(products + '/1', 200)).stock, 9);
	revokeMember(database, '小李');
	assert.deepEqual(await api(orders, 200, member('小李')), []);
	assert.deepEqual(await api(orders, 200, staff), [order]);
});

test('请求标识、订单和收藏查询按商品表及真实会员隔离', async () => {
	using database = new DatabaseSync(':memory:');
	const design = storefront();
	const other = productTable('goods', '另一个商品表', 0, 0);
	design.tables.push(other);
	design.pages.push(defaultPage(other));
	for (const role of design.access.roles) {
		const productGrant = role.grants.find(grant => grant.pageId === tablePageId('products'));
		// The second catalog has no active flag, so it cannot grant deactivation.
		role.grants.push({ actions: productGrant.actions.filter(action => action !== 'disable'), pageId: tablePageId(other.id) });
	}
	const { api, buyer, member, staff } = shop(database, design);
	const second = member('小张');
	await api(products, 201, staff, 'POST', product);
	await api('/api/goods', 201, staff, 'POST', product);
	const request = cart(line());
	const first = await api(orders, 201, buyer, 'POST', request);
	const next = await api(orders, 201, second, 'POST', request);
	const elsewhere = await api('/api/goods/orders', 201, buyer, 'POST', request);
	assert.deepEqual(await api(orders + '?member=小李&scope=all', 200, second), [next]);
	assert.deepEqual(await api(orders, 200, buyer), [first]);
	assert.deepEqual(await api(orders, 200, staff), [next, first]);
	assert.deepEqual(await api('/api/goods/orders', 200, staff), [elsewhere]);
	const save = { productId: 1, favorite: true };
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', save), [1]);
	assert.deepEqual(await api(favorites + '?member=小李&scope=all', 200, second), []);
	assert.deepEqual(await api('/api/goods/favorites', 200, buyer), []);
	assert.deepEqual(await api('/api/goods/favorites', 200, second, 'POST', save), [1]);
	assert.deepEqual(await api(favorites, 200, second, 'POST', { ...save, favorite: false }), []);
	assert.deepEqual(await api(favorites, 200, buyer), [1]);
});

test('收藏设置可重试且不预留库存，停用商品从收藏移除，身份撤销后清除本人收藏', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, buyer, member, staff } = shop(database);
	await api(products, 201, staff, 'POST', product);
	await api(products, 201, staff, 'POST', { ...product, name: '茶碗', stock: 0 });
	const save = { productId: 1, favorite: true };
	for (const token of [undefined, staff]) {
		await api(favorites, 403, token);
		await api(favorites, 403, token, 'POST', save);
	}
	for (const invalid of [{ ...save, memberId: '小李' }, { ...save, favorite: 1 }, { productId: 1 }, { ...save, productId: 0 },
		{ ...save, productId: 1.2 }, { ...save, productId: '1' }, { ...save, productId: 1e16 }]) {
		await api(favorites, 400, buyer, 'POST', invalid);
	}
	await api(favorites, 404, buyer, 'POST', { ...save, productId: 3 });
	assert.deepEqual(await api(favorites, 200, buyer), []);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', { ...save, productId: 2 }), [2]);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', save), [1, 2]);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', save), [1, 2]);
	assert.equal((await api(products + '/1', 200)).stock, product.stock);
	assert.deepEqual(await api(orders, 200, buyer), []);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', { ...save, favorite: false }), [2]);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', { ...save, favorite: false }), [2]);
	await api(favorites, 200, buyer, 'POST', save);
	await api(products + '/1/disable', 200, staff, 'POST');
	await api(favorites, 409, buyer, 'POST', save);
	const rotated = member('小李');
	await api(favorites, 401, buyer);
	assert.deepEqual(await api(favorites, 200, rotated), [2]);
	revokeMember(database, '小李');
	await api(favorites, 401, rotated);
	assert.deepEqual(await api(favorites, 200, member('小李')), []);
	assert.equal(database.prepare('SELECT COUNT(*) AS total FROM _wiggly_favorites').get().total, 0);
});

test('会员授权变更即时生效，表查看权和订单管理权都不能替代个人收藏授权', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, app, buyer, staff } = shop(database);
	await api(products, 201, staff, 'POST', product);
	const save = { productId: 1, favorite: true };
	await api(favorites, 200, buyer, 'POST', save);
	const grant = app.access.roles[1].grants.find(item => item.pageId === tablePageId('products'));
	for (const actions of [['view'], ['view', 'manageOrders'], []]) {
		grant.actions = actions;
		await api(favorites, 403, buyer);
		await api(favorites, 403, buyer, 'POST', { ...save, favorite: false });
	}
	grant.actions = ['view', 'order'];
	assert.deepEqual(await api(favorites, 200, buyer), [1]);
});

test('既有商城升级仅创建收藏表，商品库存和原有会员身份保留', async () => {
	using database = new DatabaseSync(':memory:');
	const design = materialize(storefront());
	// Recreate the pre-favorites schema in memory, including its original member table.
	for (const statement of migrationPlan(undefined, design.app).sql) {
		if (!statement.includes('_wiggly_favorites')) { database.exec(statement); }
	}
	database.prepare('INSERT INTO products (name, price, stock) VALUES (?, ?, ?)').run(product.name, product.price, product.stock);
	const { access } = design.app;
	const buyer = issueMember(database, access, '小李', access.organizations[0].id, access.roles[1].id);
	const plan = migrationPlan(database, design.app);
	assert.deepEqual(plan.blocked, []);
	assert.equal(plan.sql.length, 1);
	assert.match(plan.sql[0], /^CREATE TABLE "_wiggly_favorites"/);
	const api = endpoint(database, design);
	assert.deepEqual(await api(favorites, 200, buyer, 'POST', { productId: 1, favorite: true }), [1]);
	assert.deepEqual(migrationPlan(database, design.app), { blocked: [], sql: [] });
	const reopened = endpoint(database, design);
	assert.deepEqual(await reopened(favorites, 200, buyer), [1]);
	assert.equal((await reopened(products + '/1', 200)).stock, product.stock);
});

test('拒绝伪造金额、身份、重复商品、越界数量以及无效的商品价格和库存', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, buyer, staff } = shop(database);
	await api(products, 201, staff, 'POST', product);
	for (const invalid of [{ price: 0 }, { price: -1 }, { price: 1.005 }, { price: 1e15 }, { stock: -1 }, { stock: 1.5 }, { stock: 1e16 }]) {
		await api(products, 400, staff, 'POST', { ...product, ...invalid });
		await api(products + '/1', 400, staff, 'PATCH', invalid);
	}
	for (const invalid of [
		{ ...cart(line()), requestId: 'invalid' }, cart(), cart(null), cart(line(0)), cart(line(), line()),
		cart(line(1, 0)), cart(line(1, -1)), cart(line(1, 0.5)), cart(line(1, 1e16)),
		{ ...cart(line()), member: '店员' }, { ...cart(line()), totalCents: 1 }, cart({ ...line(), priceCents: 1 })
	]) {
		await api(orders, 400, buyer, 'POST', invalid);
	}
	await api(products, 201, staff, 'POST', { ...product, price: 50000000000000 });
	await api(orders, 400, buyer, 'POST', cart(line(2, 2)));
	await api(orders, 404, buyer, 'POST', cart(line(3)));
	assert.deepEqual(await api(orders, 200, buyer), []);
	assert.equal((await api(products + '/1', 200)).stock, 10);
});

test('库存不足、停用、手写校验拒绝与订单落库失败均整单回滚', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, buyer, staff, app } = shop(database, storefront(), ({ operation, previous, record }) => {
		if (operation === 'update' && previous.id === 2 && record.stock === 0) { return '保留样品'; }
	});
	await api(products, 201, staff, 'POST', product);
	await api(products, 201, staff, 'POST', { ...product, stock: 1 });
	await api(orders, 409, buyer, 'POST', cart(line(), line(2, 2)));
	assert.equal((await api(orders, 422, buyer, 'POST', cart(line(), line(2)))).error, '保留样品');
	await api(products + '/2/disable', 200, staff, 'POST');
	await api(orders, 409, buyer, 'POST', cart(line(), line(2)));
	const session = authenticate(database, app, 'Bearer ' + buyer);
	database.exec("CREATE TRIGGER rejectOrder BEFORE INSERT ON _wiggly_orders BEGIN SELECT RAISE(ABORT, '写入失败'); END");
	assert.throws(() => placeOrder(database, app.tables[0], session, cart(line()), () => undefined), /写入失败/);
	assert.deepEqual(await api(orders, 200, buyer), []);
	assert.equal((await api(products + '/1', 200)).stock, 10);
	assert.equal((await api(products + '/2', 200)).stock, 1);
});

test('订单接口须带令牌，单价、库存和订单明细在接口清单中有明确约束', () => {
	const spec = openApi(storefront());
	const { schemas } = spec.components;
	assert.equal(schemas['Create.products'].properties.price.multipleOf, 0.01);
	assert.equal(schemas['Patch.products'].properties.stock.type, 'integer');
	assert.deepEqual(schemas.OrderRequest.properties.items.items.required, ['productId', 'quantity']);
	assert.equal(schemas.OrderRequest.additionalProperties, false);
	assert.deepEqual(spec.paths[orders].get.security ?? spec.security, [{ bearerAuth: [] }]);
	const { responses } = spec.paths[orders].post;
	for (const status of [200, 201, 400, 401, 403, 404, 409, 422]) { assert.ok(responses[status]); }
	const favoritesApi = spec.paths[favorites];
	for (const method of [favoritesApi.get, favoritesApi.post]) {
		assert.deepEqual(method.security ?? spec.security, [{ bearerAuth: [] }]);
		assert.equal(method.responses[200].content['application/json'].schema.uniqueItems, true);
	}
	const schema = favoritesApi.post.requestBody.content['application/json'].schema;
	assert.deepEqual(schema.required, ['productId', 'favorite']);
	assert.equal(schema.additionalProperties, false);
});
