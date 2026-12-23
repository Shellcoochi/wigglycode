/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, emptyApp, validateApplication, visitPage } from '../out/application.js';
import { modelContext, proposeApplication } from '../out/applicationAI.js';
import { snapshot } from '../out/applicationProject.js';
import { materialize } from '../out/forms.js';
import { businessFile, withBuiltSource } from '../out/generation.js';
import { findNode } from '../out/pageModel.js';
import { instantiate } from '../out/sharedComponents.js';
import { collectionBlock, group, sitePage, text } from '../out/site.js';
import { SourceEditor } from '../out/sourceEditor.js';
import { writeStarter } from '../out/start.js';
import { contentStudio, dataHub, salesBoard, storefront, venueBooking } from '../out/starters.js';
import { Studio } from '../out/studio.js';
import { Workspace } from '../out/workspace.js';
import { setupEditor } from './editorFixture.mjs';
import { bundle, stylesheet, workspace } from './workspaceFixture.mjs';

const assets = join(import.meta.dirname, '..');
const scope = { kind: 'selection', pageId: 'store', nodeId: 'headline' };
const textEdit = { type: 'setPageText', pageId: 'store', nodeId: 'headline', text: '山野新展' };
const find = (app, id) => findNode(id, app.site.pages[0].components);
const table = tableId => ({ kind: 'table', tableId });

test('选区仅发送当前子树，不能借重试、跨区移动、共享组件同步修改选区外的内容', async () => {
	const base = storefront();
	const context = modelContext(base, scope);
	assert.deepEqual(context.sites[0].nodes.map(item => item.nodeId), ['headline']);
	assert.deepEqual(context.tables, []);
	assert.doesNotMatch(JSON.stringify(context), /image\/svg|我的收藏|门店|一盏灯|member|roleId|grants/);
	const proposed = applyApplicationOperations(base, [textEdit, {
		type: 'setLayout', pageId: 'store', nodeId: 'headline', device: 'mobile', style: { fontSize: 20, textAlign: 'center' }
	}], scope).app;
	assert.equal(find(proposed, 'headline').breakpoints.mobile.fontSize, 20);
	assert.deepEqual(find(proposed, 'headline').style, find(base, 'headline').style);
	assert.deepEqual(proposed.site.pages[1], base.site.pages[1]);
	for (const op of [
		{ type: 'name', name: '新名字' }, { ...textEdit, nodeId: 'intro' }, { type: 'removeBlock', pageId: 'store', nodeId: 'headline' },
		{ type: 'moveBlock', pageId: 'store', nodeId: 'intro', parentId: 'headline' },
		{ type: 'insertBlock', id: 'x', pageId: 'store', parentId: 'root', block: { kind: 'group' } }
	]) { assert.throws(() => applyApplicationOperations(base, [textEdit, op], scope), /超出/); }
	assert.throws(() => modelContext(base, { ...scope, nodeId: 'missing' }), /已变更/);
	assert.throws(() => applyApplicationOperations(base, [
		{ type: 'setLayout', pageId: 'store', nodeId: 'headline', device: 'desktop', style: { color: 'url(https://example.invalid)' } }
	], scope));
	assert.notEqual(find(base, 'headline').props.children, textEdit.text);
	const master = group('banner', '横幅', [text('title', '标题', '文案', {})]);
	master.shared = { id: 'common', name: '横幅' };
	const shared = validateApplication({ ...emptyApp(), site: { accent: '#223344', footer: '', pages: [
		sitePage('a', '首页', [master]), sitePage('b', '列表', [instantiate(master, 'linked')])
	] } });
	const change = { ...textEdit, pageId: 'a', nodeId: 'title' };
	assert.throws(() => applyApplicationOperations(shared, [change], { kind: 'page', pageId: 'a' }), /同步到范围外/);
	assert.equal(applyApplicationOperations(shared, [change]).app.site.pages[1].components[0].children[0].children[0].props.children, textEdit.text);
	let calls = 0;
	const result = await proposeApplication(base, async failure => {
		calls++;
		return failure ? [textEdit] : [{ ...textEdit, nodeId: 'intro' }];
	}, async () => ['通过'], () => {}, () => {}, scope);
	assert.equal(calls, 2);
	assert.equal(find(result.app, 'intro').props.children, find(base, 'intro').props.children);
});

