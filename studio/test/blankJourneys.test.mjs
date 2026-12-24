/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { emptyApp } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { projectSource, readSource } from '../out/syncFiles.js';
import { writeStarter } from '../out/start.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';
import { workspace } from './workspaceFixture.mjs';
import { buildPark } from './parkWorkspace.mjs';

/** Persist only drafts produced by the UI. Never overwrite a previously inspected project. */
async function archive(editor) {
	const design = materialize(structuredClone(editor.draft()));
	const data = JSON.stringify(exportDesign(design, []), null, 2);
	assert.deepEqual(parseDesign(JSON.parse(data)), design);
	if (process.env.JOURNEY_DIR) {
		const root = join(process.env.JOURNEY_DIR, design.app.name);
		await mkdir(root);
		await writeStarter(root, design.app);
		const saved = await snapshot(root);
		assert.deepEqual(saved.app, design.app);
		assert.deepEqual(Object.entries(saved.forms), Object.entries(design.forms));
		await writeFile(root + '.wiggly.json', data, { flag: 'wx' });
	}
	return design;
}

/** Drive visible controls. An unavailable action is a failed step, never a reason to patch the model. */
async function blank(t, name, page, background) {
	const editor = await workspace(t, emptyApp());
	const { find, edit, choose, draft, canvas, window, button } = editor;
	const press = control => window.simulate(() => control.click());
	const click = async title => {
		const control = button(title);
		assert.ok(control && !control.disabled, title + ' · ' + find('#root').textContent.slice(-240));
		await press(control);
	};
	const labeled = name => find('[aria-label="' + name + '"]');
	const toggle = async name => {
		const control = labeled(name);
		assert.ok(control && !control.disabled, name);
		await press(control);
	};
	const confirm = async () => {
		await press(find('dialog button[type=submit]'));
		assert.equal(find('dialog'), null, find('dialog')?.textContent);
	};
	const dialog = async (title, value) => {
		await click(title);
		await edit(find('dialog input'), value);
		await confirm();
	};
	const label = name => [...find('.site-inspector').querySelectorAll('label')].find(item => item.textContent.startsWith(name));
	const select = (name, value) => choose(label(name).querySelector('select'), value);
	const color = (name, value) => edit(labeled(name + '色值'), value);
	const text = async (type, value, ink) => {
		await click(type);
		await edit(find('.site-inspector textarea'), value);
		if (ink) { await color('文字颜色', ink); }
	};
	await dialog('修改应用名称', name);
	await dialog('添加页面', page);
	assert.equal(canvas().querySelector('[data-renderer-id="root"]').childElementCount, 0);
	await color('页面背景', background);

	/** Create the backing schema by placing controls in the form wizard, including reference fields. */
	async function form(title, id, fields) {
		await click('添加页面');
		await click('从表单开始');
		await edit(find('.form-destination input'), title);
		await edit(labeled('表标识'), id);
		for (const [i, [key, caption, kind = '单行文本', constraint = '必填', reference, check]] of fields.entries()) {
			await click(kind);
			const row = find('[data-form-row="' + i + '"]');
			await edit(labeled('字段名 ' + (i + 1)), caption);
			await edit(row.querySelector('.form-storage input'), key);
			if (kind === '关联记录') { await choose(row.querySelector('select'), reference); }
			if (constraint !== '选填') { await press(row.querySelector('[role=checkbox]')); }
			if (check === 'mobile') { await press(row.querySelectorAll('[role=checkbox]')[1]); }
			if (check === 'positive') { await edit(row.querySelector('input[type=number]'), '0.01'); }
			if (constraint === '唯一') { await press(row.querySelector('.form-storage [role=checkbox]')); }
		}
		await click('核对数据表');
		assert.ok(find('.form-review'), find('dialog')?.textContent);
		await confirm();
	}
	const roleId = name => draft().access.roles.find(role => role.name === name).id;
	async function access(east, west, guest) {
		await click('权限');
		await click('启用访问控制');
		await click('组织管理');
		await dialog('重命名组织', east);
		await dialog('新增组织', west);
		await click('角色权限');
		if (guest) { await choose(find('.access-guest [role=combobox]'), roleId('访客')); }
	}
	async function grant(name, pages, tables, branches = [0, 1]) {
		const { roles, organizations } = draft().access;
		if (name !== '访客') {
			if (roles.length === 1 && roles[0].name === '访客' && !draft().access.publicRoleId) { await dialog('重命名角色', name); }
			else { await dialog('新增角色', name); }
			for (const [i, org] of organizations.entries()) {
				if ((labeled(org.name + ' · 分配角色').getAttribute('aria-checked') === 'true') !== branches.includes(i)) { await toggle(org.name + ' · 分配角色'); }
			}
		}
		for (const name of pages) { await toggle(name + ' · 查看页面'); }
		for (const [table, scope, ...actions] of tables) {
			await toggle(table + ' · 查看数据');
			if (scope !== 'all') { await choose(labeled(table + ' · 记录范围'), scope); }
			for (const action of actions) { await toggle(table + ' · ' + action); }
		}
		assert.equal(find('.access-detail .error'), null, find('.access-detail .error')?.textContent);
	}
	async function flow(steps, restricted) {
		await click('流程');
		await click('创建流程');
		if (restricted) {
			await press(find('dialog .workflow-settings summary'));
			for (const field of restricted) { await toggle(field + ' · 仅流程可填'); }
		}
		for (const [i, [from, action, to, role, scope, field]] of steps.entries()) {
			if (i) { await click('添加流转'); }
			const step = labeled('第 ' + (i + 1) + ' 条流转');
			await edit(step.querySelector('input[list]'), from);
			await edit(step.querySelector('[placeholder="如 提交审批"]'), action);
			await edit(step.querySelector('[placeholder="如 待审批"]'), to);
			await choose(step.querySelector('select'), roleId(role));
			await press(step.querySelector('summary'));
			await choose(step.querySelector('[aria-label="处理人范围"]'), scope);
			if (action === '交付') { await press(step.querySelector('details [role=checkbox]')); }
			if (field) { await choose(step.querySelector('[aria-label="' + field + ' · 填写要求"]'), 'required'); }
		}
		await confirm();
	}
	return { ...editor, click, press, toggle, confirm, dialog, label, select, color, text, form, roleId, access, grant, flow, labeled };
}

