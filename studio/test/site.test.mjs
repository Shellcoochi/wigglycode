/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, emptyApp, referencesFor, renameField, tablePageId, validateApplication, visitPage } from '../out/application.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { applyPageOperations, findNode, validatePage } from '../out/pageModel.js';
import { bindCollection, blankSitePage, cardBindings, cardDetail, cardField, changeCardSource, collectionBlock, group, portalTemplate, siteBlock, sitePage } from '../out/site.js';

test('无表门户直接通过工程校验，封面、插画、导航与排列在设计包往返后保持一致', () => {
	const app = validateApplication({ ...emptyApp(), site: portalTemplate() });
	const design = materialize(app);
	assert.deepEqual(design.forms, {});
	const archive = exportDesign(design, []);
	const { design: restored } = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	assert.deepEqual(restored, design);
	const [home, work, about] = restored.app.site.pages;
	assert.equal(findNode('explore', home.components).props['data-page'], work.meta.id);
	assert.equal(findNode('about-us', work.components).props['data-page'], about.meta.id);
	assert.equal(findNode('go-home', about.components).props['data-page'], home.meta.id);
	assert.match(findNode('cover', home.components).props.src, /^data:image\/svg\+xml,/);
});

test('空白页可按次序添加、编辑和移动物料，链接同时支持站内页与业务页', () => {
	const app = customerApp();
	const page = blankSitePage('项目简介');
	const second = blankSitePage('项目介绍');
	assert.notEqual(page.meta.id, second.meta.id);
	const blocks = ['heading', 'paragraph', 'image', 'button', 'group'];
	const edited = applyPageOperations(page, [
		...blocks.map(kind => ({ type: 'insert', parentId: 'root', node: siteBlock(kind, second.meta.id) })),
		{ type: 'update', id: 'heading', patch: { props: { children: '关于新展览' } } },
		{ type: 'move', id: 'photo', parentId: 'container', index: 0 },
		{ type: 'update', id: 'button', patch: { props: { 'data-page': tablePageId(app.tables[0].id) } } },
		{ type: 'remove', id: 'paragraph' }
	]);
	assert.deepEqual(page.components[0].children, []);
	assert.deepEqual(edited.components[0].children.map(item => item.id), ['heading', 'button', 'container']);
	assert.equal(findNode('heading', edited.components).props.children, '关于新展览');
	assert.equal(findNode('container', edited.components).children[0].id, 'photo');
	validateApplication({ ...app, site: { pages: [edited, second], accent: '#1f5c52', footer: '' } });
});

test('数据区块切换表或视图时清除旧的分组字段，原始页面与区块布局不变', () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const page = blankSitePage('统计');
	const board = collectionBlock('board', customers, 'active');
	const added = applyPageOperations(page, [{ type: 'insert', parentId: 'root', node: board }]);
	const summary = applyPageOperations(added, [
		{ type: 'insert', parentId: 'root', node: collectionBlock('metric', customers) }
	]);
	const site = { pages: [summary], accent: '#1f5c52', footer: '' };
	validateApplication({ ...app, site });
	const rebound = bindCollection(added, board.id, 'board', followups, 'owner');
	const before = findNode(board.id, added.components);
	assert.equal(before.props['data-group'], 'active');
	assert.equal(findNode(board.id, rebound.components).props['data-group'], 'owner');
	for (const view of ['metric', 'cards']) {
		const result = bindCollection(rebound, board.id, view, followups);
		const block = findNode(board.id, result.components);
		assert.deepEqual(block.style, before.style);
		assert.equal(block.props['data-collection'], followups.id);
		assert.equal(block.props['data-view'], view);
		assert.equal(Object.hasOwn(block.props, 'data-group'), false);
		validateApplication({ ...app, site: { ...site, pages: [result] } });
	}
	assert.throws(() => bindCollection(page, 'root', 'cards', customers), /数据区块/);
	assert.deepEqual(validatePage(added), added);
});

