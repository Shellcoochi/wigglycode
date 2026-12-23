/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { customerApp, defaultPage, emptyApp, tablePageId, validateApplication } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { findNode } from '../out/pageModel.js';
import { blankSitePage, cardField, collectionBlock, group, portalTemplate, siteBlock } from '../out/site.js';
import { contentStudio, storefront } from '../out/starters.js';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

// Exercise both sources through the shared React tree. No browser, network or editor process is required.
const temp = mkdtempDisposableSync(join(tmpdir(), 'application-view-'));
after(() => temp.remove());
const outfile = join(temp.path, 'render.cjs');
buildSync({
	stdin: {
		resolveDir: join(import.meta.dirname, '..'), loader: 'tsx',
		contents: `
			import { renderToStaticMarkup } from 'react-dom/server';
			import { ApplicationView } from './webview-ui/src/ApplicationView';
			import { CollectionContext, collectionComponents } from './webview-ui/src/Collections';
			import { SafeRenderer } from './webview-ui/src/components/web-designer/renderer';
			import { FieldInput } from './webview-ui/src/studio/RecordFields';
			import { ShoppingSession } from './webview-ui/src/Shop';
			export { changeQuantity, reviewOrder } from './webview-ui/src/Shop';
			export { collectionQueries } from './webview-ui/src/Collections';
			export { availableTransitions, previewRecords } from './webview-ui/src/applicationRecords';
			export { openSession } from './webview-ui/src/applicationClient';
			export const render = (app, pageId, mode, account) => {
				const navigation = { pageId, selectPage: () => {} };
				const source = mode ? { preview: { ...navigation, mode } } : { navigation, records: {}, account, login: () => {}, logout: () => {} };
				return renderToStaticMarkup(<ApplicationView app={app} forms={{}} {...source} />);
			};
			export const blocks = (app, page, data, actions = [], guest = false) => renderToStaticMarkup(
				<ShoppingSession records={{}} login={guest ? () => {} : undefined} allowed={(_, action) => actions.includes(action)}>
					<CollectionContext.Provider value={{ app, data, totals: Object.fromEntries(Object.entries(data).map(([id, rows]) => [id, rows.length])) }}>
						<SafeRenderer schema={page.components} components={collectionComponents} />
					</CollectionContext.Provider>
				</ShoppingSession>
			);
			export const fieldMarkup = props => renderToStaticMarkup(<FieldInput {...props} />);
		`
	},
	platform: 'node', bundle: true, jsx: 'automatic', outfile, loader: { '.css': 'empty' }
});
const { render, blocks, fieldMarkup, previewRecords, availableTransitions, collectionQueries,
	openSession, changeQuantity, reviewOrder } = createRequire(import.meta.url)(outfile);

test('门户不需要数据表，设计、预览和运行端的导航、图片与正文逐页一致', () => {
	const app = validateApplication({ ...emptyApp(), site: portalTemplate() });
	const home = render(app, '');
	assert.match(home, /data-page="work"/);
	assert.match(home, /data:image\/svg\+xml/);
	assert.doesNotMatch(home, /新增客户|正在加载客户/);
	for (const page of app.site.pages) {
		const published = render(app, page.meta.id);
		assert.equal(render(app, page.meta.id, 'design'), published);
		assert.equal(render(app, page.meta.id, 'preview'), published);
		assert.ok(published.includes('href="#/' + page.meta.id + '" aria-current="page"'));
	}
});

test('同名门户和业务页面的地址互不覆盖，无门户的旧设计仍然展示业务导航', () => {
	const customer = customerApp();
	assert.match(render(customer, ''), /aria-label="业务页面"/);
	const site = portalTemplate();
	const page = blankSitePage('客户介绍');
	page.meta.id = 'customers';
	site.pages.push(page);
	const app = validateApplication({ ...customer, site });
	assert.match(render(app, 'customers'), /class="site-content"/);
	const business = render(app, tablePageId('customers'));
	assert.match(business, /新增客户/);
	assert.match(business, /href="#\/table:customers" aria-current="page"/);
	assert.match(render(app, 'removed'), /找不到该页面/);
});