test('插入与调整图表、商品按钮使用手工编辑约束，同名字段也不能移入其他卡片', () => {
	const dashboard = salesBoard();
	const page = { kind: 'page', pageId: 'overview' };
	const chart = applyApplicationOperations(dashboard, [
		{ type: 'insertBlock', pageId: 'overview', parentId: 'root', id: 'moreTotals', block: { kind: 'group' } },
		{ type: 'insertBlock', pageId: 'overview', parentId: 'moreTotals', id: 'amount', block: { kind: 'chart', tableId: 'orders' } },
		{ type: 'setChart', pageId: 'overview', nodeId: 'amount', group: 'owner', drill: 'stage', chart: 'table', operation: 'avg', measure: 'amount' }
	], page).app;
	assert.equal(find(chart, 'amount').props['data-operation'], 'avg');
	assert.deepEqual(chart.access, dashboard.access);
	const shop = storefront();
	let cart;
	visitPage(shop.site.pages[0].components[0], item => {
		if (item.props?.['data-shop-action'] === 'cart') { cart = item; }
	});
	const action = { type: 'setButton', pageId: 'store', nodeId: cart.id, label: '加入收藏', action: { kind: 'favorite' } };
	const next = applyApplicationOperations(shop, [action], { ...scope, nodeId: cart.id }).app;
	assert.equal(find(next, cart.id).props['data-shop-action'], 'favorite');
	const another = collectionBlock('cards', shop.tables[0], undefined, ['name']);
	shop.site.pages[0].components[0].children.push(another);
	assert.throws(() => applyApplicationOperations(shop, [
		{ type: 'moveBlock', pageId: 'store', nodeId: cart.id, parentId: another.id }
	]), /原列表/);
});

test('表范围保留流程授权、审核人及未指定的文件来源，拒绝把规则移到其他表', () => {
	const booking = venueBooking();
	const step = { type: 'patchTransition', tableId: 'bookings', transitionId: 'return', patch: { name: '退回补充' } };
	const updated = applyApplicationOperations(booking, [step], table('bookings')).app;
	const previous = booking.tables.find(item => item.id === 'bookings');
	const current = updated.tables.find(item => item.id === 'bookings');
	assert.deepEqual(current.workflow.transitions.find(item => item.id === 'return'),
		{ ...previous.workflow.transitions.find(item => item.id === 'return'), name: '退回补充' });
	for (const patch of [{ required: ['room'] }, { roleId: 'staff' }, { handler: 'role' }]) {
		assert.throws(() => applyApplicationOperations(booking, [{ ...step, patch }], table('bookings')));
	}
	const cms = contentStudio();
	const success = { action: 'again', message: '下一篇' };
	const article = applyApplicationOperations(cms, [{ type: 'setFormSuccess', tableId: 'articles', success }], table('articles')).app.tables[0];
	assert.deepEqual(article.publication, cms.tables[0].publication);
	assert.deepEqual(article.form.success, success);
	const hub = dataHub();
	const source = { ...hub.tables[0].sources[0], name: '北区门店' };
	const target = applyApplicationOperations(hub, [{ type: 'setFileSource', tableId: 'customers', source }], table('customers')).app;
	assert.deepEqual(target.tables[0].sources, [source, hub.tables[0].sources[1]]);
	const crm = customerApp();
	assert.throws(() => applyApplicationOperations(crm, [
		{ type: 'setRule', rule: { ...crm.rules[0], tableId: 'customers' } }
	], table('customers')), /超出/);
	const lookup = previous.form.lookups[0];
	previous.form.lookups = [];
	const withLookup = applyApplicationOperations(booking, [
		{ type: 'addLookup', tableId: 'bookings', lookup }
	], table('bookings')).app;
	assert.deepEqual(withLookup.tables.find(item => item.id === 'bookings').form.lookups, [lookup]);
});

