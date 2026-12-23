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