test('预览的新增、编辑、停用与关联筛选仅改变本次会话的记录', async () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const store = previewRecords(app);
	const client = await store.write({ table: customers, action: 'create' }, { code: 'A002', name: '嘉木' });
	assert.equal(client.active, true);
	await store.write({ table: customers, id: client.id, action: 'update' }, { name: '嘉木营造' });
	assert.equal((await store.detail(customers, client.id)).name, '嘉木营造');
	const followup = { customerId: client.id, content: '初次拜访' };
	await store.write({ table: followups, action: 'create' }, followup);
	assert.equal((await store.list(followups, 'customerId=' + client.id)).length, 1);
	await store.write({ table: customers, id: client.id, action: 'disable' });
	assert.equal((await store.list(customers, 'active=false&q=a002')).length, 1);
	await assert.rejects(store.write({ table: followups, action: 'create' }, followup), /已停用/);
	assert.equal((await previewRecords(app).list(customers, 'q=a002')).length, 0);
});

test('空白工程的活动报名按页读取，关联选择和筛选导出覆盖全部记录', async t => {
	using database = new DatabaseSync(':memory:');
	const app = emptyApp();
	app.tables.push({
		id: 'registrations', name: '报名', x: 32, y: 32, fields: [
			{ id: 'person', label: '报名人', type: 'text', required: true, unique: false },
			{ id: 'eventId', label: '场次', type: 'reference', reference: 'events', required: true, unique: false }
		]
	}, {
		id: 'events', name: '场次', x: 394, y: 32, fields: [
			{ id: 'title', label: '场次名称', type: 'text', required: true, unique: false }
		]
	});
	app.pages = app.tables.map(defaultPage);
	const api = endpoint(database, materialize(app));
	for (let id = 1; id <= 31; id++) {
		await api('/api/events', 201, undefined, 'POST', { title: '分享会' + id });
	}
	for (let id = 1; id <= 62; id++) {
		await api('/api/registrations', 201, undefined, 'POST', { person: id === 62 ? '主持人' : '嘉宾' + id, eventId: 1 });
	}
	const requests = [];
	const document = openApp(t, (path, ...args) => {
		requests.push(new URL(path, 'https://offline.invalid/'));
		return api(path, ...args);
	});
	const find = selector => document.querySelector(selector);
	const button = title => [...document.querySelectorAll('button')].find(item => item.textContent === title);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	const first = name => wait(() => find('tbody td')?.textContent === name);
	await first('主持人');
	assert.equal(document.querySelectorAll('tbody tr').length, 30);
	assert.equal(find('select[name="eventId"]').options.length, 32);
	assert.equal(find('td[data-label="场次"]').textContent, '分享会1');
	assert.equal(button('上一页').disabled, true);
	button('下一页').click();
	await first('嘉宾32');
	assert.equal(requests.at(-1).searchParams.get('$before'), '33');
	button('下一页').click();
	await first('嘉宾2');
	assert.equal(document.querySelectorAll('tbody tr').length, 2);
	assert.equal(button('下一页').disabled, true);
	button('上一页').click();
	await first('嘉宾32');
	button('首页').click();
	await first('主持人');
	assert.equal(requests.filter(url => url.pathname === '/api/events').length, 1);

	button('下一页').click();
	await first('嘉宾32');
	find('input[name="q"]').value = '嘉宾';
	button('查询').click();
	await first('嘉宾61');
	button('下一页').click();
	await first('嘉宾31');
	const view = document.defaultView;
	let download;
	view.Blob = Blob;
	view.URL.createObjectURL = blob => { download = blob; return 'blob:offline'; };
	view.URL.revokeObjectURL = () => {};
	view.HTMLAnchorElement.prototype.click = () => {};
	button('导出数据').click();
	await wait(() => download);
	assert.deepEqual([...requests.at(-1).searchParams], [['q', '嘉宾']]);
	assert.equal(JSON.parse(await download.text()).length, 61);

	// Editing the only remaining match must never strand the user on an empty third page.
	button('下一页').click();
	await first('嘉宾1');
	button('编辑').click();
	await wait(() => find('dialog input[name="person"]'));
	find('dialog input[name="person"]').value = '志愿者';
	find('dialog button[type="submit"]').click();
	await first('嘉宾61');
	button('下一页').click();
	await first('嘉宾31');
	assert.equal(button('下一页').disabled, true);
	button('清除筛选').click();
	await first('主持人');
	button('下一页').click();
	await first('嘉宾32');
	find('button[title="刷新列表"]').click();
	await first('主持人');
	const lists = requests.filter(url => url.pathname === '/api/registrations');
	assert.ok(lists.every(url => url.searchParams.get('$limit') === '31'));
	assert.equal(lists.at(-1).searchParams.has('$before'), false);
});