/** Re-open the exported model with the real service handlers and independent identities. */
async function run(editor, exercise) {
	const design = await archive(editor);
	using db = new DatabaseSync(':memory:');
	const api = endpoint(db, design);
	const { access, tables } = design.app;
	const member = (name, branch = 0, person = name) => issueMember(db, access, person,
		access.organizations[branch].id, access.roles.find(role => role.name === name).id);
	const transition = (name, status, token, fields) => api('/api/' + tables[0].id + '/1/transitions/' +
		tables[0].workflow.transitions.find(step => step.name === name).id, status, token, 'POST', { fields });
	await exercise({ api, member, tables, transition });
}

test('园区服务门户 · 重复批准被拒，冲突申请保留在待审批', async t => {
	const e = await buildPark(t);
	await e.click('流程');
	await e.choose(e.find('[aria-label="选择业务表单"]'), 'bookings');
	await e.click('编辑流程');
	const control = name => [...e.find('dialog').querySelectorAll('label')].find(item => item.textContent.startsWith(name));
	await e.window.simulate(() => control('预约防冲突').querySelector('[role=checkbox]').click());
	for (const [label, value] of [['预约资源', 'room'], ['开始时间', 'startsAt'], ['占用状态', '已批准']]) {
		await e.choose(control(label).querySelector('select'), value);
	}
	await e.click('保存流程');
	await run(e, async ({ api, member, tables }) => {
		const flow = tables.find(table => table.id === 'bookings').workflow;
		const lead = member('主管');
		const ids = [];
		for (const subject of ['读书会', '培训']) {
			const owner = member('员工', 0, subject + '负责人');
			const row = await api('/api/bookings', 201, owner, 'POST', { subject, room: '东园报告厅', startsAt: '2027-05-06T09:00', people: 12 });
			const path = '/api/bookings/' + row.id;
			for (const [name, user] of [['提交预约', owner], ['批准预约', lead]]) {
				const step = flow.transitions.find(item => item.name === name);
				await api(path + '/transitions/' + step.id, ids.length && name === '批准预约' ? 409 : 200, user, 'POST');
			}
			assert.equal((await api(path, 200, lead))[flow.fieldId], ids.length ? '待审批' : '已批准');
			ids.push(row.id);
		}
		assert.equal(ids.length, 2);
	});
});

