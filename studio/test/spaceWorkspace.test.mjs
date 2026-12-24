/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { buildSpaces } from './spaceWorkspace.mjs';

test('空白页自行组合顶栏、侧栏、业务表格和新增入口，重排、撤销和切换设备保留动作', async t => {
	const { window, click, edit, choose, draft, find, canvas, hit, header, rail, grid, action } = await buildSpaces(t);
	const element = key => canvas().querySelector('[data-renderer-id="' + key + '"]');
	const key = (key, ctrlKey = false) => window.simulate(() => canvas().body.dispatchEvent(
		new window.KeyboardEvent('keydown', { bubbles: true, key, ctrlKey })));
	const design = materialize(structuredClone(draft()));
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
	assert.equal(element(grid).style.getPropertyValue('--table-header-bg'), '#dcebe9');
	assert.equal(element(rail).style.width, '238px');
	assert.equal(element(action).parentElement, element(rail));
	assert.equal(canvas().querySelectorAll('th[data-column]').length, 3);
	await click('手机');
	assert.equal(element(rail).style.width, '100%');
	await click('桌面');
	await hit('[data-create]');
	const picker = find('[aria-label="移到容器"]');
	await window.simulate(() => picker.focus());
	await choose(picker, header);
	assert.equal(element(action).parentElement, element(header));
	await key('d', true);
	assert.equal(element(header).querySelectorAll('[data-create]').length, 2);
	await key('Delete');
	assert.equal(element(header).querySelectorAll('[data-create]').length, 1);
	await click('撤销');
	await click('撤销');
	await click('撤销');
	assert.equal(element(action).parentElement, element(rail));
	await window.simulate(() => element(action).dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })));
	const input = canvas().querySelector('[aria-label="编辑画布文字"]');
	await edit(input, '未确认的改动');
	await window.simulate(() => input.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
	assert.equal(element(action).textContent, '＋  申请场地');
	await click('预览');
	await hit('[data-create]');
	for (const [index, value] of ['讲座', '报告厅', '林女士'].entries()) {
		await edit(canvas().querySelectorAll('dialog input[name]')[index], value);
	}
	await hit('dialog button[type=submit]');
	assert.match(element(grid).querySelector('tbody').textContent, /讲座.*报告厅.*林女士/);
	await hit('[data-page]');
	assert.match(canvas().querySelector('.record-content tbody').textContent, /讲座/);
});

test('快速搭建追加同级区块，批量改文案，复制轮播后按钮控制各自的图片', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, draft, canvas } = await workspace(t, emptyApp());
	const press = target => window.simulate(() => find(target).click());
	await click('添加页面');
	await edit(find('dialog input'), '首页');
	await press('dialog button[type=submit]');
	for (const name of ['banner', 'services', 'pricing', 'slider']) {
		await press('[data-material="' + name + '"]');
	}
	assert.equal(canvas().querySelector('[data-renderer-id=root]').children.length, 4);
	assert.equal(find('.site-inspector').textContent.split('批量改图文').length, 2);
	await click('批量改图文');
	await edit(find('dialog textarea'), '夏日作品');
	await click('应用修改');
	await press('.site-inspector button[title="复制"]');
	const sections = draft().site.pages[0].components[0].children;
	assert.equal(sections.length, 5);
	for (const section of sections.slice(-2)) {
		const [bar, photos] = section.children;
		assert.equal(bar.children[0].props.children, '夏日作品');
		assert.equal(bar.children[1].props['data-section-action'], 'previous:' + photos.id);
		assert.equal(bar.children[2].props['data-section-action'], 'next:' + photos.id);
	}
	await click('手机');
	const photos = sections[4].children[1];
	assert.equal(canvas().querySelector('[data-renderer-id="' + photos.id + '"]').style.flexDirection, 'row');
	const design = materialize(structuredClone(draft()));
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
});