test('门户卡片与看板共享绑定表和关联表，统计指标不加载无关表', async () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const page = portalTemplate().pages[0];
	const children = page.components[0].children = [collectionBlock('metric', followups)];
	assert.equal(collectionQueries(app, page).rows.size, 0);
	assert.deepEqual([...collectionQueries(app, page).counts], ['followups']);
	children.push(
		{ ...collectionBlock('board', followups, 'customerId'), id: 'board' },
		{ ...collectionBlock('cards', followups), id: 'cards' }
	);
	assert.deepEqual([...collectionQueries(app, page).rows.keys()], ['followups', 'customers']);
	const store = previewRecords(app);
	const data = { customers: await store.list(customers, ''), followups: await store.list(followups, '') };
	const html = blocks(app, page, data);
	assert.match(html, /class="site-metric"[\s\S]*<strong>1<\/strong>/);
	assert.match(html, /class="site-board"[\s\S]*客户名称示例/);
	assert.match(html, /class="site-cards"[\s\S]*跟进内容示例/);
	assert.match(html, /data-renderer-id="board"/);
});

test('同表两份卡片分别按自己的字段加载关联，重复单元保留设计标识、目标页和当前记录', async () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const page = blankSitePage('跟进摘要');
	app.site = { pages: [page], accent: '#096957', footer: '' };
	const summary = collectionBlock('cards', followups, undefined, ['content']);
	const owners = collectionBlock('cards', followups, undefined, ['owner']);
	owners.id = 'owners';
	page.components[0].children = [summary, owners];
	// The admin list has a foreign key that neither card uses yet.
	assert.deepEqual([...collectionQueries(app, page).rows.get('followups')], ['id', 'content', 'owner']);
	assert.equal(collectionQueries(app, page).rows.size, 1);
	app.pages[1].columns = ['owner'];
	const relation = cardField(followups.fields.find(field => field.id === 'customerId'));
	relation.props['data-detail'] = true;
	const heading = siteBlock('heading');
	heading.props['data-detail'] = true;
	const link = siteBlock('button', page.meta.id);
	summary.children.push(group('related', '关联客户', [heading, relation, link]));
	summary.props['data-columns'] = 2;
	assert.deepEqual([...collectionQueries(app, page).rows.keys()], ['followups', 'customers']);
	const design = validateApplication(app);
	const store = previewRecords(design);
	const data = { customers: await store.list(customers, ''), followups: await store.list(followups, '') };
	assert.equal(data.followups.length, 3);
	assert.equal(data.customers.length, 1);
	const canvas = new JSDOM(render(design, page.meta.id, 'design')).window.document;
	const runtime = new JSDOM(blocks(design, page, data)).window.document;
	const [main, people] = runtime.querySelectorAll('.site-cards');
	assert.deepEqual([...canvas.querySelectorAll('.site-cards')].map(list => list.outerHTML), [main.outerHTML, people.outerHTML]);
	assert.equal(main.style.getPropertyValue('--card-columns'), '2');
	assert.equal(main.querySelector('[data-field="owner"]'), null);
	assert.equal(people.querySelector('[data-field="content"], [data-field="customerId"]'), null);
	for (const row of data.followups) {
		const item = main.querySelector('[data-record-id="' + row.id + '"]');
		const content = item.querySelector('[data-field="content"]');
		assert.equal(content.textContent, row.content);
		assert.equal(content.querySelector('button'), null);
		const customer = item.querySelector('[data-renderer-id="' + relation.id + '"]');
		assert.equal(customer.querySelector('.muted').textContent, '客户');
		assert.match(customer.querySelector('button[aria-haspopup="dialog"]').textContent, /客户名称示例/);
		const title = item.querySelector('h2[data-detail] > button[type="button"]');
		assert.equal(title.textContent, '标题');
		assert.equal(title.tabIndex, 0);
		assert.equal(item.querySelector('button[data-page]').dataset.page, page.meta.id);
		assert.equal(item.querySelector('button[data-detail]').textContent, '查看详情');
		assert.equal(people.querySelector('[data-record-id="' + row.id + '"] [data-field="owner"]').textContent, row.owner);
	}
	assert.match(blocks(design, page, { followups: [] }), /暂无跟进记录/);
});