test('展览门户 · 公共展讯、到馆路线与内部布展清单', async t => {
	const e = await blank(t, '潮线摄影馆', '正在展出', 'f8f4eb');
	await e.text('标题', '潮汐以北　/　沿海影像季', '76372a');
	await e.text('正文', '三位摄影师沿着海岸线，记录渔港、盐田与候鸟。每周六下午三点，策展人在一楼带队导览。');
	await e.dialog('添加页面', '到馆指南');
	await e.text('标题', '从旧船坞走到展厅');
	await e.text('正文', '码头站下车沿蓝色步道步行八分钟。东门设无障碍坡道，二楼可寄存行李。周二至周日 10:00–18:00 开放，17:30 停止入场。');
	await e.form('展览', 'exhibits', [['work', '展览名称'], ['hall', '展厅'], ['opening', '开展日期', '日期时间'], ['notes', '布展交接', '多行文本']]);
	await e.click('正在展出');
	await e.click('数据卡片');
	await e.click('插入卡片');
	await e.click('2 列');
	await e.click('手机');
	await e.click('1 列');
	await e.click('桌面');
	// Explicitly leave the repeated scope through the palette's placement dialog.
	await e.click('操作按钮');
	await e.click('插入到页面');
	assert.equal(e.canvas().querySelectorAll('[data-page]').length, 1);
	await e.choose(e.labeled('点击动作'), e.draft().site.pages[1].meta.id);
	await e.access('主馆', '分馆', true);
	await e.grant('访客', ['正在展出', '到馆指南'], [['展览', 'all']]);
	await e.toggle('布展交接 · 可读');
	await e.grant('策展人', ['正在展出', '到馆指南'], [['展览', 'organization', '打开管理页', '新增', '编辑']]);
	await run(e, async ({ api, member }) => {
		const show = { work: '落潮后的盐田', hall: '北厅', opening: '2027-05-01T10:00', notes: '灯架待换' };
		await api('/api/exhibits', 201, member('策展人'), 'POST', show);
		await api('/api/exhibits', 403, undefined, 'POST', show);
		assert.equal((await api('/api/exhibits/1', 200)).notes, undefined);
		assert.deepEqual(await api('/api/exhibits?q=灯架', 200), []);
		await api('/api/exhibits/1', 404, member('策展人', 1, '沈一'));
		assert.equal((await api('/api/schema', 200)).site.pages.length, 2);
	});
	await e.click('页面设计');
	await e.click('正在展出');
	await e.click('预览');
	await e.choose(e.labeled('预览角色'), e.roleId('访客'));
	await e.hit('[data-page]');
	assert.match(e.canvas().body.textContent, /码头站/);
});

test('表单 · 志愿者报名、重复登记和名单保密', async t => {
	const e = await blank(t, '山径志愿队', '报名入口', 'eff6ed');
	await e.text('标题', '报名参加周末护林巡线', '23573f');
	await e.text('正文', '每人登记一次。请填写常用联系方式与可出发的时间。集合地点由领队单独通知。');
	await e.form('报名', 'signups', [['person', '姓名'], ['phone', '手机号', '单行文本', '唯一', undefined, 'mobile'], ['start', '出发时间', '日期时间'], ['memo', '装备需求', '多行文本', '选填']]);
	await e.click('报名入口');
	await e.click('新增表单');
	await e.click('规则');
	assert.ok(e.button('新建规则').disabled);
	await e.access('山南队', '山北队');
	await e.grant('志愿者', ['报名入口'], [['报名', 'own', '新增', '打开管理页']]);
	await e.grant('领队', [], [['报名', 'organization', '打开管理页', '导出']]);
	await run(e, async ({ api, member }) => {
		const user = member('志愿者');
		const row = { person: '郑言', phone: '13800000001', start: '2027-04-11T07:00' };
		await api('/api/signups', 201, user, 'POST', row);
		await api('/api/signups', 409, user, 'POST', row);
		await api('/api/signups/1', 404, member('志愿者', 0, '李茗'));
		await api('/api/signups/export', 403, user);
		assert.equal((await api('/api/signups/export', 200, member('领队'))).length, 1);
		assert.deepEqual(await api('/api/signups/export', 200, member('领队', 1, '南风')), []);
		const invalid = await api('/api/signups', 400, user, 'POST', { ...row, phone: '随便填' });
		assert.match(invalid.error, /手机号/);
	});
});

