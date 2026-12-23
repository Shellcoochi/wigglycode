/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyApplicationOperations, emptyApp, validateApplication, visitPage } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { inspectComponent, prepareComponent, releaseComponent } from '../out/componentLibrary.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { findNode } from '../out/pageModel.js';
import { planImport } from '../out/projectImport.js';
import { independent, instantiate, sharedComponents, sharedScope, syncShared } from '../out/sharedComponents.js';
import { collectionBlock, group, siteBlock, sitePage, text } from '../out/site.js';
import { writeStarter } from '../out/start.js';
import { storefront } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { endpoint } from './http.mjs';
import { workspace } from './workspaceFixture.mjs';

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

/** A library package is installed into the receiving document, not into a copy of the publisher's pages. */
function receivingApp() {
	return validateApplication({
		...emptyApp(), site: { accent: '#136e65', footer: '目标工程', pages: [sitePage('target', '园区', []), sitePage('events', '活动页', [])] }
	});
}

const placement = { parentId: 'root', index: 0 };

/** Exercise the same reference picker and final synchronized validation as the UI. */
async function install(app, archive) {
	const review = await inspectComponent(app, JSON.parse(JSON.stringify(archive)));
	const next = await prepareComponent(review, app.site.pages[0], placement, { '页面 · home': 'target' });
	return validateApplication(syncShared(app, next));
}

test('团队组件在另一个工程映射页面，版本随工程重开，跨版本升级保留本地文案和独立插槽', async () => {
	const app = campaign();
	const first = await releaseComponent(findNode('banner', app.site.pages[0].components));
	assert.deepEqual(await releaseComponent(first.component), first);
	assert.equal(first.component.shared.release.history.length, 1);
	assert.equal(findNode('banner', app.site.pages[0].components).shared.release, undefined);
	const target = await install(receivingApp(), first);
	assert.equal(findNode('button', target.site.pages[0].components).props['data-page'], 'target');
	const local = instantiate(findNode('banner', target.site.pages[0].components), 'local');
	local.children[0].props.children = '园区首发';
	local.children[1].customSlot = true;
	local.children[1].children = [text('notice', '告示', '仅限会员', {})];
	target.site.pages[1].components[0].children.push(local);
	using project = mkdtempDisposableSync(join(tmpdir(), 'shared-library-'));
	await writeStarter(project.path, target);
	const reopened = await snapshot(project.path);
	const secondDraft = structuredClone(first.component);
	secondDraft.children[0].style.fontSize = 42;
	const second = await releaseComponent(secondDraft);
	const thirdDraft = structuredClone(second.component);
	thirdDraft.children[0].props.children = '秋日上新';
	const third = await releaseComponent(thirdDraft);
	const review = await inspectComponent(reopened.app, third);
	assert.equal(review.previous, 1);
	assert.equal(review.version, 3);
	assert.equal(review.affected[0].page.meta.name, '活动页');
	assert.deepEqual(review.links.map(link => link.source), ['home']);
	assert.equal(review.mapping['页面 · home'], 'target');
	assert.ok(review.changes.includes('调整 · 标题'));
	const next = await install(reopened.app, third);
	await reopened.save(reopened.prepare(next));
	const result = (await snapshot(project.path)).app;
	const updated = findNode('local', result.site.pages[1].components);
	assert.equal(updated.children[0].props.children, '园区首发');
	assert.equal(updated.children[0].style.fontSize, 42);
	assert.deepEqual(updated.children[1].children, local.children[1].children);
	assert.equal(findNode('heading', result.site.pages[0].components).props.children, '秋日上新');
	assert.equal(findNode('banner', result.site.pages[0].components).shared.release.history.length, 3);
	assert.equal(result.site.footer, '目标工程');
	assert.deepEqual(target.site.pages[1].components[0].children, [local]);
});