test('重复预览的样例遵守唯一约束，保存任一行不会与其他样例冲突', async () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	customers.fields.push({ id: 'flag', label: '标记', type: 'boolean', required: false, unique: true });
	followups.fields.find(field => field.id === 'customerId').unique = true;
	const page = blankSitePage('跟进');
	page.components[0].children = [collectionBlock('cards', customers), { ...collectionBlock('cards', followups), id: 'relations' }];
	app.site = { pages: [page], accent: '#096957', footer: '' };
	const records = previewRecords(validateApplication(app));
	assert.deepEqual((await records.list(customers, '')).map(row => [row.id, row.flag]), [[2, false], [1, true]]);
	assert.deepEqual((await records.list(followups, '')).map(row => row.customerId), [1]);
	await records.write({ table: customers, action: 'update', id: 2 }, { name: '青山' });
	assert.equal((await records.detail(customers, 2)).name, '青山');
});

test('受保护的应用先登录，令牌仅进入请求头，读取和写入均受会话约束', async () => {
	const app = customerApp();
	const member = { name: '林清', organization: '客户部', role: '跟进专员' };
	const grants = [{ pageId: tablePageId('customers'), actions: ['view', 'open'] }];
	const lifetime = new AbortController();
	const requests = [];
	const send = async (path, options) => {
		requests.push(path);
		const auth = options.headers.get('Authorization');
		if (path === '/auth/session' && !auth) { return Response.json({ required: true }); }
		assert.equal(auth, 'Bearer offline-test');
		assert.equal(options.cache, 'no-store');
		if (path === '/auth/session') { return Response.json({ required: true, member, grants }); }
		if (path === '/api/schema') { return Response.json(app); }
		if (path === '/forms.json') { return Response.json({}); }
		if (options.method === 'POST') { return Response.json({ error: '无权新增客户' }, { status: 403 }); }
		return Response.json({ error: '请重新登录' }, { status: 401 });
	};
	const expired = [];
	const login = token => openSession(token, lifetime.signal, reason => expired.push(reason), send);
	assert.equal(await login(''), undefined);
	assert.deepEqual(requests, ['/auth/session']);
	const client = await login('offline-test');
	const [table] = app.tables;
	const html = render(client.app, '', undefined, client.account);
	assert.match(html, /林清/);
	assert.match(html, /退出登录/);
	assert.doesNotMatch(html, /新增客户|offline-test/);
	assert.match(render(client.app, '', 'design'), /新增客户/);
	await assert.rejects(client.records.write({ action: 'create', table }, {}), /无权新增客户/);
	assert.deepEqual(expired, []);
	await assert.rejects(client.records.list(table, '', lifetime.signal), /请重新登录/);
	assert.deepEqual(expired, ['请重新登录']);
	assert.deepEqual(requests.slice(1), ['/auth/session', '/api/schema', '/forms.json', '/api/customers', '/api/customers']);
	grants.length = 0;
	await assert.rejects(login('offline-test'), /暂无可访问的页面/);
	assert.equal(requests.at(-1), '/auth/session');
});