test('流程 · 故障派修、维修交付、报修人复验和返工', async t => {
	const e = await blank(t, '灯塔设备维修', '工单调度', 'edf1f7');
	await e.text('标题', '车间维修队列', '17416a');
	await e.form('维修单', 'tickets', [['machine', '设备编号'], ['problem', '故障描述', '多行文本'], ['area', '作业区']]);
	await e.click('工单调度');
	await e.click('分组看板');
	await e.access('冲压车间', '装配车间');
	await e.grant('报修人', [], [['维修单', 'own', '打开管理页', '新增']]);
	await e.grant('维修工', ['工单调度'], [['维修单', 'organization', '打开管理页']]);
	await e.flow([
		['草稿', '报修', '待修', '报修人', 'owner'],
		['待修', '交付', '待验收', '维修工', 'organization'],
		['待验收', '返工', '待修', '报修人', 'owner'],
		['待验收', '验收', '完工', '报修人', 'owner']
	]);
	await e.click('权限');
	await e.click('维修工');
	await e.toggle('维修单 · 仅看待办');
	await e.click('页面设计');
	await e.click('工单调度');
	await e.hit('.site-board');
	await e.select('按字段分组', e.draft().tables[0].workflow.fieldId);
	await run(e, async ({ api, member, transition, tables }) => {
		const user = member('报修人');
		const tech = member('维修工');
		await api('/api/tickets', 201, user, 'POST', { machine: 'M-08', problem: '皮带异响', area: '二线' });
		assert.deepEqual(await api('/api/tickets', 200, tech), []);
		await api('/api/tickets/1', 404, tech);
		await transition('报修', 200, user);
		await transition('交付', 403, user);
		await transition('交付', 404, member('维修工', 1, '辛工'));
		const peer = member('维修工', 0, '刘工');
		const route = '/api/tickets/1/assignment';
		const step = tables[0].workflow.transitions.find(item => item.name === '交付').id;
		const claim = { step, previous: null, name: '' };
		await transition('交付', 403, tech);
		await api(route, 200, tech, 'POST', claim);
		await api(route, 404, peer, 'POST', claim);
		await api(route, 400, tech, 'POST', { step, previous: '维修工', name: '辛工' });
		await api(route, 200, tech, 'POST', { step, previous: '维修工', name: '刘工' });
		await transition('交付', 404, tech);
		await transition('交付', 200, peer);
		assert.deepEqual(await api('/api/tickets', 200, peer), []);
		await transition('返工', 200, user);
		await api(route, 200, peer, 'POST', { ...claim, name: '维修工' });
		await transition('交付', 200, tech);
		await transition('验收', 200, user);
		assert.equal((await api('/api/tickets/1', 200, user))[tables[0].workflow.fieldId], '完工');
		assert.equal((await api('/api/tickets/1/history', 200, user)).length, 5);
	});
});

test('流程表单 · 差旅核销、退回补票与财务凭证', async t => {
	const e = await blank(t, '行旅核销', '报销指南', 'f7f2ff');
	await e.text('标题', '差旅报销', '61378d');
	await e.text('正文', '请填写出差事由、金额和票号。退回后请更正票号再提交。财务入账时填写凭证号。');
	await e.form('报销单', 'claims', [['purpose', '事由'], ['amount', '金额', '数字', '必填', undefined, 'positive'], ['invoice', '票号'], ['reason', '退回意见', '多行文本', '选填'], ['voucher', '凭证号', '单行文本', '选填']]);
	await e.click('关闭表单');
	await e.choose(e.find('dialog select[aria-label="保存成功后"]'), 'detail');
	await e.confirm();
	assert.equal(e.draft().tables[0].form.success.action, 'detail');
	await e.click('报销指南');
	await e.click('新增表单');
	await e.access('研究所', '设计院');
	await e.grant('经办人', ['报销指南'], [['报销单', 'own', '打开管理页', '新增', '编辑']]);
	await e.grant('会计', [], [['报销单', 'organization', '打开管理页']]);
	await e.flow([
		['草稿', '送审', '核对中', '经办人', 'owner'],
		['核对中', '退票', '待补票', '会计', 'organization', '退回意见'],
		['待补票', '补票', '核对中', '经办人', 'owner', '票号'],
		['核对中', '入账', '已结清', '会计', 'organization', '凭证号']
	], ['凭证号', '退回意见']);
	await run(e, async ({ api, member, transition }) => {
		const owner = member('经办人');
		const auditor = member('会计');
		const record = { purpose: '现场勘测', amount: 240, invoice: 'A1' };
		await api('/api/claims', 403, owner, 'POST', { ...record, voucher: '抢填' });
		await api('/api/claims', 201, owner, 'POST', record);
		const negative = await api('/api/claims', 400, owner, 'POST', { ...record, amount: -500, invoice: 'B3' });
		assert.match(negative.error, /金额不能小于/);
		await transition('送审', 200, owner);
		await transition('退票', 400, auditor, {});
		await transition('退票', 200, auditor, { reason: '票号有误' });
		await transition('补票', 403, owner, { amount: 999 });
		await transition('补票', 200, owner, { invoice: 'A2' });
		await transition('入账', 400, auditor, {});
		await transition('入账', 200, auditor, { voucher: '记-092' });
		assert.equal((await api('/api/claims/1', 200, owner)).voucher, '记-092');
	});
});

