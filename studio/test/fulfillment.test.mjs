/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { validateApplication } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { openApi } from '../out/openApi.js';
import { storefront } from '../out/starters.js';
import { authenticate, issueMember } from '../runtime/access.mjs';
import { createProbe } from '../runtime/check-application.mjs';
import { fulfillOrder, migrationPlan } from '../runtime/database.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

const products = '/api/products';
const orders = products + '/orders';
const fulfillment = orders + '/1/fulfill';
const callback = orders + '/1/payment';
const transfer = { reference: 'P101', amountCents: 1350 };
const refund = { action: 'refund', reference: 'R101', amountCents: 1350 };
const ship = { action: 'ship', reference: 'SF-123' };

/** Keep adapter credentials local to the test process and restore the caller's environment. */
function callbackToken(t) {
	const original = process.env.WIGGLY_PAYMENT_TOKEN;
	delete process.env.WIGGLY_PAYMENT_TOKEN;
	t.after(() => {
		if (original === undefined) { delete process.env.WIGGLY_PAYMENT_TOKEN; }
		else { process.env.WIGGLY_PAYMENT_TOKEN = original; }
	});
	return 'pay.' + crypto.randomUUID();
}

/** Build real catalog ownership so a single hidden item excludes the entire receipt. */
async function setup(db, validate) {
	const design = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(storefront()), []))));
	const { app } = design;
	const api = endpoint(db, design, validate);
	const [members, store] = app.access.organizations;
	const employee = name => issueMember(db, app.access, name, store.id, store.roleIds[0]);
	const buyer = issueMember(db, app.access, '买家', members.id, members.roleIds[0]);
	const staff = employee('小梅');
	await api(products, 201, staff, 'POST', { name: '马克杯', stock: 10, price: 3.75 });
	await api(products, 201, employee('小唐'), 'POST', { name: '玻璃壶', stock: 6, price: 6 });
	const checkout = () => api(orders, 201, buyer, 'POST', {
		requestId: crypto.randomUUID(), items: [{ productId: 1, quantity: 2 }, { productId: 2, quantity: 1 }]
	});
	await checkout();
	return { api, app, buyer, staff, checkout, design };
}

test('独立回调凭据确认足额收款，重复通知仅记一次，流水和内部人员信息不下发给买家', async t => {
	using db = new DatabaseSync(':memory:');
	const { api, buyer, staff, checkout, app, design } = await setup(db);
	const token = callbackToken(t);
	await api(callback, 503, token, 'POST', transfer);
	process.env.WIGGLY_PAYMENT_TOKEN = token;
	await api(callback, 401, staff, 'POST', transfer);
	await api(callback, 401, token + 'x', 'POST', transfer);
	await api('/auth/session', 401, token);
	const probe = createProbe(db, app, design.forms, () => undefined, '1');
	const cross = await probe({ url: callback, method: 'POST', record: transfer, headers: {
		'content-type': 'application/json', authorization: 'Bearer ' + token, origin: 'https://elsewhere.invalid', host: 'app.invalid'
	} });
	assert.equal(cross.status, 403);
	await api(callback, 409, token, 'POST', { ...transfer, amountCents: 12 });
	await api(callback, 400, token, 'POST', { ...transfer, action: 'refund' });
	await api(fulfillment, 409, staff, 'POST', ship);
	const [first, second] = await Promise.all([1, 2].map(() => api(callback, 200, token, 'POST', transfer)));
	assert.deepEqual(first, second);
	await api(callback, 409, token, 'POST', { ...transfer, reference: 'P102' });
	await checkout();
	await api(orders + '/2/payment', 409, token, 'POST', transfer);
	await api(fulfillment, 200, staff, 'POST', ship);
	await api(fulfillment, 200, staff, 'POST', refund);
	assert.deepEqual(await api(callback, 200, token, 'POST', transfer), first);
	const [, shop] = await api(orders, 200, staff);
	assert.deepEqual(shop.events.map(item => item.reference), ['P101', 'SF-123', 'R101']);
	assert.equal(shop.events[0].channel, 'callback');
	const [, own] = await api(orders, 200, buyer);
	assert.doesNotMatch(JSON.stringify(own), /P101|R101|小梅|actor|channel/);
	assert.equal(own.events[1].reference, ship.reference);
	assert.deepEqual(migrationPlan(db, app), { sql: [], blocked: [] });
	assert.equal(JSON.stringify(await api('/api/schema', 200, staff)).includes(token), false);
});