/** Use the actual workbench, host, temporary builds and workspace. Only the model transport is simulated. */
test('同一工程手工改路径、选中标题生成方案、审查撤销、保存重开并独立生成，业务函数保持原样', async t => {
	const temp = mkdtempDisposableSync(join(tmpdir(), 'scope-review-'));
	t.after(() => temp.remove());
	const root = temp.path;
	const app = storefront();
	await writeStarter(root, app);
	const code = new SourceEditor(root, assets);
	const template = await code.handle({ action: 'open', file: 'business' });
	const business = template.text + '\nrules.push({ tableId: "products", fieldId: "name", check: required("需要商品名称") });\n';
	await code.handle({ action: 'save', file: 'business', revision: template.revision, text: business });
	const project = new Workspace(root, await snapshot(root), root);
	let receive, pending, prompt;
	const studio = new Studio(project, {
		assets, userData: root, runtime: {}, post: event => receive(event),
		models: { createSession: () => async request => { prompt = JSON.parse(request.user); return [textEdit]; } },
		trustProject: assert.fail, confirm: assert.fail, log: assert.fail, openUrl: assert.fail
	});
	const { window, find: element, click, edit, button } = setupEditor(t, {
		listen(listener) { receive = listener; return () => {}; },
		postMessage(message) {
			if (message.command === 'ready') {
				receive({ command: 'document', payload: { app, version: 1 } });
				receive({ command: 'layouts', payload: { forms: materialize(app).forms, version: 1 } });
			} else { pending = studio.receive(structuredClone(message)); }
		}
	}, bundle, stylesheet);
	await window.renderStudio();
	await click('设置页面路径');
	await edit(element('dialog input[placeholder]'), 'campaign');
	await click('确定');
	await window.simulate(() => element('iframe').contentDocument.querySelector('[data-renderer-id="headline"]').click());
	await click('AI 开发');
	assert.equal(element('select[aria-label="编辑范围"]').value, 'selection');
	await edit(element('dialog textarea'), '仅更新当前标题');
	await click('生成方案');
	await window.simulate(() => pending);
	assert.deepEqual(prompt.scope, scope);
	assert.doesNotMatch(JSON.stringify(prompt), /需要商品名称|会员中心|image\/svg/);
	assert.match(element('.ai-preview').textContent, /山野新展/);
	assert.equal(button('应用并运行'), undefined);
	await click('应用更改');
	assert.equal(find(project.readDraft().app, 'headline').props.children, textEdit.text);
	assert.equal(project.project.app.site.pages[0].meta.path, undefined);
	await click('撤销');
	assert.equal(project.readDraft().app.site.pages[0].meta.path, 'campaign');
	assert.equal(find(project.readDraft().app, 'headline').props.children, find(app, 'headline').props.children);
	await click('重做');
	await click('查看未保存的变更');
	assert.match(element('.ai-preview').textContent, /campaign/);
	await click('返回设计');
	await click('保存设计');
	await window.simulate(() => pending);
	const saved = await snapshot(root);
	assert.equal(find(saved.app, 'headline').props.children, textEdit.text);
	assert.equal(saved.app.site.pages[0].meta.path, 'campaign');
	await withBuiltSource(assets, process.execPath, root, saved.projectId, saved.prepare(saved.app), async source => {
		assert.equal(source.files[businessFile], business);
		assert.equal(readFileSync(join(root, businessFile), 'utf8'), business);
	});
});

test('切换业务表和流程后使用当前选择，生成前允许显式改选整个应用', async t => {
	const { click, choose, find } = await workspace(t, venueBooking());
	await click('流程');
	await choose(find('[aria-label="选择业务表单"]'), 'employees');
	await click('AI 开发');
	const range = find('select[aria-label="编辑范围"]');
	assert.equal(range.value, 'table:employees');
	await choose(range, 'application');
	assert.match(find('dialog').textContent, /可新建表和页面/);
	await click('取消');
	await click('页面设计');
	await click('AI 开发');
	assert.equal(find('select[aria-label="编辑范围"]').value, 'table:bookings');
});

test('预览后同一工程版本的草稿变化也会阻止应用旧方案，拒绝后不能重放', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'scope-conflict-'));
	const app = storefront();
	await writeStarter(temp.path, app);
	const project = new Workspace(temp.path, await snapshot(temp.path), temp.path);
	const messages = [];
	const studio = new Studio(project, {
		assets, userData: temp.path, runtime: {}, post: event => messages.push(event),
		models: { createSession: () => async () => [textEdit] },
		trustProject: assert.fail, confirm: assert.fail, log: assert.fail
	});
	await studio.receive({ command: 'ai', payload: { version: 1, scope, app, instruction: '重写标题' } });
	const { version, proposalId } = messages.find(event => event.command === 'proposal').payload;
	const respond = value => studio.receive({ command: 'applyProposal', payload: { version, proposalId, app: value } });
	await assert.rejects(respond({ ...app, name: '手工变更' }), /草稿已修改/);
	await assert.rejects(respond(app), /已过期/);
	assert.equal(project.version, 1);
	assert.equal(messages.some(event => event.command === 'reviewedDraft'), false);
});