test('数据中台 · 两种物料来源、冲突回滚与批次重跑', async t => {
	const e = await blank(t, '桥仓物料主数据', '归集概况', 'edf5f5');
	await e.text('标题', '物料归集台', '086457');
	await e.text('正文', '从物料管理页进入数据同步。仓库清单和采购目录按物料编码匹配，核对来源列后提交。');
	await e.form('物料', 'parts', [['sku', '物料编码', '单行文本', '唯一'], ['part', '品名'], ['unit', '计量单位']]);
	await e.click('归集概况');
	await e.click('统计指标');
	await e.click('数据表格');
	await e.access('东仓', '西仓');
	await e.click('数据模型');
	await e.click('物料编码 · sku');
	const unique = [...e.find('dialog').querySelectorAll('label')].find(item => item.textContent === '仅组织内唯一');
	await e.press(unique.querySelector('[role=checkbox]'));
	await e.confirm();
	await e.click('权限');
	await e.grant('维护员', ['归集概况'], [['物料', 'organization', '打开管理页', '新增', '编辑']]);
	await e.grant('核对员', ['归集概况'], [['物料', 'organization', '导出']]);
	await e.click('页面设计');
	await e.click('管理页 / 物料');
	await e.click('列表');
	for (const [name, format, columns] of [['仓库清单', 'csv', ['货号', '商品', '单位']], ['采购目录', 'json', ['code', 'title', 'unit']]]) {
		await e.click('添加数据源');
		await e.edit(e.find('dialog input[placeholder]'), name);
		await e.choose(e.find('dialog select'), format);
		for (const [i, label] of ['物料编码', '品名', '计量单位'].entries()) { await e.edit(e.labeled(label + '的来源列'), columns[i]); }
		await e.confirm();
	}
	await run(e, async ({ api, member, tables }) => {
		const writer = member('维护员');
		const path = '/api/parts/sync';
		const [csv, json] = tables[0].sources;
		const batch = (src, rows) => ({ requestId: crypto.randomUUID(), sourceId: src.id, rows });
		const [row] = projectSource(tables[0], csv, readSource(csv.format, '货号,商品,单位\nC1,油漆,桶'));
		const bad = await api(path, 200, writer, 'POST', batch(csv, [row, row]));
		assert.match(bad.failure.message, /重复/);
		assert.deepEqual(await api('/api/parts', 200, writer), []);
		assert.equal((await api(path, 200, writer, 'POST', { ...batch(csv, [row]), retryOf: bad.id })).inserted, 1);
		const update = batch(json, projectSource(tables[0], json, readSource(json.format, '[{"code":"C1","title":"水性漆","unit":"桶"}]')));
		assert.equal((await api(path, 200, writer, 'POST', update)).updated, 1);
		assert.equal((await api('/api/parts/1', 200, member('核对员'))).part, '水性漆');
		const checker = member('核对员', 0, '复核');
		await api(path, 403, checker, 'POST', update);
		assert.equal((await api('/api/parts/export', 200, checker)).length, 1);
		// Verify the embedded toolbar against the same grants in the published client.
		const doc = openApp(t, api);
		await t.waitFor(() => assert.ok(doc.querySelector('[name=token]')));
		doc.querySelector('[name=token]').value = checker;
		const button = label => [...doc.querySelectorAll('button')].find(item => item.textContent === label);
		button('登录').click();
		await t.waitFor(() => assert.match(doc.body.textContent, /水性漆/));
		assert.ok(button('导出数据'));
		assert.equal(button('数据同步'), undefined);
		const west = member('维护员', 1, '西仓库管');
		const other = await api(path, 200, west, 'POST', batch(csv, [row]));
		assert.equal(other.inserted, 1);
		assert.equal((await api('/api/parts', 200, west))[0].part, '油漆');
		assert.equal((await api('/api/parts', 200, writer))[0].part, '水性漆');
	});
	// Revoke only bulk import, leaving the last operator's ordinary edit rights intact.
	await e.click('权限');
	await e.click('维护员');
	await e.toggle('物料 · 数据同步');
	using db = new DatabaseSync(':memory:');
	const design = materialize(structuredClone(e.draft()));
	const api = endpoint(db, design);
	const access = design.app.access;
	const writer = issueMember(db, access, '库管', access.organizations[0].id, e.roleId('维护员'));
	await api('/api/parts/sync', 403, writer);
	await api('/api/parts', 201, writer, 'POST', { sku: 'B1', part: '纸箱', unit: '件' });

});

