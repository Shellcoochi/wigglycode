/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp, emptyApp, renameField, tablePageId, validateApplication, visitPage } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { writeStarter } from '../out/start.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { findNode } from '../out/pageModel.js';
import { bindCollection, cardBindings, changeCardSource, collectionBlock, portalTemplate, shopAction } from '../out/site.js';
import { contentStudio, expenseApproval, productTable, salesBoard, storefront } from '../out/starters.js';

/** Check the actual artifacts handed to another workspace, including generated input bindings. */
function roundTrip(app) {
	const design = materialize(app);
	const archive = exportDesign(design, []);
	const { design: restored } = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	assert.deepEqual(restored, design);
	return restored;
}

function collections(page) {
	const views = [];
	visitPage(page.components[0], node => {
		const table = node.props?.['data-collection'];
		if (table) { views.push([table, node.props['data-view'], node.props['data-group']]); }
	});
	return views;
}

test('内容模板的匿名角色只读，文章卡片显示摘要，编辑表单保留多行正文', () => {
	const { app, forms } = roundTrip(contentStudio());
	const [home] = app.site.pages;
	const { roles, organizations, publicRoleId } = app.access;
	const guest = roles.find(role => role.id === publicRoleId);
	const editor = roles.find(role => role.name === '编辑');
	assert.deepEqual(guest.grants, [
		{ pageId: home.meta.id, actions: ['view'] },
		{ pageId: tablePageId('articles'), actions: ['view'], readFields: ['title', 'category', 'author', 'summary', 'body'] }
	]);
	assert.deepEqual(organizations[0].roleIds, [editor.id, app.tables[0].publication.reviewerRoleId]);
	assert.deepEqual(editor.grants.find(grant => grant.pageId === tablePageId('articles')).actions, ['view', 'open', 'create', 'update']);
	assert.deepEqual(collections(home), [['articles', 'cards', undefined]]);
	const cards = findNode('collection-cards-articles', home.components);
	assert.deepEqual(cards.children.slice(0, -1).map(node => node.props['data-field']), ['title', 'category', 'author', 'summary', 'createdAt']);
	assert.equal(cards.children.at(-1).props['data-detail'], true);
	assert.equal(app.pages[0].display, '{{title}}');
	assert.ok(app.pages[0].columns.includes('summary'));
	assert.ok(!app.pages[0].columns.includes('body'));
	assert.equal(findNode('input_body', forms.articles.components).props.multiline, true);
	assert.equal(findNode('input_title', forms.articles.components).props.multiline, undefined);
	guest.grants[1].actions.push('update');
	assert.throws(() => validateApplication(app), /公开角色/);
});

test('销售看板的订单阶段与客户引用在设计包中保持一致，观察员不能写入', () => {
	const { app, forms } = roundTrip(salesBoard());
	assert.deepEqual(collections(app.site.pages[0]), [
		['customers', 'metric', undefined],
		['orders', 'metric', undefined],
		['orders', 'chart', 'stage']
	]);
	const page = app.pages.find(item => item.tableId === 'orders');
	assert.ok(page.columns.includes('customerId') && page.filters.includes('stage'));
	assert.equal(findNode('input_customerId', forms.orders.components).props['data-field'], 'customerId');
	const rule = app.rules.find(item => item.tableId === 'orders');
	assert.ok(rule.enabled && rule.referenceId === 'customerId' && rule.activeFieldId === 'active');
	assert.equal(app.access.publicRoleId, undefined);
	const [viewer, seller] = app.access.roles;
	assert.deepEqual(app.access.organizations[0].roleIds, [viewer.id, seller.id]);
	assert.ok(viewer.grants.slice(1).every(grant => grant.scope === 'subtree'));
	assert.ok(seller.grants.slice(1).every(grant => grant.scope === 'organization'));
	assert.ok(viewer.grants.every(grant => grant.actions.length === 1 && grant.actions[0] === 'view'));
	assert.deepEqual(viewer.grants.map(grant => grant.pageId), [app.site.pages[0].meta.id, tablePageId('customers'), tablePageId('orders')]);
	assert.ok(seller.grants.find(grant => grant.pageId === tablePageId('customers')).actions.includes('disable'));
	assert.ok(seller.grants.find(grant => grant.pageId === tablePageId('orders')).actions.includes('create'));
});