test('空画布按表格列复制一组图文，可整批撤销、重做和修改整页文案', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, hit, draft } = await workspace(t, emptyApp());
	const press = selector => window.simulate(() => find(selector).click());
	await click('添加页面');
	await edit(find('dialog input'), '演出');
	await press('dialog button[type=submit]');
	await press('[data-material="group"]');
	const rows = () => draft().site.pages[0].components[0].children;
	const selectRow = () => hit('[data-renderer-id="' + rows()[0].id + '"]');
	await press('[data-material="heading"]');
	await edit(find('.site-inspector textarea'), '剧名');
	await selectRow();
	await press('[data-material="paragraph"]');
	await edit(find('.site-inspector textarea'), '主厅');
	await selectRow();
	await click('批量复制');
	const input = find('dialog textarea');
	await edit(input, 'A\tB\tC');
	assert.ok(find('dialog button[type=submit]').disabled);
	await edit(input, '夜行\t小厅\n来信\n');
	await press('dialog button[type=submit]');
	assert.deepEqual(structuredClone(rows()).map(row => row.children.map(item => item.props.children)), [['剧名', '主厅'], ['夜行', '小厅'], ['来信', '主厅']]);
	await click('撤销');
	assert.equal(rows().length, 1);
	await click('重做');
	assert.equal(rows().length, 3);
	await hit('[data-renderer-id=root]');
	await click('整页改图文');
	await edit(find('dialog textarea'), '潮汐');
	await click('应用修改');
	assert.equal(rows()[0].children[0].props.children, '潮汐');
	assert.equal(rows()[1].children[0].props.children, '夜行');
	const design = materialize(structuredClone(draft()));
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
});

test('同类样式可按文案筛选，三种宽度一起套用，保留目标文字并可撤销', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, choose, find, draft } = await workspace(t, emptyApp());
	const press = selector => window.simulate(() => find(selector).click());
	await click('添加页面');
	await edit(find('dialog input'), '日程');
	await press('dialog button[type=submit]');
	await press('[data-material="heading"]');
	await edit(find('.site-inspector textarea'), '开幕');
	// jsdom has no CSS parser. This case only accepts the three pixel lengths used below.
	window.CSS.supports = (key, value) => key === 'font-size' && ['48px', '36px', '24px'].includes(value);
	await click('精细样式');
	await edit(find('dialog input[name="desktop-fontSize"]'), '48');
	await edit(find('dialog input[name="tablet-fontSize"]'), '36');
	await edit(find('dialog input[name="mobile-fontSize"]'), '24');
	await click('应用样式');
	await press('[data-material="paragraph"]');
	const layers = () => draft().site.pages[0].components[0].children;
	const before = layers()[1];
	const search = find('[aria-label="筛选样式来源"]');
	await edit(search, '闭幕');
	assert.ok(find('[aria-label="套用同类样式"]').disabled);
	await edit(search, '开幕');
	await choose(find('[aria-label="套用同类样式"]'), layers()[0].id);
	const [, target] = layers();
	assert.deepEqual(target.props, before.props);
	assert.equal(target.style.fontSize, 48);
	assert.equal(target.breakpoints.tablet.fontSize, 36);
	assert.equal(target.breakpoints.mobile.fontSize, 24);
	await click('撤销');
	assert.deepEqual(layers()[1], before);
});