test('看板 · 分厂电耗汇总、班次下钻与组织隔离', async t => {
	const e = await blank(t, '窑炉能源观测', '电耗总览', 'eef3fa');
	await e.text('标题', '生产线用电量　/　kWh', '174185');
	await e.form('抄表记录', 'meters', [['line', '产线'], ['shift', '班次'], ['usage', '用电量', '数字'], ['stamp', '抄表时间', '日期时间']]);
	await e.click('电耗总览');
	await e.click('统计指标');
	await e.press(e.find('[data-material="chart"]'));
	await e.select('统计方式', 'sum');
	await e.select('点击分组后', 'shift');
	await e.press(e.find('[data-material="chart"]'));
	await e.select('分组字段', 'shift');
	await e.select('图表类型', 'table');
	await e.select('统计方式', 'avg');
	assert.equal(e.canvas().querySelectorAll('.site-chart').length, 2);
	await e.access('一厂', '二厂');
	await e.grant('抄表员', [], [['抄表记录', 'own', '打开管理页', '新增']]);
	await e.grant('能耗分析员', ['电耗总览'], [['抄表记录', 'organization']]);
	await e.toggle('抄表记录 · 仅汇总');
	await run(e, async ({ api, member }) => {
		const analyst = member('能耗分析员');
		const a = member('抄表员');
		const b = member('抄表员', 1, '吴敏');
		for (const [user, usage, shift] of [[a, 145, '早班'], [a, 255, '夜班'], [b, 900, '夜班']]) {
			await api('/api/meters', 201, user, 'POST', { line: 'A', shift, usage, stamp: '2027-03-01T07:00' });
		}
		assert.deepEqual(await api('/api/meters/aggregate?$group=line&$op=sum&$field=usage', 200, analyst), [{ key: 'A', count: 2, value: 400 }]);
		assert.equal((await api('/api/meters/aggregate?$group=shift&$op=sum&$field=usage&line=A', 200, analyst)).length, 2);
		await api('/api/meters/export', 403, analyst);
		await api('/api/meters', 403, analyst);
		await api('/api/meters/1', 403, analyst);
	});
	await e.click('页面设计');
	await e.click('电耗总览');
	await e.click('预览');
	await e.choose(e.labeled('预览角色'), e.roleId('能耗分析员'));
	await e.hit('.chart-entry');
	assert.ok(e.canvas().querySelector('.chart-controls button'));
	await e.hit('.chart-entry');
	assert.equal(e.canvas().querySelector('.site-chart [aria-haspopup="dialog"]'), null);
	assert.ok(e.canvas().querySelector('.chart-entry').disabled);
});

test('CMS · 编辑修稿、异地审校隔离、读者版本与撤稿', async t => {
	const e = await blank(t, '河谷通讯社', '本周报道', 'fbf8ef');
	await e.text('标题', '河谷周报', '923321');
	await e.text('正文', '地方观察　　·　　社区来信　　·　　自然笔记');
	await e.form('稿件', 'stories', [['headline', '标题'], ['author', '署名'], ['section', '栏目'], ['body', '正文', '多行文本']]);
	await e.click('本周报道');
	await e.click('数据卡片');
	const body = [...e.find('.card-fields').querySelectorAll('label')].find(item => item.textContent === '正文');
	if (body.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'true') { await e.press(body.querySelector('[role=checkbox]')); }
	await e.click('插入卡片');
	await e.click('1 列');
	await e.access('总社', '南站', true);
	await e.grant('访客', ['本周报道'], [['稿件', 'all']]);
	await e.grant('记者', ['本周报道'], [['稿件', 'own', '打开管理页', '新增', '编辑']]);
	await e.grant('初审', ['本周报道'], [['稿件', 'organization', '打开管理页']]);
	await e.grant('审校', ['本周报道'], [['稿件', 'organization', '打开管理页']]);
	await e.click('流程');
	await e.click('设置内容发布');
	await e.choose(e.labeled('编辑角色'), e.roleId('记者'));
	await e.choose(e.labeled('初审角色'), e.roleId('初审'));
	await e.choose(e.labeled('审核角色'), e.roleId('审校'));
	await e.confirm();
	await run(e, async ({ api, member }) => {
		const author = member('记者');
		const reviewer = member('审校');
		const path = '/api/stories/1';
		const decide = (user, action, version, status = 200) => api(path + '/versions', status, user, 'POST',
			{ action, version, ...(action === 'reject' && { reason: '补充地点' }) });
		await api('/api/stories', 201, author, 'POST', { headline: '候鸟归来', author: '秋禾', section: '自然笔记', body: '今晨首次观测到白鹭。' });
		await api(path, 404);
		await decide(author, 'submit', 1);
		await decide(author, 'approve', 1, 403);
		await decide(member('审校', 1, '郑南'), 'approve', 1, 404);
		const first = member('初审');
		await decide(first, 'reject', 1);
		await api(path, 200, author, 'PATCH', { $version: 1, headline: '北滩候鸟归来' });
		await decide(author, 'submit', 2);
		await decide(reviewer, 'approve', 2, 403);
		await decide(first, 'approve', 2);
		await api(path, 404);
		await decide(first, 'approve', 2, 403);
		await decide(reviewer, 'approve', 2);
		await api(path, 200, author, 'PATCH', { $version: 2, headline: '尚未确认的数量' });
		assert.equal((await api(path, 200)).headline, '北滩候鸟归来');
		await decide(reviewer, 'unpublish', 2, 409);
		await decide(reviewer, 'unpublish', 3);
		await api(path, 404);
	});
});

