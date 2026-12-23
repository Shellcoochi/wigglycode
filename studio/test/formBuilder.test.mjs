/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerApp, emptyApp } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { venueBooking } from '../out/starters.js';
import { drag } from './editorFixture.mjs';
import { workspace } from './workspaceFixture.mjs';

test('空白表单拖入字段和重排，核对表结构后一次创建，撤销、重做及导入保留绑定', async t => {
	const { button, find, edit, click, canvas, draft, window } = await workspace(t, emptyApp());
	await click('从表单开始');
	await edit(find('dialog [placeholder="例如 场地申请"]'), '活动登记');
	assert.equal(button('关联记录').disabled, true);
	await window.simulate(() => drag(button('多行文本'), find('.form-stack')).cancel());
	assert.equal(find('.form-control'), null);
	await click('多行文本');
	await edit(find('[aria-label="字段名 1"]'), '活动简介');
	await window.simulate(() => drag(button('日期时间'), find('.form-drop')).drop());
	await edit(find('[aria-label="字段名 2"]'), '开始时间');
	await window.simulate(() => drag(find('.form-grip'), find('.form-drop')).drop());
	assert.equal(find('[aria-label="字段名 1"]').value, '开始时间');
	await window.simulate(() => find('.form-control input[type="checkbox"]').click());
	await click('核对数据表');
	assert.match(find('.form-review').textContent, /新建「活动登记」.*新增 2 个字段/);
	assert.equal(draft(), undefined);
	await click('返回编辑');
	assert.equal(find('[aria-label="字段名 1"]').value, '开始时间');
	await click('核对数据表');
	await click('创建表单');
	const app = structuredClone(draft());
	assert.equal(app.tables.length, 1);
	assert.equal(app.tables[0].fields[0].type, 'datetime');
	assert.equal(app.tables[0].fields[0].required, true);
	assert.equal(app.tables[0].fields[1].multiline, true);
	assert.deepEqual(app.pages[0].fields, ['field2', 'field1']);
	assert.ok(canvas().querySelector('dialog[open] textarea[name="field1"]'));
	const design = materialize(app);
	assert.deepEqual(parseDesign(exportDesign(design, [])), design);
	await click('撤销');
	assert.equal(draft(), null);
	await click('重做');
	assert.deepEqual(structuredClone(draft()), app);
});

test('复用已有表从表单解绑控件保留原列，支持拖回，追加关联字段不改列表与筛选', async t => {
	const app = customerApp();
	const { button, find, edit, choose, click, draft, window, canvas } = await workspace(t, app);
	await click('添加页面');
	await click('从表单开始');
	await choose(find('.form-destination select'), 'customers');
	assert.equal(button('移除控件 客户编号').disabled, true);
	await click('移除控件 联系电话');
	await click('核对数据表');
	assert.match(find('.form-review').textContent, /复用「客户」.*保留原字段与数据.*联系电话/);
	await click('应用变更');
	assert.deepEqual(structuredClone(draft().tables), app.tables);
	assert.deepEqual(structuredClone(draft().pages[0].fields), ['code', 'name']);
	assert.equal(canvas().querySelector('dialog [name="phone"]'), null);
	await click('设计表单字段');
	await window.simulate(() => drag(button('联系电话'), find('.form-drop')).drop());
	await click('上移控件 联系电话');
	await click('关联记录');
	await edit(find('[aria-label="字段名 4"]'), '最近跟进');
	await choose(find('.form-storage select'), 'followups');
	await click('核对数据表');
	await click('应用变更');
	const next = structuredClone(draft());
	assert.equal(next.tables.length, app.tables.length);
	assert.equal(next.tables[0].fields.at(-1).reference, 'followups');
	assert.deepEqual(next.pages[0].fields, ['code', 'phone', 'name', 'field1']);
	assert.deepEqual(next.pages[0].columns, app.pages[0].columns);
	assert.deepEqual(next.pages[0].filters, app.pages[0].filters);
	assert.ok(canvas().querySelector('dialog [name="phone"]'));
});

test('字段标识冲突在确认前拦截，修正后取消不留下表或草稿', async t => {
	const { click, edit, find, draft } = await workspace(t, emptyApp());
	await click('从表单开始');
	await edit(find('.form-destination input'), '入场登记');
	await click('单行文本');
	await edit(find('[aria-label="字段名 1"]'), '姓名');
	await edit(find('.form-storage input'), 'id');
	await click('核对数据表');
	assert.match(find('dialog [role="alert"]').textContent, /重复/);
	await edit(find('.form-storage input'), 'name');
	await click('核对数据表');
	await click('取消');
	assert.equal(find('dialog[open]'), null);
	assert.equal(draft(), undefined);
});

test('节点专属与状态字段不进入普通表单，回填绑定不能单独解绑，新增字段不自动授权', async t => {
	const app = venueBooking();
	const { find, click, edit, button, draft } = await workspace(t, app);
	await click('新增与编辑表单');
	await click('设计表单字段');
	assert.equal(button('移除控件 部门').disabled, true);
	assert.doesNotMatch(find('.form-builder').textContent, /退回原因|分配场地|办理状态/);
	await click('单行文本');
	await edit(find('.form-control input[aria-label^="字段名"]'), '审批备注');
	await click('核对数据表');
	await click('应用变更');
	const next = structuredClone(draft());
	assert.equal(next.tables[0].fields.at(-1).label, '审批备注');
	for (const role of next.access.roles) {
		const grant = role.grants.find(item => item.pageId === 'table:bookings');
		assert.equal(grant.readFields.includes(next.tables[0].fields.at(-1).id), false);
	}
});

test('新表单预览保存后返回列表保留本次填写，退出预览才清除示例数据', async t => {
	const { find, edit, click, canvas, hit, draft } = await workspace(t, emptyApp());
	await click('从表单开始');
	await edit(find('dialog [placeholder="例如 场地申请"]'), '场地预约');
	await click('单行文本');
	await edit(find('[aria-label="字段名 1"]'), '用途');
	await click('核对数据表');
	await click('创建表单');
	const design = structuredClone(draft());
	await click('预览');
	await edit(canvas().querySelector('dialog [name="field1"]'), '春季路演');
	await hit('dialog button[type="submit"]');
	assert.equal(canvas().querySelector('dialog[open]'), null);
	assert.match(canvas().querySelector('tbody').textContent, /春季路演/);
	assert.deepEqual(structuredClone(draft()), design);
	await click('退出预览');
	assert.doesNotMatch(canvas().querySelector('tbody').textContent, /春季路演/);
});
