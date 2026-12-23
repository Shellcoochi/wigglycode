/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyApplicationOperations, emptyApp, validateApplication, visitPage } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { findNode } from '../out/pageModel.js';
import { planImport } from '../out/projectImport.js';
import { independent, instantiate, sharedComponents, sharedScope, syncShared } from '../out/sharedComponents.js';
import { collectionBlock, group, siteBlock, sitePage, text } from '../out/site.js';
import { writeStarter } from '../out/start.js';
import { storefront } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { endpoint } from './http.mjs';

/** One definition and two instances on another page distinguish local edits from inherited ones. */
function campaign() {
	const heading = text('heading', '标题', '夏日上新', { fontSize: 32 });
	heading.breakpoints = { mobile: { fontSize: 20 } };
	const slot = group('copy', '介绍', [siteBlock('paragraph')]);
	slot.slot = '正文';
	const banner = group('banner', '活动横幅', [heading, slot, siteBlock('button', 'home')]);
	banner.shared = { id: 'promotion', name: '活动横幅' };
	const home = sitePage('home', '首页', [instantiate(banner, 'first'), instantiate(banner, 'second')]);
	return validateApplication({
		...emptyApp(), site: { accent: '#136e65', footer: '', pages: [sitePage('offers', '活动', [banner]), home] }
	});
}

/** Test the same complete edit boundary used by the workspace, keeping the old snapshot available for undo. */
function editSource(app, edit) {
	const draft = structuredClone(app);
	edit(draft.site.pages[0].components[0].children[0]);
	return validateApplication(syncShared(app, draft));
}

test('初建与重置实例均与主组件隔离，主组件重排后局部文案、样式和移动端覆盖跟随原节点', () => {
	const app = campaign();
	const [offers, home] = app.site.pages;
	const banner = findNode('banner', offers.components);
	const [first] = home.components[0].children;
	const heading = findNode('first--heading', home.components);
	heading.props.children = '会员专享';
	heading.style.color = '#334455';
	delete heading.style.lineHeight;
	heading.breakpoints.mobile = { fontSize: 18, color: null };
	findNode('first--button', home.components).props['data-page'] = 'offers';
	const undo = structuredClone(app);
	const next = editSource(app, node => {
		const [title, copy, button] = node.children;
		title.props.children = '秋日上新';
		title.style = { ...title.style, fontSize: 36, color: '#113322', lineHeight: 2 };
		title.breakpoints = { tablet: { fontSize: 28 }, mobile: { fontSize: 22, fontWeight: 600 } };
		button.props.children = '逛逛新品';
		delete button.props['data-page'];
		node.children = [button, title, text('tag', '标题', '新品', {}), copy];
	});
	const [local, other] = next.site.pages[1].components[0].children;
	assert.deepEqual(local.children.map(item => item.id), ['first--button', 'first--heading', 'first--tag', 'first--copy']);
	assert.deepEqual(local.children[0].props, { children: '逛逛新品', 'data-page': 'offers' });
	assert.equal(local.children[1].props.children, '会员专享');
	assert.equal(local.children[1].style.color, '#334455');
	assert.equal(local.children[1].style.fontSize, 36);
	assert.ok(!Object.hasOwn(local.children[1].style, 'lineHeight'));
	assert.deepEqual(local.children[1].breakpoints, { tablet: { fontSize: 28 }, mobile: { fontSize: 18, color: null, fontWeight: 600 } });
	assert.equal(other.children[1].props.children, '秋日上新');
	assert.equal(other.children[1].style.color, '#113322');
	assert.equal(other.children[0].props['data-page'], undefined);
	assert.deepEqual(app, undo);

	const reset = instantiate(banner, first.id);
	assert.equal(reset.children[0].props.children, '夏日上新');
	reset.children[0].props.children = '独立文案';
	reset.children[0].style.fontSize = 14;
	reset.children[0].breakpoints.mobile.fontSize = 10;
	assert.deepEqual(app, undo);
});