test('后台管理 · 供应商准入、关联合同、停用与采购查阅', async t => {
	const e = await blank(t, '松石采购后台', '供应商台账', 'f3f5f9');
	await e.text('标题', '在册供应商', '243758');
	await e.form('供应商', 'vendors', [['company', '企业全称'], ['code', '信用代码', '单行文本', '唯一'], ['bank', '结算账号']]);
	await e.click('数据模型');
	await e.click('添加字段');
	await e.edit(e.find('dialog input[placeholder="例如 客户编号"]'), '准入有效');
	await e.choose(e.find('dialog select'), 'boolean');
	await e.press([...e.find('dialog').querySelectorAll('label')].find(label => label.textContent === '作为启用状态').querySelector('[role=checkbox]'));
	await e.confirm();
	await e.click('页面设计');
	await e.form('采购合同', 'contracts', [['title', '合同名称'], ['supplier', '签约单位', '关联记录', '必填', 'vendors'], ['total', '合同总额', '数字']]);
	await e.click('供应商台账');
	await e.click('数据表格');
	await e.click('规则');
	await e.click('新建规则');
	await e.edit(e.find('dialog input'), '该供应商已停用，不能签订新合同');
	await e.confirm();
	await e.access('北区采购', '南区采购');
	await e.grant('准入专员', ['供应商台账'], [['供应商', 'organization', '打开管理页', '新增', '编辑', '停用', '重新启用', '导出']]);
	await e.grant('采购员', ['供应商台账'], [['供应商', 'organization'], ['采购合同', 'own', '打开管理页', '新增', '编辑']]);
	await e.press(e.find('.grant-fields summary'));
	await e.toggle('结算账号 · 可读');
	await run(e, async ({ api, member }) => {
		const manager = member('准入专员');
		const buyer = member('采购员');
		await api('/api/vendors', 201, manager, 'POST', { company: '青禾', code: 'V01', bank: '保密账号' });
		await api('/api/vendors/1', 200, manager, 'PATCH', { company: '青禾织造' });
		await api('/api/vendors/1', 404, member('采购员', 1, '周莹'));
		await api('/api/vendors/1/disable', 403, buyer, 'POST');
		assert.equal((await api('/api/vendors/1', 200, buyer)).bank, undefined);
		assert.deepEqual(await api('/api/vendors?q=保密账号', 200, buyer), []);
		const contract = { title: '布料采购', supplier: 1, total: 8600 };
		await api('/api/contracts', 201, buyer, 'POST', contract);
		await api('/api/vendors/1/disable', 200, manager, 'POST');
		await api('/api/vendors/1', 403, manager, 'PATCH', { [e.draft().tables[0].activeFieldId]: true });
		assert.match((await api('/api/contracts', 409, buyer, 'POST', contract)).error, /已停用/);
		assert.equal((await api('/api/contracts/1', 200, buyer)).total, 8600);
		await api('/api/vendors/1/enable', 403, buyer, 'POST');
		await api('/api/vendors/1/enable', 200, manager, 'POST');
		await api('/api/contracts', 201, buyer, 'POST', contract);
	});
});