test('报销模板支持退回、重提和通过，状态仅用于展示与筛选', () => {
	const { app, forms } = roundTrip(expenseApproval());
	const [page] = app.pages;
	const [applicant, reviewer] = app.access.roles;
	assert.equal(app.access.publicRoleId, undefined);
	assert.deepEqual(app.access.organizations[0].roleIds, [applicant.id, reviewer.id]);
	assert.equal(applicant.grants[0].scope, 'own');
	assert.equal(reviewer.grants[0].scope, 'organization');
	assert.deepEqual(applicant.grants[0].actions, ['view', 'open', 'create', 'update']);
	assert.deepEqual(reviewer.grants[0].actions, ['view', 'open']);
	const { workflow } = app.tables[0];
	assert.ok(page.columns.includes(workflow.fieldId) && page.filters.includes(workflow.fieldId));
	assert.ok(!page.fields.includes(workflow.fieldId));
	assert.equal(findNode('input_status', forms.expenses.components), undefined);
	const moves = (state, role) => workflow.transitions
		.filter(item => item.from === state && item.roleId === role.id).map(item => [item.id, item.to]);
	assert.equal(workflow.initial, '草稿');
	assert.deepEqual(moves('草稿', applicant), [['submit', '待审批']]);
	assert.deepEqual(moves('待审批', reviewer), [['approve', '已通过'], ['return', '草稿']]);
	assert.deepEqual(moves('待审批', applicant), []);
	assert.deepEqual(moves('草稿', reviewer), []);
	assert.ok(!workflow.transitions.some(item => item.from === '已通过'));
});

test('小店模板把匿名浏览、会员下单和店员管理分开授权', () => {
	const { app, forms } = roundTrip(storefront());
	const [home, favorites] = app.site.pages;
	const [products] = app.tables;
	assert.deepEqual(products.catalog, { nameField: 'name', priceField: 'price', stockField: 'stock' });
	assert.deepEqual(collections(home), [['products', 'shop', undefined]]);
	assert.deepEqual(collections(favorites), [['products', 'shop', undefined]]);
	assert.equal(findNode('collection-shop-products', favorites.components).props['data-favorites'], true);
	assert.equal(findNode('input_description', forms.products.components).props.multiline, true);
	assert.ok(app.pages[0].columns.includes('category') && app.pages[0].columns.includes('description'));
	const [guest, member, staff] = app.access.roles;
	assert.equal(app.access.publicRoleId, guest.id);
	assert.deepEqual(app.access.organizations.map(org => org.roleIds), [[member.id], [staff.id]]);
	for (const role of [guest, member, staff]) {
		assert.deepEqual(role.grants.find(grant => grant.pageId === home.meta.id).actions, ['view']);
		assert.equal(role.grants.some(grant => grant.pageId === favorites.meta.id), role === member);
	}
	const rights = role => role.grants.find(grant => grant.pageId === tablePageId(products.id)).actions;
	assert.deepEqual(rights(guest), ['view']);
	assert.deepEqual(rights(member), ['view', 'order']);
	assert.deepEqual(rights(staff), ['view', 'open', 'export', 'create', 'update', 'disable', 'manageOrders', 'fulfill']);
	const renamed = renameField(app, products.id, 'stock', 'available');
	assert.equal(renamed.tables[0].catalog.stockField, 'available');
	for (const page of renamed.site.pages) {
		assert.ok(findNode('collection-shop-products', page.components).children.some(child => child.props['data-field'] === 'available'));
	}
});

