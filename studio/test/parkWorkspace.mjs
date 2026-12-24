/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { emptyApp } from '../out/application.js';
import { workspace } from './workspaceFixture.mjs';

/** Build the complete design through the workbench. Only read the draft to resolve generated IDs. */
export async function buildPark(t) {
	const editor = await workspace(t, emptyApp());
	const { window, find, edit, click, choose, draft, canvas } = editor;
	const labeled = name => find('[aria-label="' + name + '"]');
	const press = control => window.simulate(() => control.click());
	const toggle = name => press(labeled(name));
	const confirm = async () => {
		await press(find('dialog button[type="submit"]'));
		assert.equal(find('dialog'), null, find('dialog')?.textContent);
	};
	const nameDialog = async (action, name) => {
		await click(action);
		await edit(find('dialog input'), name);
		await confirm();
	};
	const text = async (type, value) => {
		await click(type);
		await edit(find('.site-inspector textarea'), value);
	};
	const path = async value => {
		await click('设置页面路径');
		await edit(find('dialog input[placeholder]'), value);
		await confirm();
	};

	/** Name the fields using the optional API identifiers offered in the form editor. */
	async function form(name, table, fields) {
		await click('添加页面');
		await click('从表单开始');
		await edit(find('.form-destination input'), name);
		await edit(labeled('表标识'), table);
		for (const [index, [type, label, id, required]] of fields.entries()) {
			await click(type);
			const control = find('[data-form-row="' + index + '"]');
			await edit(labeled('字段名 ' + (index + 1)), label);
			await edit(control.querySelector('.form-storage input'), id);
			if (required) { await press(control.querySelector('[role=checkbox]')); }
		}
		await click('核对数据表');
		assert.ok(find('.form-review'), find('dialog')?.textContent);
		await confirm();
		await path(table);
	}

	await nameDialog('修改应用名称', '青溪园区服务');
	await nameDialog('添加页面', '园区活动');
	assert.equal(canvas().querySelector('[data-renderer-id="root"]').childElementCount, 0);
	await path('events');
	await edit(find('.site-inspector textarea'), '青溪园区服务中心　·　开放时间 09:00 – 18:00');
	await text('标题', '在青溪，遇见新伙伴');
	await text('正文', '查看园区近期活动。员工登录后可预约场地、查询审批进度。');
	await form('活动', 'activities', [
		['单行文本', '活动名称', 'title', true], ['日期时间', '开始时间', 'startsAt', true],
		['单行文本', '活动地点', 'venue', true], ['多行文本', '活动介绍', 'intro', true],
		['单行文本', '内部联络人', 'contact']
	]);
	await nameDialog('修改页面标题', '活动管理');
	await form('场地预约', 'bookings', [
		['单行文本', '活动主题', 'subject', true], ['单行文本', '申请场地', 'room', true],
		['日期时间', '使用时间', 'startsAt', true], ['数字', '参加人数', 'people', true],
		['多行文本', '退回原因', 'reason']
	]);
	// Opening the draft in place lets the applicant submit it without hunting for a management page.
	await click('关闭表单');
	await choose(find('dialog select[aria-label="保存成功后"]'), 'detail');
	await edit(find('dialog input[placeholder]'), '已保存草稿，核对后请点击「提交预约」');
	await confirm();
	await click('园区活动');
	await click('新增表单');
	await choose(labeled('选择数据表'), 'bookings');
	await click('插入按钮');
	await click('数据卡片');
	for (const label of find('.card-fields').querySelectorAll('label')) {
		if (['活动介绍', '内部联络人'].includes(label.textContent)) { await press(label.querySelector('[role=checkbox]')); }
	}
	await click('插入卡片');
	await click('2 列');
	await click('手机');
	await click('1 列');
	await click('桌面');
	await nameDialog('添加页面', '场地统计');
	await path('overview');
	await text('标题', '场地使用概览');
	await text('正文', '按申请场地汇总预约记录，包含待审批和退回的申请。');
	for (const component of ['统计指标', '聚合图表']) {
		await click(component);
		await choose(find('.site-inspector section select'), 'bookings');
	}
	await choose([...find('.site-inspector').querySelectorAll('label')].find(item => item.firstChild.textContent === '分组字段').querySelector('select'), 'room');

	await click('权限');
	await click('启用访问控制');
	await click('组织管理');
	await nameDialog('重命名组织', '东园');
	await nameDialog('新增组织', '西园');
	await click('角色权限');
	const roleId = name => draft().access.roles.find(role => role.name === name).id;
	await choose(find('.access-guest [role=combobox]'), roleId('访客'));
	for (const name of ['访客', '员工', '主管', '运营']) {
		if (name !== '访客') {
			await nameDialog('新增角色', name);
			await toggle('东园 · 分配角色');
			if (name !== '运营') { await toggle('西园 · 分配角色'); }
		}
		await toggle('园区活动 · 查看页面');
		await toggle('活动 · 查看数据');
		if (name === '运营') {
			for (const action of ['打开管理页', '新增', '编辑']) { await toggle('活动 · ' + action); }
		} else {
			const details = find('.grant-fields');
			if (!details.open) { await press(details.querySelector('summary')); }
			await toggle('内部联络人 · 可读');
		}
		if (name === '员工' || name === '主管') {
			await toggle('场地预约 · 查看数据');
			await toggle('场地预约 · 打开管理页');
			await choose(labeled('场地预约 · 记录范围'), name === '员工' ? 'own' : 'organization');
			if (name === '员工') {
				await toggle('场地预约 · 新增');
				await toggle('场地预约 · 编辑');
			} else {
				await toggle('场地统计 · 查看页面');
			}
		}
		assert.equal(find('.access-detail .error'), null, find('.access-detail .error')?.textContent);
	}
	await click('流程');
	await choose(labeled('选择业务表单'), 'bookings');
	await click('创建流程');
	await press(find('dialog .workflow-settings summary'));
	await toggle('退回原因 · 仅流程可填');
	const transitions = [
		['草稿', '提交预约', '待审批', '员工'],
		['待审批', '批准预约', '已批准', '主管'],
		['待审批', '退回调整', '待调整', '主管', '退回原因'],
		['待调整', '改期重提', '待审批', '员工', '使用时间']
	];
	for (const [index, [from, action, to, name, field]] of transitions.entries()) {
		if (index) { await click('添加流转'); }
		const step = labeled('第 ' + (index + 1) + ' 条流转');
		await edit(step.querySelector('input[list]'), from);
		await edit(step.querySelector('[placeholder="如 提交审批"]'), action);
		await edit(step.querySelector('[placeholder="如 待审批"]'), to);
		await choose(step.querySelector('select'), roleId(name));
		await press(step.querySelector('summary'));
		await choose(step.querySelector('[aria-label="处理人范围"]'), name === '员工' ? 'owner' : 'organization');
		if (field) { await choose(step.querySelector('[aria-label="' + field + ' · 填写要求"]'), 'required'); }
	}
	await confirm();
	await click('页面设计');
	await click('园区活动');
	return editor;
}
