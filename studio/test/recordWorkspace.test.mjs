/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyApp } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { drag } from './editorFixture.mjs';
import { workspace } from './workspaceFixture.mjs';

test('从空白搭建场地申请，直接编辑列表画布后仍可新增、查询和重置', async t => {
	const { window, canvas, hit, find, edit, choose, click, draft } = await workspace(t, emptyApp());
	const view = query => canvas().querySelector(query);
	const drop = (source, target) => window.simulate(() => drag(source, view(target)).drop());
	const control = label => [...find('.site-inspector').querySelectorAll('label')]
		.find(item => item.firstChild.textContent === label).querySelector('input,select,textarea');
	const style = name => view('.record-table').style.getPropertyValue('--table-' + name);

	await click('从表单开始');
	await edit(find('.form-destination input'), '场地申请');
	await edit(find('[aria-label="表标识"]'), 'bookings');
	for (const [index, [id, label]] of [['subject', '活动名称'], ['venue', '申请场地']].entries()) {
		await click('单行文本');
		await edit(find('[aria-label="字段名 ' + (index + 1) + '"]'), label);
		await edit(find('[data-form-row="' + index + '"] .form-storage input'), id);
	}
	await click('核对数据表');
	await click('创建表单');
	await hit('dialog[open] [title="关闭"]');
	await hit('.page-heading h1');
	assert.equal(control('文字内容').value, '场地申请');
	await edit(control('文字内容'), '场地预约中心');
	await drop(find('[data-material="paragraph"]'), '.page-heading h1');
	await edit(control('文字内容'), '请提前两个工作日申请');
	assert.equal(view('.page-heading h1 + p').textContent, '请提前两个工作日申请');

	// Exchange the owners of two buttons. Both actions must survive a change of container.
	await drop(view('.page-heading [data-create]'), '.toolbar [data-record-part="query"]');
	await hit('.toolbar [data-create]');
	assert.equal(view('dialog[open]'), null);
	assert.equal(control('按钮文字').value, '新增场地申请');
	await edit(control('按钮文字'), '提交新申请');
	await drop(view('.toolbar [data-record-part="query"]'), '.page-heading p');
	assert.equal(view('.page-heading [data-create]'), null);
	assert.equal(view('.toolbar [data-create="bookings"]').textContent, '提交新申请');

	// A repeated click on the same column reopens its controls after manual selection changes.
	await hit('th[data-column="venue"]');
	const picker = () => find('[aria-label="选择数据列"]');
	assert.equal(picker().value, 'venue');
	await choose(picker(), 'subject');
	await window.simulate(() => picker().closest('details').querySelector('summary').click());
	assert.equal(picker().closest('details').open, false);
	await hit('td[data-column="venue"]');
	assert.equal(picker().closest('details').open, true);
	assert.equal(picker().value, 'venue');
	await edit(control('列宽'), '180');
	await choose(control('列对齐'), 'center');
	await choose(control('操作列'), 'left');
	await edit(find('[aria-label="表头背景"]'), '#304368');
	await window.simulate(() => find('.table-appearance input[type="checkbox"]').click());
	assert.equal(style('width-venue'), '180px');
	assert.equal(style('align-venue'), 'center');
	assert.equal(style('align-subject'), '');
	assert.ok(style('stripe'));
	assert.equal(view('thead th').textContent, '操作');
	await click('重置表格样式');
	assert.equal(style('width-venue'), '');
	assert.equal(view('thead th').textContent, '活动名称');
	await click('撤销');
	assert.equal(style('width-venue'), '180px');
	await click('平板');
	await edit(find('[aria-label="表头背景"]'), '#445566');
	await click('手机');
	assert.equal(style('header-bg'), '#445566');
	await click('桌面');
	assert.equal(style('header-bg'), '#304368');

	const design = materialize(structuredClone(draft()));
	assert.equal(design.app.site, undefined);
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
	await click('预览');
	assert.equal(view('.page-heading h1').textContent, '场地预约中心');
	assert.equal(style('header-bg'), '#304368');
	assert.equal(style('width-venue'), '180px');
	await hit('.toolbar [data-create="bookings"]');
	await edit(view('dialog[open] [name="subject"]'), '春季路演');
	await edit(view('dialog[open] [name="venue"]'), '一号厅');
	await hit('dialog button[type="submit"]');
	assert.match(view('tbody').textContent, /春季路演.*一号厅/);
	const count = canvas().querySelectorAll('tbody tr').length;
	assert.ok(count > 1);
	await edit(view('input[name="q"]'), '路演');
	await hit('.page-heading [data-record-part="query"]');
	assert.equal(canvas().querySelectorAll('tbody tr').length, 1);
	assert.equal(view('td[data-column="venue"]').textContent, '一号厅');
	await hit('.toolbar [data-record-part="reset"]');
	assert.equal(canvas().querySelectorAll('tbody tr').length, count);
	await click('退出预览');
	assert.doesNotMatch(view('tbody').textContent, /春季路演/);
	assert.deepEqual(structuredClone(draft()), design.app);
});