test('空画布图标列可随指标批量填充，图表校验失败不写草稿，设计包保留数据组', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, choose, find, hit, draft, canvas } = await workspace(t, emptyApp());
	const press = selector => window.simulate(() => find(selector).click());
	await click('添加页面');
	await edit(find('dialog input'), '经营');
	await press('dialog button[type=submit]');
	const layers = () => draft().site.pages[0].components[0].children;
	await press('[data-material="group"]');
	const name = find('.layer-name');
	await window.simulate(() => name.focus());
	await edit(name, '库存');
	await window.simulate(() => name.blur());
	await press('[data-material="glyph"]');
	await edit(find('[aria-label="搜索图标"]'), '大楼');
	await press('[data-icon-name="building"]');
	await press('[data-material="paragraph"]');
	await edit(find('.site-inspector textarea'), '库存');
	await hit('[data-renderer-id="' + layers()[0].id + '"]');
	await click('批量复制');
	await edit(find('dialog textarea'), '库存\t未知');
	assert.ok(find('dialog button[type=submit]').disabled);
	await edit(find('dialog textarea'), '订单\t购物车\n配送\ttruck');
	await press('dialog button[type=submit]');
	assert.deepEqual(structuredClone(layers()).map(item => item.title), ['库存', '订单', '配送']);
	assert.deepEqual(structuredClone(layers()).map(item => item.children[0].props.name), ['building', 'shopping-cart', 'truck']);
	await click('撤销');
	assert.equal(layers().length, 1);
	await click('重做');
	await hit('[data-renderer-id=root]');
	await press('[data-material="sheet"]');
	await click('编辑展示数据');
	await choose(find('[aria-label="展示形式"]'), 'ring');
	const source = find('dialog textarea');
	await edit(source, '分类\t金额\n一月\t-3');
	await press('dialog button[type=submit]');
	assert.match(find('dialog .issue').textContent, /非负数字/);
	assert.equal(layers()[3].props.kind, 'columns');
	await edit(source, '本期\t金额\n甲\t10\n乙\t20\n\n上期\t金额\n甲\t15');
	await press('dialog button[type=submit]');
	assert.equal(canvas().querySelectorAll('.plot-ring circle').length, 2);
	assert.equal(canvas().querySelectorAll('.display-ring option').length, 2);
	const design = materialize(structuredClone(draft()));
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
});

test('成组建页按菜单分组生成可联动的列表与快捷录入，修改字段和撤销同步两页', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, hit, draft, canvas } = await workspace(t, emptyApp());
	await click('添加页面');
	await click('成组建页');
	const paste = find('[aria-label="粘贴页面清单"]');
	await edit(paste, '租户\t租赁\t列表\t姓名，房间\t添加租户\n日程\t服务\t日历\t日期，事件');
	await click('创建 3 页');
	const pages = () => draft().site.pages;
	assert.equal(pages()[0].meta.menuGroup, '租赁');
	assert.equal(pages()[1].meta.menuSlot, 'quick');
	assert.equal(pages()[1].components[0].children[0].props.destination, pages()[0].meta.id);
	assert.equal(pages()[0].components[0].children[0].props['data-page'], pages()[1].meta.id);
	await hit('[data-renderer-id="sheet"]');
	await click('编辑展示数据');
	await edit(find('[aria-label="表格数据"]'), '姓名\t房间\t电话\n甲\t101\t123');
	await window.simulate(() => find('dialog button[type=submit]').click());
	assert.match(canvas().body.textContent, /101/);
	await click('预览');
	await hit('button[data-page]');
	await edit(canvas().querySelector('.sheet-edit input'), '临时记录');
	await hit('.sheet-edit button[type=submit]');
	assert.match(canvas().body.textContent, /临时记录/);
	await click('退出预览');
	assert.doesNotMatch(canvas().body.textContent, /临时记录/);
	assert.match(canvas().body.textContent, /101/);
	const paired = () => pages()[1].components[0].children[0].props.text;
	assert.equal(paired(), '姓名\t房间\t电话\n甲\t101\t123');
	await click('撤销');
	assert.equal(paired(), '姓名\t房间');
	await click('撤销');
	assert.equal(draft(), null);
	await click('重做');
	assert.equal(pages().length, 3);
});