test('购物商城 · 会员收藏与下单、店员履约和退款回库', async t => {
	const e = await blank(t, '拾光纸品铺', '纸品商店', 'fff7ee');
	await e.text('标题', '手工装订　/　纸与线', '85461e');
	await e.text('正文', '选一本随身记事的线装本。登录后可收藏，结算时请核对款式和数量。');
	await e.form('纸品', 'goods', [['name', '品名'], ['price', '零售价', '数字'], ['stock', '可售数量', '数字'], ['description', '纸张规格', '多行文本', '选填']]);
	await e.access('读者会', '门店', true);
	await e.click('数据模型');
	await e.click('编辑表');
	await e.press(e.find('dialog aside [role=checkbox]'));
	await e.edit(e.labeled('样例商品名'), '竹纸本，旅行手账，方格便笺');
	await e.press([...e.find('dialog').querySelectorAll('label')].find(item => item.textContent.startsWith('实物配送')).querySelector('[role=checkbox]'));
	for (const [i, key] of ['name', 'price', 'stock'].entries()) { await e.choose(e.find('dialog aside').querySelectorAll('select')[i], key); }
	await e.confirm();
	await e.click('页面设计');
	await e.click('纸品商店');
	await e.click('商品橱窗');
	await e.click('2 列');
	await e.dialog('添加页面', '心愿单');
	await e.text('标题', '收藏的纸品');
	await e.click('商品橱窗');
	await e.choose(e.labeled('商品范围'), 'favorites');
	await e.click('权限');
	await e.grant('访客', ['纸品商店'], [['纸品', 'all']]);
	await e.grant('会员', ['纸品商店', '心愿单'], [['纸品', 'all', '下单']], [0]);
	await e.grant('店员', ['纸品商店'], [['纸品', 'all', '打开管理页', '新增', '编辑', '查看全部订单', '收款与履约']], [1]);
	await run(e, async ({ api, member }) => {
		const buyer = member('会员');
		const peer = member('会员', 0, '梁雪');
		const clerk = member('店员', 1);
		const save = { productId: 1, favorite: true };
		await api('/api/goods', 201, clerk, 'POST', { name: '竹纸本', price: 25, stock: 3 });
		assert.deepEqual(await api('/api/goods/favorites', 200, buyer, 'POST', save), [1]);
		assert.deepEqual(await api('/api/goods/favorites', 200, peer), []);
		const cart = { requestId: crypto.randomUUID(), items: [{ productId: 1, quantity: 2 }] };
		const path = '/api/goods/orders';
		await api(path, 403, undefined, 'POST', cart);
		await api(path, 400, buyer, 'POST', cart);
		cart.shipping = { recipient: '王兰', phone: '13800000000', address: '东路 18 号' };
		const receipt = await api(path, 201, buyer, 'POST', cart);
		assert.equal(receipt.totalCents, 5000);
		assert.deepEqual((await api(path, 200, clerk))[0].shipping, cart.shipping);
		await api(path, 409, buyer, 'POST', { ...cart, shipping: { ...cart.shipping, address: '西路' } });
		assert.deepEqual(await api(path, 200, peer), []);
		assert.equal((await api('/api/goods/1', 200)).stock, 1);
		const fulfill = (role, status, action, reference) => api(path + '/1/fulfill', status, role, 'POST',
			{ action, reference, ...(action !== 'ship' && { amountCents: 5000 }) });
		await fulfill(buyer, 403, 'pay', 'PAY1');
		await fulfill(clerk, 200, 'pay', 'PAY1');
		await fulfill(clerk, 200, 'ship', 'SF001');
		await fulfill(clerk, 200, 'refund', 'R1');
		assert.equal((await api('/api/goods/1', 200)).stock, 3);
	});
	await e.click('页面设计');
	await e.click('纸品商店');
	await e.click('预览');
	await e.choose(e.labeled('预览角色'), e.roleId('访客'));
	assert.equal(e.canvas().querySelector('[data-shop-action]'), null);
	await e.choose(e.labeled('预览角色'), e.roleId('会员'));
	assert.match(e.canvas().body.textContent, /竹纸本/);
	await e.hit('[data-shop-action="favorite"]');
	await e.hit('[data-shop-action="cart"]');
	assert.ok(e.canvas().querySelector('.shop-line'));
	await e.press([...e.canvas().querySelectorAll('.shop-cart button')].find(item => item.textContent === '去结算'));
	assert.equal(e.canvas().querySelectorAll('.shop-cart input').length, 3);
});