test('访客登录入口保留，门户不展示数据表导航，无门户时可查阅授权表', async () => {
	const app = customerApp();
	app.site = portalTemplate();
	app.site.pages[0].components[0].children = [collectionBlock('cards', app.tables[0])];
	const grants = ['home', tablePageId('customers')].map(pageId => ({ pageId, actions: ['view'] }));
	const client = await openSession('', new AbortController().signal, assert.fail, async (path, options) => {
		assert.equal(options.headers.has('Authorization'), false);
		if (path === '/auth/session') { return Response.json({ required: true, guest: true, grants }); }
		return Response.json(path === '/api/schema' ? app : {});
	});
	const home = render(client.app, '', undefined, client.account);
	assert.match(home, /成员登录/);
	assert.doesNotMatch(home, /href="#\/table:|退出登录/);
	assert.match(home, /data-collection="customers"/);
	const list = render(customerApp(), '', undefined, client.account);
	assert.match(list, /当前角色没有可访问的页面/);
	assert.match(render(client.app, tablePageId('customers'), undefined, client.account), /找不到该页面/);
	assert.doesNotMatch(list, /新增客户/);
});

test('多行字段沿用表单生成的绑定和原始换行，筛选框仍是单行', () => {
	const app = customerApp();
	app.tables[1].fields.find(field => field.id === 'content').multiline = true;
	const { forms } = materialize(app);
	const props = findNode('input_content', forms.followups.components).props;
	const table = app.tables[1];
	const input = { table, app, field: table.fields.find(field => field.id === 'content'), initial: '第一段\n第二段', choices: {} };
	const html = fieldMarkup({ ...input, props });
	assert.match(html, /<textarea[^>]+name="content"/);
	assert.match(html, /第一段\n第二段/);
	assert.match(fieldMarkup({ ...input, filter: true }), /<input/);
});

test('预览流转从初始状态开始，禁止越级、直接改状态和流转后编辑，历史倒序且按记录隔离', async () => {
	const app = customerApp();
	const [table] = app.tables;
	table.fields.push({ id: 'stage', type: 'text', label: '进度', required: false, unique: false });
	table.workflow = { fieldId: 'stage', initial: '草稿', transitions: [
		{ id: 'submit', name: '提交', from: '草稿', to: '待审核', roleId: 'author' },
		{ id: 'approve', name: '通过', from: '待审核', to: '已通过', roleId: 'reviewer' }
	] };
	app.access = { organizations: [], roles: [
		{ id: 'author', name: '申请人', grants: [{ pageId: tablePageId(table.id), actions: ['view', 'create'] }] },
		{ id: 'reviewer', name: '审批人', grants: [{ pageId: tablePageId(table.id), actions: ['view'] }] }
	] };
	const store = previewRecords(validateApplication(app));
	assert.equal((await store.detail(table, 1)).stage, '草稿');
	const { id, stage } = await store.write({ table, action: 'create' }, { code: 'A02', name: '竹木' });
	assert.equal(stage, '草稿');
	await assert.rejects(store.transition(table, id, 'approve'), /当前状态/);
	await assert.rejects(store.write({ table, id, action: 'update' }, { stage: '已通过' }), /流程状态/);
	const submitted = await store.transition(table, id, 'submit');
	assert.deepEqual(availableTransitions(table, submitted).map(step => step.id), ['approve']);
	await assert.rejects(store.write({ table, id, action: 'update' }, { name: '松木' }), /初始状态/);
	await assert.rejects(store.write({ table, id, action: 'disable' }), /初始状态/);
	assert.equal((await store.transition(table, id, 'approve')).stage, '已通过');
	assert.deepEqual((await store.history(table, id)).map(entry => entry.role), ['审批人', '申请人']);
	assert.deepEqual(await store.history(table, 1), []);
	await store.write({ table, id: 1, action: 'disable' });
	await assert.rejects(store.transition(table, 1, 'submit'), /当前状态/);
});

test('商品橱窗按角色区分访客、会员和店员，停用商品下架，会员无需进入商品后台', async () => {
	const app = storefront();
	const [table] = app.tables;
	const [page] = app.site.pages;
	const store = previewRecords(app);
	const rows = await store.list(table, '');
	await store.write({ table, action: 'disable', id: rows[0].id });
	const data = { products: await store.list(table, '') };
	const guest = blocks(app, page, data, ['view'], true);
	assert.match(guest, /登录后下单/);
	assert.doesNotMatch(guest, /加入购物车|我的订单|全部订单|data-shop-action/);
	assert.ok(!guest.includes(rows[0].name));
	assert.ok(guest.includes(rows[1].name));
	const customer = blocks(app, page, data, ['view', 'order']);
	assert.match(customer, /加入购物车/);
	assert.match(customer, /data-shop-action="favorite"/);
	assert.match(customer, /¥119\.00/);
	assert.match(customer, /我的订单/);
	assert.doesNotMatch(customer, /全部订单|登录后下单/);
	const staff = blocks(app, page, data, ['view', 'manageOrders']);
	assert.match(staff, /全部订单/);
	assert.doesNotMatch(staff, /加入购物车|我的订单/);
	function home(action) {
		const role = app.access.roles.find(item => item.grants.some(grant => grant.actions.includes(action)));
		return render(app, '', undefined, { grants: role.grants, member: { name: '林青', role: role.name, organization: '野里' } });
	}
	assert.doesNotMatch(home('order'), /href="#\/table:products"/);
	assert.match(home('manageOrders'), /href="#\/table:products"/);
});

test('设计态的会员收藏展示可编辑商品，交互预览从空集合开始，按当前商品和会话隔离', async () => {
	const app = storefront();
	const [table] = app.tables;
	const saved = JSDOM.fragment(render(app, 'favorites', 'design'));
	assert.equal(saved.querySelectorAll('.shop-catalog [data-record-id]').length, 3);
	assert.equal(saved.querySelector('[data-record-id="3"] [data-field="name"] .site-text-detail').textContent, '暖光营灯');
	const records = previewRecords(app);
	assert.deepEqual(await records.favorites(table), []);
	assert.deepEqual(await records.setFavorite(table, 3, true), [3]);
	assert.deepEqual(await records.setFavorite(table, 3, true), [3]);
	assert.deepEqual(await records.setFavorite(table, 2, true), [2, 3]);
	assert.deepEqual(await records.setFavorite(table, 2, false), [3]);
	assert.deepEqual(await previewRecords(app).favorites(table), []);
	await records.write({ action: 'disable', table, id: 3 });
	assert.deepEqual(await records.favorites(table), []);
	await assert.rejects(records.setFavorite(table, 3, true), /下架/);
});

test('商城预览整单校验库存，分为单位计价，重复下单只扣一次，保留原商品快照', async () => {
	const app = storefront();
	const [table] = app.tables;
	const store = previewRecords(app);
	const [first, second] = await store.list(table, '');
	const update = { table, action: 'update', id: first.id };
	await assert.rejects(store.write(update, { price: 0.019 }), /两位小数/);
	await assert.rejects(store.write(update, { stock: 2.1 }), /非负整数/);
	await store.write(update, { price: 0.29 });
	const items = [{ productId: first.id, quantity: 2 }, { productId: second.id, quantity: second.stock + 1 }];
	const requestId = crypto.randomUUID();
	await assert.rejects(store.placeOrder(table, { requestId, items }), /库存不足/);
	assert.equal((await store.detail(table, first.id)).stock, first.stock);
	assert.deepEqual(await store.orders(table), []);
	items[1].quantity = 1;
	const receipt = await store.placeOrder(table, { requestId, items });
	assert.equal(receipt.totalCents, 58 + second.price * 100);
	assert.equal(receipt.items[0].priceCents, 29);
	await store.write(update, { name: '青釉杯', price: 42 });
	assert.deepEqual(await store.placeOrder(table, { requestId, items: [...items].reverse() }), receipt);
	assert.equal((await store.detail(table, first.id)).stock, first.stock - 2);
	assert.equal((await store.detail(table, second.id)).stock, second.stock - 1);
	assert.deepEqual(await store.orders(table), [receipt]);
	assert.equal(receipt.items[0].name, first.name);
	await assert.rejects(store.placeOrder(table, { requestId, items: items.slice(1) }), /已变更/);
	await assert.rejects(store.placeOrder(table, { requestId: crypto.randomUUID(), items: [items[0], items[0]] }), /仅可提交一次/);
	assert.deepEqual(await previewRecords(app).orders(table), []);
});

test('商城预览中店员收款、发货和退款后恢复库存，重试与重新进入预览互不影响', async () => {
	const app = storefront();
	const [table] = app.tables;
	const store = previewRecords(app);
	const first = await store.detail(table, 1);
	const order = await store.placeOrder(table, { requestId: crypto.randomUUID(), items: [{ productId: first.id, quantity: 2 }] });
	const pay = { action: 'pay', reference: 'P01', amountCents: order.totalCents };
	const refund = { action: 'refund', reference: 'R01', amountCents: order.totalCents };
	await assert.rejects(store.fulfill(table, order.id, refund), /当前订单状态/);
	await store.fulfill(table, order.id, pay);
	await store.fulfill(table, order.id, { action: 'ship', reference: 'ST01' });
	await store.fulfill(table, order.id, refund);
	await store.fulfill(table, order.id, refund);
	assert.deepEqual((await store.orders(table))[0].events.map(item => item.action), ['pay', 'ship', 'refund']);
	assert.equal((await store.detail(table, 1)).stock, first.stock);
	assert.deepEqual(await previewRecords(app).orders(table), []);
});

test('订单接口只接收标识和数量，断线重试复用原请求，修改购物车才生成新请求', async () => {
	const app = storefront();
	const [table] = app.tables;
	const { grants } = app.access.roles.find(role => role.grants.some(grant => grant.actions.includes('order')));
	const member = { name: '林青', organization: '会员中心', role: '会员' };
	const signal = new AbortController().signal;
	const sent = [];
	const store = previewRecords(app);
	const client = await openSession('test-token', signal, assert.fail, async (path, options) => {
		assert.equal(options.headers.get('Authorization'), 'Bearer test-token');
		if (path === '/auth/session') { return Response.json({ required: true, grants, member }); }
		if (path === '/api/schema') { return Response.json(app); }
		if (path === '/forms.json') { return Response.json({}); }
		assert.equal(path, '/api/products/orders');
		if (options.method !== 'POST') { return Response.json(await store.orders(table)); }
		const body = JSON.parse(options.body);
		sent.push(body);
		const receipt = await store.placeOrder(table, body);
		if (sent.length === 1) { throw new TypeError('连接已中断'); }
		return Response.json(receipt);
	});
	const review = reviewOrder(changeQuantity({ items: [] }, 1, 2));
	const submit = ({ items, requestId }) => client.records.placeOrder(table, { items, requestId });
	await assert.rejects(submit(review), /连接已中断/);
	const receipt = await submit(reviewOrder(review));
	assert.ok(review.requestId);
	assert.deepEqual(sent[0], { items: [{ productId: 1, quantity: 2 }], requestId: review.requestId });
	assert.deepEqual(sent[1], sent[0]);
	assert.deepEqual(await client.records.orders(table, signal), [receipt]);
	assert.notEqual(reviewOrder(changeQuantity(review, 1, 1)).requestId, review.requestId);
	assert.deepEqual(changeQuantity(review, 1, 0).items, []);
});

test('刊物预览的首页展示生效快照，工作稿另存、待审和下线都与读者视图隔离', async () => {
	const app = contentStudio();
	const table = app.tables[0];
	const store = previewRecords(app);
	const reader = { ...store, reading: true };
	const before = await reader.detail(table, 1);
	await store.write({ action: 'update', table, id: 1 }, { $version: 1, title: '冬日特刊' });
	await store.decide(table, 1, { version: 2, action: 'submit' });
	assert.equal((await store.list(table, '$status=pending', undefined, ['$status']))[0].$status, 'pending');
	assert.equal((await reader.detail(table, 1)).title, before.title);
	assert.equal((await reader.list(table, 'q=冬日特刊')).length, 0);
	await store.decide(table, 1, { version: 2, action: 'approve' });
	assert.equal((await reader.detail(table, 1)).title, '冬日特刊');
	await store.decide(table, 1, { version: 2, action: 'unpublish' });
	assert.equal(await reader.count(table), await store.count(table) - 1);
});