test('独立插槽保留自己的内容，禁止主组件误删，解除关联后只同步其余实例', () => {
	const app = campaign();
	const home = app.site.pages[1];
	const slot = findNode('first--copy', home.components);
	slot.customSlot = true;
	slot.children = [text('notice', '提示', '本店限定', {})];
	assert.equal(sharedScope(home, 'notice').locked, false);
	assert.equal(sharedScope(home, 'notice').slot, slot);
	assert.equal(sharedScope(home, 'first--heading').locked, true);
	assert.equal(sharedScope(home, 'second--paragraph').locked, true);
	const next = editSource(app, node => {
		node.children[1].children[0].props.children = '所有门店均可使用';
		node.children[1].style.gap = 24;
	});
	const [first, second] = next.site.pages[1].components[0].children;
	assert.deepEqual(first.children[1].children, slot.children);
	assert.equal(first.children[1].style.gap, 24);
	assert.equal(second.children[1].children[0].props.children, '所有门店均可使用');
	const removeSlot = node => node.children.splice(1, 1);
	assert.throws(() => editSource(next, removeSlot), /插槽.*正文.*独立内容/);
	assert.throws(() => editSource(next, node => { delete node.children[1].slot; }), /插槽.*正文/);
	const detached = independent(first);
	next.site.pages[1].components[0].children[0] = detached;
	const result = editSource(next, removeSlot);
	const [kept, updated] = result.site.pages[1].components[0].children;
	assert.deepEqual(kept, detached);
	assert.equal(kept.children[1].children[0].props.children, '本店限定');
	assert.equal(updated.children.length, 2);
	assert.equal(sharedComponents(result.site.pages).instances.length, 1);
	assert.equal(sharedScope(result.site.pages[1], 'notice').owner, undefined);
	assert.equal(first.children[1].customSlot, true);
});

test('工程校验拒绝孤立实例、结构偏离、嵌套共享组件和非法插槽', () => {
	const app = campaign();
	const archive = exportDesign(materialize(app), []);
	function reject(edit, reason) {
		const invalid = structuredClone(archive);
		const [offers, home] = invalid.app.site.pages;
		edit(offers.components[0].children[0], home.components[0].children[0]);
		assert.throws(() => parseDesignArchive(invalid), reason);
	}
	reject((source, instance) => { instance.instanceOf = 'missing'; }, /缺少主组件/);
	reject((source, instance) => { instance.children.reverse(); }, /实例结构/);
	reject(source => { source.children[1].shared = { id: 'nested', name: '嵌套' }; }, /不能嵌套/);
	reject(source => { source.children[1].customSlot = true; }, /仅实例/);
	reject(source => { source.children[0].slot = '标题'; }, /普通容器/);
	reject(source => { source.children.push({ ...group('more', '附注', []), slot: '正文' }); }, /插槽名称重复/);
});

test('导出到另一个工程后，AI 修改主组件和单个实例仍按原关联同步，重开保留覆盖', async () => {
	using source = mkdtempDisposableSync(join(tmpdir(), 'shared-source-'));
	using target = mkdtempDisposableSync(join(tmpdir(), 'shared-target-'));
	await writeStarter(source.path, campaign());
	const original = await snapshot(source.path);
	const archive = exportDesign(original.prepare(original.app), original.pages);
	const incoming = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	await writeStarter(target.path, emptyApp());
	const destination = await snapshot(target.path);
	await destination.save(incoming.design, planImport(destination.pages, incoming.pages));
	const imported = await snapshot(target.path);
	assert.deepEqual(imported.app.site, original.app.site);
	const { app } = applyApplicationOperations(imported.app, [
		{ type: 'setPageText', pageId: 'home', nodeId: 'first--heading', text: '会员专场' },
		{ type: 'setPageText', pageId: 'offers', nodeId: 'heading', text: '秋日上新' }
	]);
	await imported.save(imported.prepare(app));
	const reopened = await snapshot(target.path);
	const { definitions, instances } = sharedComponents(reopened.app.site.pages);
	assert.equal(definitions.get('promotion').node.children[0].props.children, '秋日上新');
	assert.deepEqual(instances.map(item => item.node.children[0].props.children), ['会员专场', '秋日上新']);
	assert.deepEqual((await snapshot(source.path)).app, original.app);
});