test('同表两份卡片独立编排，嵌套字段改名保留绑定，后台列表修改与新增字段不改变卡片', () => {
	const app = customerApp();
	const [customers] = app.tables;
	const compact = collectionBlock('cards', customers, undefined, ['name', 'createdAt']);
	const full = collectionBlock('cards', customers, undefined, ['code', 'phone', 'id']);
	full.id = 'full';
	const name = compact.children[0];
	const page = applyPageOperations(sitePage('home', '首页', [compact, full]), [
		{ type: 'insert', parentId: compact.id, node: group('intro', '简介', []), index: 0 },
		{ type: 'move', id: name.id, parentId: 'intro' },
		{ type: 'update', id: compact.id, patch: { props: { 'data-columns': 3 } } }
	]);
	app.site = { pages: [page], accent: '#136e65', footer: '' };
	const owners = new Map();
	visitPage(page.components[0], (node, card) => owners.set(node.id, card?.id));
	assert.equal(owners.get(name.id), compact.id);
	assert.equal(owners.get(full.id), undefined);
	assert.equal(owners.get(full.children[0].id), full.id);
	assert.ok(referencesFor(app, customers.id, 'name').includes('首页 · 数据卡片 · 客户名称'));
	const next = applyApplicationOperations(app, [
		{ type: 'patchPage', tableId: customers.id, patch: { columns: ['active'] } },
		{ type: 'addField', tableId: customers.id, field: { id: 'notes', label: '内部备注', type: 'text', required: false, unique: false } }
	]).app;
	assert.deepEqual(next.site, app.site);
	const relabeled = applyApplicationOperations(next, [
		{ type: 'setFieldLabel', tableId: customers.id, fieldId: 'name', label: '企业名称' }
	]).app;
	assert.equal(findNode(name.id, relabeled.site.pages[0].components).title, '企业名称');
	assert.equal(name.title, '客户名称');
	const renamed = renameField(next, customers.id, 'name', 'customerName');
	const archive = exportDesign(materialize(renamed), []);
	const { design } = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	const nodes = design.app.site.pages[0].components;
	assert.equal(findNode(name.id, nodes).props['data-field'], 'customerName');
	assert.equal(findNode(name.id, page.components).props['data-field'], 'name');
	assert.equal(findNode(compact.id, nodes).props['data-columns'], 3);
	assert.deepEqual(findNode(full.id, nodes), full);
});

test('保留卡片排版换表，嵌套的重复字段可分别映射，详情保持当前记录', () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const cards = collectionBlock('cards', customers, undefined, ['name', 'name', 'id', 'createdAt']);
	const sibling = collectionBlock('cards', customers, undefined, ['name']);
	sibling.id = 'sibling';
	const [headline, name, id, created, detail] = cards.children;
	headline.props['data-detail'] = true;
	name.title = '署名';
	cards.title = '最新动态';
	cards.props['data-columns'] = 2;
	cards.children = [headline, group('byline', '摘要', [
		siteBlock('image'), group('author', '作者', [name, id, created]), detail, siteBlock('button', 'home')
	], { gap: 16 }, true)];
	const page = sitePage('home', '首页', [cards, sibling]);
	const original = structuredClone(page);
	const bindings = cardBindings(cards, customers);
	assert.deepEqual(bindings.map(item => item.field.id), ['name', 'name', 'id', 'createdAt']);
	assert.deepEqual(bindings[1].path, ['摘要', '作者']);
	const next = changeCardSource(page, cards.id, customers, followups, new Map([
		[headline.id, 'content'], [name.id, 'owner'], [id.id, 'id'], [created.id, 'createdAt']
	]));
	validateApplication({ ...app, site: { pages: [next], accent: '#136e65', footer: '' } });
	assert.deepEqual(page, original);
	const expected = structuredClone(page.components);
	findNode(cards.id, expected).props['data-collection'] = followups.id;
	findNode(headline.id, expected).props['data-field'] = 'content';
	findNode(headline.id, expected).title = '跟进内容';
	findNode(name.id, expected).props['data-field'] = 'owner';
	assert.deepEqual(next.components, expected);
});

test('换表时必须逐项确认，系统字段也不能隐式沿用，映射失败保留原稿', () => {
	const [customers, followups] = customerApp().tables;
	const cards = collectionBlock('cards', customers, undefined, ['name', 'id']);
	const [name, id, detail] = cards.children;
	const page = sitePage('home', '首页', [cards]);
	const original = structuredClone(page);
	const change = entries => changeCardSource(page, cards.id, customers, followups, new Map(entries));
	const complete = [[name.id, 'content'], [id.id, 'id']];
	assert.throws(() => change([complete[0]]), /ID.*选择新字段/);
	assert.throws(() => change([complete[0], [id.id, 'phone']]), /跟进记录.*phone/);
	assert.throws(() => change([...complete, [detail.id, 'owner']]), /字段映射/);
	assert.throws(() => changeCardSource(page, cards.id, followups, customers, new Map()), /当前来源/);
	assert.deepEqual(page, original);
	cards.children = [detail];
	cards.title = '客户 · 数据卡片';
	const rebound = findNode(cards.id, change([]).components);
	assert.deepEqual(rebound.children, [detail]);
	assert.equal(rebound.title, '跟进记录 · 数据卡片');
});