test('履约权限与查看订单分离，按整单检查商品范围，取消订单回库一次', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, buyer, staff, app } = await setup(db);
	const grant = app.access.roles[2].grants.find(item => item.pageId === 'table:products');
	const cancel = { action: 'cancel' };
	await api(fulfillment, 403, buyer, 'POST', cancel);
	grant.actions = ['view', 'manageOrders'];
	assert.equal((await api(orders, 200, staff)).length, 1);
	await api(fulfillment, 403, staff, 'POST', cancel);
	grant.actions = ['view', 'fulfill'];
	assert.throws(() => validateApplication(app), /查看全部订单/);
	grant.actions.push('manageOrders');
	grant.scope = 'own';
	assert.deepEqual(await api(orders, 200, staff), []);
	await api(fulfillment, 404, staff, 'POST', cancel);
	grant.scope = 'all';
	const done = await api(fulfillment, 200, staff, 'POST', cancel);
	assert.deepEqual(await api(fulfillment, 200, staff, 'POST', cancel), done);
	await api(fulfillment, 409, staff, 'POST', { action: 'pay', ...transfer });
	assert.equal((await api(products + '/1', 200)).stock, 10);
	assert.equal((await api(products + '/2', 200)).stock, 6);
});

test('全额退款校验或流水落库失败时撤销全部库存变化，原样重试既不重复记账也不多回库', async () => {
	using db = new DatabaseSync(':memory:');
	let blocked = true;
	const { api, staff, app } = await setup(db, item => {
		if (blocked && item.operation === 'update' && item.previous.id === 2 && item.record.stock > item.previous.stock) {
			return '待核对退货数量';
		}
	});
	const pay = { action: 'pay', ...transfer };
	await api(fulfillment, 200, staff, 'POST', pay);
	await api(fulfillment, 409, staff, 'POST', { ...refund, amountCents: 12 });
	await api(fulfillment, 422, staff, 'POST', refund);
	blocked = false;
	db.exec("CREATE TRIGGER rejectRefund BEFORE INSERT ON _wiggly_order_events BEGIN SELECT RAISE(ABORT, '流水写入失败'); END");
	const session = authenticate(db, app, 'Bearer ' + staff);
	assert.throws(() => fulfillOrder(db, app.tables[0], 1, refund, () => undefined, { channel: 'staff', staff: session }), /流水写入失败/);
	db.exec('DROP TRIGGER rejectRefund');
	assert.equal((await api(products + '/1', 200)).stock, 8);
	assert.equal((await api(products + '/2', 200)).stock, 5);
	assert.equal((await api(orders, 200, staff))[0].events.length, 1);
	await api(products + '/1', 200, staff, 'PATCH', { stock: 18 });
	const posted = await api(fulfillment, 200, staff, 'POST', refund);
	assert.deepEqual(await api(fulfillment, 200, staff, 'POST', refund), posted);
	await api(fulfillment, 409, staff, 'POST', ship);
	assert.equal((await api(products + '/1', 200)).stock, 20);
	assert.equal((await api(products + '/2', 200)).stock, 6);
	assert.equal((await api(orders, 200, staff))[0].events.length, 2);
});

test('生成的商城支持店员登记收款、核对净额、发货与退款', async t => {
	using db = new DatabaseSync(':memory:');
	const { api, staff, app } = await setup(db);
	const spec = openApi(app);
	assert.deepEqual(spec.paths[orders + '/{id}/payment'].post.security, [{ paymentToken: [] }]);
	assert.ok(spec.paths[orders + '/{id}/fulfill'].post.responses[409]);
	const document = openApp(t, api);
	const find = selector => document.querySelector(selector);
	const button = name => [...document.querySelectorAll('button')].find(item => item.textContent === name);
	const wait = condition => t.waitFor(() => assert.ok(condition(), document.body.textContent));
	await wait(() => button('成员登录'));
	button('成员登录').click();
	await wait(() => find('input[name="token"]'));
	find('input[name="token"]').value = staff;
	button('登录').click();
	await wait(() => button('登记收款'));
	find('.order-receipt summary').click();
	async function apply(label, value, expected) {
		button(label).click();
		await wait(() => find('.order-confirm input'));
		find('.order-confirm input').value = value;
		button('确认' + label).click();
		await wait(() => find('.order-state')?.textContent === expected);
	}
	await apply('登记收款', 'P101', '已收款');
	assert.match(find('.order-check summary').textContent, /13\.50/);
	find('.order-check summary').click();
	const statement = find('.order-check input');
	for (const [value, expected] of [['13.49', '−¥0.01'], ['13.50', '账单相符']]) {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(statement), 'value').set.call(statement, value);
		statement.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
		await wait(() => find('.order-check [role="status"]')?.textContent.includes(expected));
	}
	await apply('登记发货', 'SF-123', '已发货');
	assert.match(find('.order-events').textContent, /SF-123/);
	await apply('登记全额退款', 'R101', '已退款');
	assert.match(find('.order-check summary').textContent, /0\.00/);
	assert.equal((await api(products + '/1', 200)).stock, 10);
});