/** The member can use a favorites-only instance without access to the page that owns its design. */
function memberStore() {
	const app = storefront();
	const shelf = collectionBlock('shop', app.tables[0], undefined, ['name', 'description', 'price', 'stock']);
	shelf.shared = { id: 'shelf', name: '推荐商品' };
	shelf.children.push(
		siteBlock('button', 'store'), { ...siteBlock('button', 'store'), id: 'privateLink' },
		{ ...group('afterword', '提示', []), slot: '附注' }
	);
	const saved = instantiate(shelf, 'saved');
	saved.props['data-favorites'] = true;
	saved.props['data-columns'] = 2;
	saved.children[1].props = { children: '常购清单' };
	const notice = findNode('saved--afterword', [saved]);
	notice.customSlot = true;
	notice.children = [text('notice', '提示', '可从收藏直接加购', {})];
	const detail = findNode('saved--button', [saved]);
	detail.props = { children: '查看详情', 'data-detail': true };
	const [store, favorites] = app.site.pages;
	store.components[0].children = [shelf];
	favorites.components[0].children = [saved];
	const member = app.access.roles.find(role => role.grants.some(grant => grant.actions.includes('order')));
	member.grants = member.grants.filter(grant => grant.pageId !== store.meta.id);
	return validateApplication(app);
}

test('商品橱窗实例独立筛选收藏和覆盖按钮动作，会员仅收到已授权的商品与操作', async () => {
	const app = editSource(memberStore(), shelf => {
		shelf.props['data-columns'] = 3;
		shelf.children[0].style.fontSize = 22;
		shelf.children[1].props = { 'data-field': 'category', 'data-label': true };
		findNode('button', [shelf]).props = { children: '再加一件', 'data-shop-action': 'cart' };
	});
	const [store, favorites] = app.site.pages;
	assert.equal(store.components[0].children[0].props['data-favorites'], undefined);
	assert.equal(favorites.components[0].children[0].instanceOf, 'shelf');
	using database = new DatabaseSync(':memory:');
	const api = endpoint(database, materialize(app));
	const [members] = app.access.organizations;
	const buyer = issueMember(database, app.access, '会员甲', members.id, members.roleIds[0]);
	const visible = await api('/api/schema', 200, buyer);
	assert.deepEqual(visible.site.pages.map(page => page.meta.id), ['favorites']);
	const shelf = visible.site.pages[0].components[0].children[0];
	assert.equal(shelf.props['data-favorites'], true);
	assert.equal(shelf.props['data-columns'], 2);
	assert.equal(shelf.props['data-collection'], 'products');
	assert.equal(shelf.children[0].style.fontSize, 22);
	assert.deepEqual(shelf.children[1].props, { children: '常购清单' });
	assert.equal(findNode('notice', [shelf]).props.children, '可从收藏直接加购');
	assert.deepEqual(findNode('saved--button', [shelf]).props, { children: '查看详情', 'data-detail': true });
	assert.equal(findNode('saved--privateLink', [shelf]), undefined);
	const actions = [];
	visitPage(shelf, node => {
		for (const key of ['shared', 'instanceOf', 'slot', 'customSlot']) { assert.ok(!Object.hasOwn(node, key)); }
		if (node.props?.['data-shop-action']) { actions.push(node.props['data-shop-action']); }
	});
	assert.deepEqual(actions, ['cart', 'favorite']);
	const guest = await api('/api/schema', 200);
	const publicShelf = guest.site.pages[0].components[0].children[0];
	assert.equal(publicShelf.props['data-columns'], 3);
	assert.equal(publicShelf.children[1].props['data-field'], 'category');
	assert.equal(publicShelf.shared, undefined);
	assert.equal(findNode('notice', [publicShelf]), undefined);
	assert.equal(favorites.components[0].children[0].instanceOf, 'shelf');
});