test('更换商品表保留单元排版、会员筛选和动作，改成普通列表后移除商品专属设置', () => {
	const app = storefront();
	const source = app.tables[0];
	const favorites = app.site.pages[1];
	const shop = findNode('collection-shop-products', favorites.components);
	const target = productTable('goods', '商品目录', 0, 0);
	const bindings = cardBindings(shop, source);
	const mapping = new Map(bindings.map(({ node, field }) => [node.id, field.id]));
	assert.throws(() => changeCardSource(favorites, shop.id, source, customerApp().tables[0], mapping), /商品表/);
	const rebound = changeCardSource(favorites, shop.id, source, target, mapping);
	const next = findNode(shop.id, rebound.components);
	assert.deepEqual(next.children, shop.children);
	assert.equal(next.props['data-collection'], 'goods');
	assert.equal(next.props['data-favorites'], true);
	assert.equal(next.props['data-columns'], 2);
	const regenerated = bindCollection(rebound, shop.id, 'shop', target, undefined, ['price']);
	assert.equal(findNode(shop.id, regenerated.components).props['data-favorites'], true);
	const cards = bindCollection(regenerated, shop.id, 'cards', target);
	assert.equal(findNode(shop.id, cards.components).props['data-favorites'], undefined);
	assert.equal(findNode(shop.id, cards.components).children.some(item => item.props['data-shop-action']), false);
	assert.equal(findNode(shop.id, bindCollection(cards, shop.id, 'metric', target).components).props['data-columns'], undefined);
});

test('收藏与加购必须放在商品橱窗内，不能与跳转或详情动作混用', () => {
	const app = storefront();
	const [home] = app.site.pages;
	const action = shopAction('cart');
	home.components[0].children.push(action);
	assert.throws(() => validateApplication(app), /商品操作/);
	home.components[0].children.pop();
	findNode('collection-shop-products', home.components).children.push(action);
	action.props['data-page'] = home.meta.id;
	assert.throws(() => validateApplication(app), /商品操作/);
	delete action.props['data-page'];
	action.props['data-detail'] = true;
	assert.throws(() => validateApplication(app), /商品操作/);
});

test('商品橱窗不能绑定普通表，仍有橱窗或订单授权时不能取消商品配置', () => {
	const app = storefront();
	const [ordinary] = customerApp().tables;
	const [home] = app.site.pages;
	const [products] = app.tables;
	assert.throws(() => collectionBlock('shop', ordinary), /商品表/);
	assert.throws(() => bindCollection(home, 'collection-shop-products', 'shop', ordinary), /商品表/);
	delete products.catalog;
	assert.throws(() => validateApplication(app), /数据区块/);
	app.site.pages = app.site.pages.map(page => bindCollection(page, 'collection-shop-products', 'cards', products));
	assert.throws(() => validateApplication(app), /商品表/);
});

test('六种应用模板和空白应用都能创建、重开，已有目录不覆盖，工程标识独立', async t => {
	const ids = new Set();
	for (const app of [emptyApp(), { ...emptyApp(), site: portalTemplate() }, customerApp(), contentStudio(), salesBoard(), expenseApproval(), storefront()]) {
		const folder = mkdtempDisposableSync(join(tmpdir(), 'studio-create-'));
		t.after(() => folder.remove());
		await writeStarter(folder.path, app);
		const project = await snapshot(folder.path);
		assert.deepEqual(project.app, app);
		assert.deepEqual(project.pages, Object.values(materialize(app).forms));
		assert.equal(ids.has(project.projectId), false);
		ids.add(project.projectId);
		await assert.rejects(writeStarter(folder.path, customerApp()), { code: 'EEXIST' });
		project.check();
	}
});

test('模板校验失败不会在所选目录创建空工程', async t => {
	const folder = mkdtempDisposableSync(join(tmpdir(), 'studio-create-'));
	t.after(() => folder.remove());
	await assert.rejects(writeStarter(folder.path, { ...emptyApp(), name: '' }), /名称/);
	assert.deepEqual(readdirSync(folder.path), []);
});