test('逐页编辑跨分组保留草稿、校验指标、同步录入页并整体撤销', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, draft, canvas, choose } = await workspace(t, emptyApp());
	await click('添加页面');
	await click('成组建页');
	await edit(find('[aria-label="粘贴页面清单"]'), '租户\t租赁\t列表\t姓名，房间\t添加租户\n日程\t服务\t日历\t日期，事件');
	await click('创建 3 页');
	const press = selector => window.simulate(() => find(selector).click());
	await press('[aria-label="逐页编辑"]');
	const submit = () => press('dialog button[type=submit]');
	await edit(find('[aria-label="指标 · 租户"]'), '总数');
	await submit();
	assert.match(find('dialog [role=alert]').textContent, /指标第 1 行/);
	await edit(find('[aria-label="指标 · 租户"]'), '总数\t2\t本期');
	await edit(find('[aria-label="表格 · 租户"]'), '姓名\t房间\n甲\t101\n乙\t102');
	await press('[aria-label="租户 · 房间"]');
	await edit(find('[aria-label="筛选展示组件"]'), '服务');
	await edit(find('[aria-label="表格 · 日程"]'), '日期\t事件\n2026-10-01\t回访');
	await submit();
	const paired = () => draft().site.pages[1].components[0].children[0].props.text;
	assert.match(paired(), /102/);
	assert.equal(canvas().querySelector('.sheet-tiles strong').textContent, '2');
	await click('预览');
	await choose(canvas().querySelector('.sheet-line select'), '102');
	assert.equal(canvas().querySelectorAll('tbody tr').length, 1);
	assert.match(canvas().querySelector('tbody').textContent, /乙/);
	await click('退出预览');
	await click('撤销');
	assert.equal(paired(), '姓名\t房间');
});

test('看板移动最后一张卡片后可移回空列，退出预览恢复设计数据', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, canvas, choose } = await workspace(t, emptyApp());
	await click('添加页面');
	await click('成组建页');
	await edit(find('[aria-label="粘贴页面清单"]'), '跟进\t销售\t看板\t阶段，客户\n归档\t销售\t列表\t客户，时间');
	await click('创建 2 页');
	await window.simulate(() => find('[aria-label="逐页编辑"]').click());
	await edit(find('[aria-label="表格 · 跟进"]'), '阶段\t客户\n沟通\t甲\n成交\t乙');
	await window.simulate(() => find('dialog button[type=submit]').click());
	await click('预览');
	const stage = () => canvas().querySelector('[aria-label="阶段 · 乙"]');
	await choose(stage(), '沟通');
	assert.match(canvas().body.textContent, /成交 · 0/);
	await choose(stage(), '成交');
	assert.match(canvas().body.textContent, /成交 · 1/);
	await choose(stage(), '沟通');
	await click('退出预览');
	assert.equal(stage().value, '成交');
});

test('开关矩阵按原始行写入，报表只读仍支持筛选和导出', async t => {
	const { workspace } = await import('./workspaceFixture.mjs');
	const { emptyApp } = await import('../out/application.js');
	const { window, click, edit, find, canvas, hit } = await workspace(t, emptyApp());
	await click('添加页面');
	await click('成组建页');
	await edit(find('[aria-label="粘贴页面清单"]'), '订阅\t设置\t开关矩阵\t事件，邮件，短信\n汇总\t报表\t列表\t团队，人数');
	await click('创建 2 页');
	const press = selector => window.simulate(() => find(selector).click());
	await press('[aria-label="逐页编辑"]');
	const matrix = find('[aria-label="表格 · 订阅"]');
	await edit(matrix, '事件\t邮件\t短信\n入账\t1\t2');
	assert.match(find('dialog [role=alert]').textContent, /开关矩阵/);
	await edit(matrix, '事件\t邮件\t短信\n入账\t1\t0\n退款\t0\t1');
	await edit(find('[aria-label="表格 · 汇总"]'), '团队\t人数\n客服\t8');
	await press('[aria-label="只读 · 汇总"]');
	await press('dialog button[type=submit]');
	await click('预览');
	await edit(canvas().querySelector('.sheet-line input'), '退款');
	await hit('[aria-label="退款 · 短信"]');
	await edit(canvas().querySelector('.sheet-line input'), '');
	assert.equal(canvas().querySelector('[aria-label="退款 · 短信"]').checked, false);
	assert.equal(canvas().querySelector('[aria-label="入账 · 邮件"]').checked, true);
	await click('退出预览');
	await press('.page-links button[aria-label="报表 / 汇总"]');
	await click('预览');
	assert.equal(canvas().querySelector('.sheet-export').textContent, 'Export');
	assert.equal(canvas().querySelector('.sheet-actions'), null);
	assert.equal(canvas().querySelectorAll('.sheet-line button').length, 1);
});
