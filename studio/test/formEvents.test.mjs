/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyApplicationOperations, emptyApp, referencesFor, renameField, validateApplication } from '../out/application.js';
import { materialize, parseDesign, exportDesign } from '../out/forms.js';
import { venueBooking } from '../out/starters.js';
import { visibleForms, visibleSchema } from '../runtime/access.mjs';
import { workspace } from './workspaceFixture.mjs';

test('在属性区建立匹配、回填和数值校验，配置成功后分支，撤销一次只撤销该分支', async t => {
	const app = venueBooking();
	delete app.tables[0].form;
	app.access.roles[0].grants[0].writeFields.push('department');
	const { find, click, choose, edit, draft } = await workspace(t, app);
	async function select(label, option) {
		const picker = find('dialog select[aria-label="' + label + '"]');
		await choose(picker, [...picker.options].find(item => item.textContent === option).value);
	}
	await click('新增与编辑表单');
	await click('添加规则');
	await select('输入值匹配', '工号 → 员工名册 · 工号');
	await click('添加回填');
	await select('回填映射', '部门 ← 员工名册 · 部门');
	await click('添加校验');
	await select('校验字段', '参加人数 与 员工名册 · 预约人数上限');
	await select('比较方式', '不大于');
	await edit(find('[aria-label="校验失败提示"]'), '超出预约上限');
	await click('应用规则');
	const form = () => structuredClone(draft().tables[0].form);
	const [rule] = form().lookups;
	assert.deepEqual(rule.assign, [{ source: 'department', target: 'department' }]);
	assert.deepEqual(rule.checks, [{ field: 'people', operator: 'lte', source: 'limit', message: '超出预约上限' }]);
	await click('关闭表单');
	await select('保存成功后', '打开记录详情');
	await edit(find('dialog input[placeholder]'), '已创建，确认后提交');
	await click('确定');
	assert.deepEqual(form().success, { action: 'detail', message: '已创建，确认后提交' });
	await click('撤销');
	assert.equal(form().success, undefined);
	assert.deepEqual(form().lookups[0], rule);
	await click('重做');
	assert.equal(form().success.action, 'detail');
	await click('删除规则');
	assert.deepEqual(form().lookups, []);
});

test('跨表字段和节点字段改名同步更新引用，设计包往返保留全部行为', () => {
	let app = venueBooking();
	for (const [table, before, after] of [
		['employees', 'limit', 'capacity'], ['employees', 'staffNo', 'badge'],
		['bookings', 'staffNo', 'employee'], ['bookings', 'people', 'visitors'],
		['bookings', 'department', 'dept'], ['bookings', 'startsAt', 'scheduled'], ['bookings', 'room', 'venue']
	]) {
		assert.ok(referencesFor(app, table, before).some(name => /表单事件|流程操作/.test(name)));
		app = validateApplication(renameField(app, table, before, after));
	}
	const design = materialize(app);
	const imported = parseDesign(JSON.parse(JSON.stringify(exportDesign(design, []))));
	const { form, workflow } = imported.app.tables[0];
	assert.equal(form.lookups[0].field, 'employee');
	assert.equal(form.lookups[0].match, 'badge');
	assert.equal(form.lookups[0].assign[0].target, 'dept');
	assert.equal(form.lookups[0].checks[0].field, 'visitors');
	assert.equal(form.lookups[0].checks[0].source, 'capacity');
	assert.deepEqual(workflow.nodeOnly, ['reason', 'venue']);
	assert.deepEqual(workflow.transitions[2].fields, ['scheduled']);
	assert.deepEqual(workflow.transitions[4].required, ['venue']);
});

test('禁止非唯一来源、重复回填、丢失绑定、越权匹配、节点重复写入和 AI 注入事件', () => {
	const base = venueBooking();
	function invalid(change, message) {
		const app = structuredClone(base);
		change(app.tables[0].form.lookups[0], app);
		assert.throws(() => validateApplication(app), message);
	}
	invalid(rule => rule.match = 'department', /唯一/);
	invalid(rule => rule.assign.push({ ...rule.assign[0] }), /重复回填/);
	invalid(rule => rule.checks[0].source = 'department', /同类型/);
	invalid((_, app) => app.pages[0].fields.push('room'), /无法绑定字段/);
	invalid((_, app) => app.access.roles[0].grants[1].readFields.pop(), /来源字段/);
	invalid((_, app) => app.tables[0].workflow.transitions[2].fields.push('department'), /自动回填/);
	const { x, y, workflow, ...table } = base.tables[0];
	assert.throws(() => applyApplicationOperations(emptyApp(), [{ type: 'createTable', table }]), /form/);
});

test('不参与回填的普通编辑人拿不到规则、名册信息和伪装成可编辑控件的回填结果', () => {
	const app = venueBooking();
	const grants = [{ pageId: 'table:bookings', actions: ['view', 'update'], writeFields: ['department', 'purpose'] }];
	app.access.roles.push({ id: 'eventPlanner', name: '活动策划', grants });
	const { forms } = materialize(app);
	const session = { required: true, member: { name: '小王' }, roleId: 'eventPlanner', grants };
	const schema = visibleSchema(app, session);
	assert.deepEqual(schema.tables[0].form.lookups, []);
	assert.equal(schema.tables[0].form.success.action, 'detail');
	assert.deepEqual(schema.pages[0].fields, ['purpose']);
	assert.doesNotMatch(JSON.stringify(visibleForms(forms, session, app)), /department|employees/);
});

test('仅能查看和编辑活动名称时，默认可写范围不要求授予名册权限', () => {
	const app = venueBooking();
	const grants = [{ pageId: 'table:bookings', actions: ['view', 'update'], readFields: ['purpose', 'status'] }];
	app.access.roles.push({ id: 'planner', name: '策划', grants });
	const session = { required: true, member: { name: '小王' }, roleId: 'planner', grants };
	const schema = visibleSchema(validateApplication(app), session);
	assert.deepEqual(schema.pages[0].fields, ['purpose']);
	assert.deepEqual(schema.tables[0].form.lookups, []);
});
