/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { materialize } from '../out/forms.js';
import { storefront } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { endpoint } from './http.mjs';

/** Use the emitted runtime with real requests routed in memory, including the login and logout flow. */
function openStore(t, api) {
	const { window } = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', url: 'https://offline.invalid/' });
	t.after(() => window.close());
	window.scrollTo = () => {};
	window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	window.fetch = async (path, { method = 'GET', headers, body }) => {
		const token = headers.get('authorization')?.replace(/^Bearer /, '');
		const status = method === 'POST' && path.endsWith('/orders') ? 201 : 200;
		return Response.json(await api(path, status, token, method, body && JSON.parse(body)), { status });
	};
	window.eval(readFileSync(new URL('../webview-dist/app.js', import.meta.url), 'utf8'));
	return window.document;
}

test('商城运行包按当前商品收藏，跨页在详情加购，结算更新库存，退出后隐藏会员信息', async t => {
	using database = new DatabaseSync(':memory:');
	const design = materialize(storefront());
	const api = endpoint(database, design);
	const { access } = design.app;
	const [members, staff] = access.organizations;
	const buyer = issueMember(database, access, '会员甲', members.id, members.roleIds[0]);
	const editor = issueMember(database, access, '店员', staff.id, staff.roleIds[0]);
	for (const item of [
		{ name: '手冲壶', price: 12.34, stock: 1 },
		{ name: '杯子', price: 11, stock: 0 },
		{ name: '咖啡豆', price: 88, stock: 50 }
	]) {
		await api('/api/products', 201, editor, 'POST', item);
	}
	const document = openStore(t, api);
	const find = selector => document.querySelector(selector);
	const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text);
	const third = '[data-record-id="1"]';
	const favorite = () => find(third + ' [data-shop-action="favorite"]');
	const wait = predicate => t.waitFor(() => assert.ok(predicate(), document.body.textContent));
	await wait(() => find(third));
	assert.equal(find('[data-shop-action], a[href="#/favorites"]'), null);
	button('成员登录').click();
	await wait(() => find('input[name="token"]'));
	find('input[name="token"]').value = buyer;
	button('登录').click();
	await wait(() => favorite() && !favorite().disabled);
	assert.equal(find('.site-card-item:nth-child(3)').dataset.recordId, '1');
	assert.equal(find(third + ' [data-field="price"]').textContent, '¥12.34');
	assert.ok(find('[data-record-id="2"] [data-shop-action="cart"]').disabled);
	favorite().click();
	await wait(() => favorite()?.getAttribute('aria-pressed') === 'true');
	assert.deepEqual(await api('/api/products/favorites', 200, buyer), [1]);
	find('a[href="#/favorites"]').click();
	await wait(() => document.querySelectorAll('.site-card-item').length === 1);
	find(third + ' .site-text-detail').click();
	await wait(() => find('dialog[open] dl'));
	assert.equal(find('dialog h3').textContent, '手冲壶');
	const add = [...document.querySelectorAll('dialog button')].find(node => node.textContent === '加入购物车');
	add.click();
	await wait(() => add.disabled);
	find('dialog button[title="关闭"]').click();
	await wait(() => !find('dialog[open]'));
	assert.equal(find('.shop-line strong').textContent, '手冲壶');
	assert.ok(find(third + ' [data-shop-action="cart"]').disabled);
	favorite().click();
	await wait(() => !find('.site-card-item'));
	assert.deepEqual(await api('/api/products/favorites', 200, buyer), []);
	find('a[href="#/store"]').click();
	await wait(() => find(third));
	assert.equal(find('.shop-line strong').textContent, '手冲壶');
	assert.equal(favorite().getAttribute('aria-pressed'), 'false');
	button('去结算').click();
	await wait(() => button('确认下单'));
	button('确认下单').click();
	await wait(() => find(third + ' [data-shop-action="cart"]')?.textContent === '已售罄');
	const [receipt] = await api('/api/products/orders', 200, buyer);
	assert.equal(receipt.totalCents, 1234);
	assert.equal(receipt.items[0].productId, 1);
	assert.equal((await api('/api/products/1', 200, editor)).stock, 0);
	button('退出登录').click();
	await wait(() => find(third) && button('成员登录'));
	assert.equal(find('[data-shop-action], .shop-orders, .shop-cart, a[href="#/favorites"]'), null);
});