test('组件包拒绝未解析的引用、事件、外部资源、内容篡改、同名和版本分叉，不覆盖主组件或实例上的本地改动', async () => {
	const master = findNode('banner', campaign().site.pages[0].components);
	const first = await releaseComponent(master);
	const target = receivingApp();
	const review = await inspectComponent(target, first);
	await assert.rejects(prepareComponent(review, target.site.pages[0], placement, {}), /请选择目标页面/);
	const invalid = structuredClone(first);
	invalid.component.children[0].props.onClick = 'alert(1)';
	await assert.rejects(inspectComponent(target, invalid), /事件处理器/);
	delete invalid.component.children[0].props.onClick;
	invalid.component.children[0].style.background = 'url(https:\/\/example.org/pixel)';
	await assert.rejects(inspectComponent(target, invalid), /样式资源/);
	delete invalid.component.children[0].style.background;
	invalid.component.children[0].props.children = '未记录修改';
	await assert.rejects(inspectComponent(target, invalid), /版本与内容不符/);
	const installed = await install(target, first);
	const renamed = await releaseComponent({ ...master, shared: { ...master.shared, id: 'other' } });
	await assert.rejects(inspectComponent(installed, renamed), /同名/);
	await assert.rejects(inspectComponent(installed, first), /已是这个版本/);
	const fork = await releaseComponent({ ...master, title: '另一个团队' });
	await assert.rejects(inspectComponent(installed, fork), /版本来源冲突/);
	const removes = await releaseComponent({ ...first.component, children: first.component.children.slice(1) });
	const dirty = structuredClone(installed);
	findNode('heading', dirty.site.pages[0].components).props.children = '改了主组件';
	await assert.rejects(inspectComponent(dirty, removes), /本地主组件已修改/);
	const instance = instantiate(first.component, 'copy1');
	instance.children[0].props.children = '只改实例';
	instance.children[2].props['data-page'] = 'target';
	installed.site.pages[1].components[0].children.push(instance);
	await assert.rejects(inspectComponent(installed, removes), /有本地修改/);
	instance.children[0].props.children = '夏日上新';
	instance.children[1].customSlot = true;
	const removeSlot = await releaseComponent({ ...first.component, children: first.component.children.filter(item => !item.slot) });
	await assert.rejects(install(installed, removeSlot), /插槽.*独立内容/);
	assert.equal(instance.children[1].slot, '正文');
});

test('工作台导入团队组件，搜索复用后预审更新，取消不改设计，一次撤销同时还原主组件和实例', async t => {
	const source = findNode('banner', campaign().site.pages[0].components);
	const first = await releaseComponent(source);
	const { window, click, find, draft, choose, edit } = await workspace(t, receivingApp());
	// jsdom provides neither SubtleCrypto nor file downloads. Keep real digest bytes and intercept only the download.
	window.TextEncoder = TextEncoder;
	Object.defineProperty(window.crypto, 'subtle', { value: {
		digest: async (algorithm, bytes) => createHash(algorithm).update(bytes).digest()
	} });
	let download;
	window.Blob = Blob;
	window.URL.createObjectURL = blob => { download = blob; return 'blob:component'; };
	window.URL.revokeObjectURL = () => {};
	window.HTMLAnchorElement.prototype.click = () => {};
	const load = async data => {
		const input = find('dialog input[type="file"]');
		await window.simulate(() => {
			Object.defineProperty(input, 'files', { value: [{ text: async () => JSON.stringify(data) }] });
			input.dispatchEvent(new window.Event('change', { bubbles: true }));
		});
		assert.equal(find('dialog button[type="submit"]').disabled, true);
		await choose(find('dialog select'), 'target');
		assert.equal(find('dialog button[type="submit"]').disabled, false);
	};
	await click('导入组件包');
	await load(first);
	await click('插入主组件');
	await click('导出组件包');
	await click('下载组件包');
	const file = JSON.parse(await download.text());
	assert.equal(file.format, 'wiggly-component/1');
	assert.deepEqual(file, first);
	await click('活动页');
	await edit(find('.palette-search input'), '活动横幅');
	await click('活动横幅');
	await click('编辑主组件');
	const master = () => draft().site.pages[0].components[0].children[0];
	const copy = () => draft().site.pages[1].components[0].children[0];
	assert.equal(master().shared.id, copy().instanceOf);
	const revision = structuredClone(file.component);
	revision.children[0].props.children = '夏日新刊';
	const latest = await releaseComponent(revision);
	await click('更新组件');
	const read = () => window.simulate(() => {
		const input = find('dialog input[type="file"]');
		Object.defineProperty(input, 'files', { value: [{ text: async () => JSON.stringify(latest) }] });
		input.dispatchEvent(new window.Event('change', { bubbles: true }));
	});
	await read();
	assert.match(find('.component-review').textContent, /同步到 1 个实例.*活动页/);
	await click('取消');
	assert.equal(master().children[0].props.children, '夏日上新');
	await click('更新组件');
	await read();
	await click('更新主组件');
	assert.equal(copy().children[0].props.children, '夏日新刊');
	await click('撤销');
	assert.equal(master().children[0].props.children, '夏日上新');
	assert.equal(copy().children[0].props.children, '夏日上新');
});