test('重新生成卡片时重建单元，切换为统计后移除列数与内容', () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const cards = collectionBlock('cards', customers, undefined, ['id', 'phone']);
	cards.props['data-columns'] = 2;
	cards.children.push(siteBlock('paragraph'));
	const page = sitePage('home', '首页', [cards]);
	const unchanged = bindCollection(page, cards.id, 'cards', customers);
	assert.deepEqual(unchanged.components, page.components);
	const rebound = bindCollection(page, cards.id, 'cards', followups, undefined, ['id', 'content']);
	const items = findNode(cards.id, rebound.components).children;
	assert.deepEqual(items.slice(0, -1).map(item => item.props['data-field']), ['id', 'content']);
	assert.equal(items.at(-1).props['data-detail'], true);
	assert.notEqual(items[0].id, cards.children[0].id);
	const stats = bindCollection(rebound, cards.id, 'metric', followups);
	const metric = findNode(cards.id, stats.components);
	assert.deepEqual(metric.children, []);
	assert.equal(Object.hasOwn(metric.props, 'data-columns'), false);
	assert.throws(() => bindCollection(page, cards.id, 'cards', followups, undefined, ['phone']), /跟进记录.*phone/);
});

test('校验卡片作用域、绑定目标、详情动作与布局参数，允许移空单元后再编辑', () => {
	const app = customerApp();
	const [customers] = app.tables;
	const cards = collectionBlock('cards', customers);
	const check = node => validateApplication({
		...app, site: { pages: [sitePage('home', '首页', [node])], accent: '#136e65', footer: '' }
	});
	const inside = node => check({ ...cards, children: [node] });
	check({ ...cards, children: [] });
	assert.throws(() => check(cardField(customers.fields[0])), /数据卡片内/);
	assert.throws(() => check(cardDetail()), /数据卡片内/);
	assert.throws(() => inside(group('nested', '嵌套', [collectionBlock('metric', customers)])), /不能嵌套/);
	assert.throws(() => check({ ...collectionBlock('board', customers), children: [siteBlock('paragraph')] }), /数据区块/);
	assert.throws(() => inside({ ...cards.children[0], props: { 'data-field': 'hidden' } }), /客户.*hidden/);
	assert.throws(() => inside({ ...cards.children[0], props: { 'data-field': 'phone', children: '静态文案' } }), /字段绑定/);
	assert.throws(() => inside({ ...cards.children[0], props: { 'data-label': true } }), /字段绑定/);
	assert.throws(() => inside({ ...cardDetail(), props: { 'data-detail': true, 'data-page': 'home' } }), /同时跳转/);
	const title = siteBlock('heading');
	title.props['data-detail'] = true;
	inside(title);
	assert.throws(() => check(title), /数据卡片内/);
	assert.throws(() => inside({ ...title, props: { ...title.props, 'data-page': 'home' } }), /同时跳转/);
	assert.throws(() => inside({ ...title, props: { ...title.props, 'data-detail': 'true' } }), /当前记录详情/);
	assert.throws(() => inside({ ...siteBlock('image'), props: { 'data-detail': true } }), /只有文字和按钮/);
	for (const count of [0, 5, 2.4, '2']) {
		assert.throws(() => check({ ...cards, props: { ...cards.props, 'data-columns': count } }), /列数/);
	}
	for (const key of ['data-field', 'data-label', 'data-detail', 'data-columns']) {
		assert.throws(() => inside({ ...cardDetail(), bindings: { [key]: { type: 'static' } } }), /固定的目标/);
	}
});

test('侧栏分组、头像入口和快捷录入可往返，拒绝不存在的保存目标和错列的共享数据', () => {
	const panel = (kind, destination) => ({
		id: kind, componentName: 'DisplayData',
		props: { kind, dataset: 'inventory', text: '商品\t库存\n咖啡\t12', destination }
	});
	const list = sitePage('inventory', '库存', [panel('records', '')]);
	list.meta.menuGroup = '仓库';
	const entry = sitePage('add', '入库', [panel('entry', 'inventory')]);
	entry.meta.menuSlot = 'quick';
	const profile = blankSitePage('个人中心', 'profile');
	profile.meta.menuSlot = 'account';
	const app = { ...emptyApp(), site: { header: { sidebar: true }, pages: [list, entry, profile], accent: '#2563eb', footer: '' } };
	const design = materialize(validateApplication(app));
	assert.deepEqual(parseDesignArchive(exportDesign(design, [])).design, design);
	const props = entry.components[0].children[0].props;
	props.destination = 'removed';
	assert.throws(() => validateApplication(app), /目标页面不存在/);
	props.destination = 'inventory';
	props.text = '库存\t商品\n12\t咖啡';
	assert.throws(() => validateApplication(app), /列名和顺序不一致/);
});
