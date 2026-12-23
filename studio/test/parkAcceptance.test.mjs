/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { issueMember } from '../runtime/access.mjs';
import { buildPark } from './parkWorkspace.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

const activity = {
	title: '共享花园开放日', startsAt: '2027-04-02T10:00', venue: '草坪', intro: '沿湖步道集合', contact: '仅内部可见的值班员'
};
const booking = { subject: '春季路演', room: '东园报告厅', startsAt: '2027-03-10T09:00', people: 36 };

/** Exercise a single canvas across roles. A change of viewer must dismiss the old dialog and retain the submission. */
async function preview(editor) {
	const { window, find, canvas, click, choose, edit, hit, draft } = editor;
	const role = name => choose(find('[aria-label="预览角色"]'), draft().access.roles.find(item => item.name === name).id);
	const inside = query => canvas().querySelector(query);
	const press = title => window.simulate(() => [...canvas().querySelectorAll('button,nav a')].find(item => item.textContent === title).click());
	const nav = () => [...canvas().querySelectorAll('nav a')].map(link => link.textContent);
	await click('预览');
	await role('访客');
	assert.deepEqual(nav(), ['园区活动']);
	assert.equal(inside('[data-create]'), null);
	await hit('[data-record-id="2"] [data-detail]');
	assert.match(inside('dialog').textContent, /活动介绍示例 2/);
	assert.doesNotMatch(inside('dialog').textContent, /内部联络人/);
	await click('从空数据开始');
	await click('取消');
	assert.match(inside('dialog').textContent, /活动介绍示例 2/);
	await click('从空数据开始');
	await click('重新预览');
	assert.equal(inside('dialog'), null);
	assert.match(canvas().body.textContent, /暂无活动/);
	assert.deepEqual(nav(), ['园区活动']);
	await role('运营');
	await press('活动管理');
	await press('新增活动');
	for (const [id, value] of Object.entries(activity)) {
		await edit(inside('dialog [name="' + id + '"]'), value);
	}
	await hit('dialog button[type="submit"]');
	await role('访客');
	assert.equal(canvas().querySelectorAll('.site-card-item').length, 1);
	await hit('[data-record-id="1"] [data-detail]');
	assert.match(inside('dialog').textContent, /沿湖步道集合/);
	assert.doesNotMatch(inside('dialog').textContent, /值班员/);
	await role('员工');
	assert.equal(inside('dialog'), null);
	assert.deepEqual(nav(), ['园区活动', '场地预约']);
	await hit('[data-create="bookings"]');
	assert.equal(inside('dialog [name="reason"]'), null);
	for (const [id, value] of Object.entries(booking)) {
		await edit(inside('dialog [name="' + id + '"]'), String(value));
	}
	await hit('dialog button[type="submit"]');
	assert.match(inside('dialog dl').textContent, /春季路演/);
	assert.equal(inside('nav [aria-current]').textContent, '园区活动');
	await press('提交预约');
	await press('确认提交预约');
	assert.equal(inside('.timeline strong').textContent, '提交预约');
	assert.equal(inside('.flow-actions'), null);
	await hit('dialog button[title="关闭"]');
	await press('场地预约');
	await role('主管');
	assert.deepEqual(nav(), ['园区活动', '场地统计', '场地预约']);
	assert.match(inside('tbody tr').textContent, /春季路演.*待审批/);
	await press('详情');
	await press('批准预约');
	await press('确认批准预约');
	await role('员工');
	assert.match(inside('tbody tr').textContent, /春季路演.*已批准/);
	await role('访客');
	assert.deepEqual(nav(), ['园区活动']);
	assert.doesNotMatch(canvas().body.textContent, /春季路演/);
	await click('恢复示例数据');
	await click('重新预览');
	assert.equal(canvas().querySelectorAll('.site-card-item').length, 3);
	assert.doesNotMatch(canvas().body.textContent, /共享花园开放日/);
	await click('退出预览');
	assert.equal(inside('nav [aria-current]').textContent, '园区活动');
	await click('场地统计');
	await click('预览');
	assert.equal(find('[aria-label="预览角色"]').value, '');
	assert.equal(inside('nav [aria-current]').textContent, '场地统计');
	await click('退出预览');
}

/** Run the emitted browser entry with its actual token flow and in-memory HTTP handlers. */
async function exercise(t, design) {
	using database = new DatabaseSync(':memory:');
	const api = endpoint(database, design);
	const { access, tables } = design.app;
	const member = (name, role, org = '东园') => issueMember(database, access, name,
		access.organizations.find(item => item.name === org).id, access.roles.find(item => item.name === role).id);
	const ops = member('林青', '运营');
	const employee = member('孟秋', '员工');
	const peer = member('高晨', '员工');
	const supervisor = member('周宁', '主管');
	const west = member('杜明', '主管', '西园');
	const other = member('陈晓', '员工', '西园');
	const table = tables.find(item => item.id === 'bookings');
	const path = '/api/bookings';
	const one = path + '/1';
	const action = name => one + '/transitions/' + table.workflow.transitions.find(item => item.name === name).id;
	const document = openApp(t, api);

	const find = selector => document.querySelector(selector);
	const button = title => [...document.querySelectorAll('button,nav a')].find(item => item.textContent === title);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	const input = id => find('dialog [name="' + id + '"]');
	const submit = () => find('dialog button[type="submit"]').click();
	async function login(token) {
		if (button('退出登录')) { button('退出登录').click(); }
		await wait(() => button('成员登录'));
		button('成员登录').click();
		await wait(() => find('[name="token"]'));
		find('[name="token"]').value = token;
		button('登录').click();
		await wait(() => button('退出登录'));
	}
	async function processBooking(token, operation, fields = {}) {
		await login(token);
		button('场地预约').click();
		await wait(() => button('详情'));
		button('详情').click();
		await wait(() => button(operation));
		button(operation).click();
		await wait(() => button('确认' + operation));
		for (const [key, value] of Object.entries(fields)) {
			assert.equal(input(key).required, true);
			input(key).value = value;
		}
		button('确认' + operation).click();
		await wait(() => find('.timeline strong')?.textContent === operation);
		find('dialog button[title="关闭"]').click();
		await wait(() => !find('dialog'));
	}

	await login(ops);
	button('活动管理').click();
	await wait(() => button('新增活动'));
	button('新增活动').click();
	await wait(() => input('contact'));
	for (const [key, value] of Object.entries(activity)) { input(key).value = value; }
	submit();
	await wait(() => find('tbody')?.textContent.includes('共享花园开放日'));
	button('退出登录').click();
	await wait(() => find('[data-detail]'));
	assert.equal(find('[data-create]'), null);
	find('[data-detail]').click();
	await wait(() => find('dialog dl'));
	assert.match(find('dialog').textContent, /沿湖步道集合/);
	assert.doesNotMatch(find('dialog').textContent, /内部联络人|值班员/);
	assert.equal((await api('/api/activities/1', 200)).contact, undefined);
	assert.deepEqual(await api('/api/activities?q=值班员', 200), []);
	await api('/api/activities?$select=contact', 403);
	await api(path, 403);
	await api(path, 403, ops);
	find('dialog button[title="关闭"]').click();

	await login(employee);
	find('[data-create="bookings"]').click();
	await wait(() => input('subject'));
	assert.equal(input('reason'), null);
	for (const [key, value] of Object.entries(booking)) { input(key).value = String(value); }
	submit();
	await wait(() => button('提交预约'));
	assert.match(find('dialog dl').textContent, /春季路演/);
	await api(one, 404, peer);
	await api(one, 404, west);
	await api(one, 403, employee, 'PATCH', { reason: '自行退回' });
	button('提交预约').click();
	await wait(() => button('确认提交预约'));
	button('确认提交预约').click();
	await wait(() => find('.timeline strong')?.textContent === '提交预约');
	find('dialog button[title="关闭"]').click();
	await api(action('批准预约'), 403, employee, 'POST');
	await api(action('批准预约'), 404, west, 'POST');
	await api(action('退回调整'), 400, supervisor, 'POST', { fields: { reason: ' ' } });
	await processBooking(supervisor, '退回调整', { reason: '与全员会冲突，请改至下午' });
	await api(action('改期重提'), 403, employee, 'POST', { fields: { people: 2 } });
	await processBooking(employee, '改期重提', { startsAt: '2027-03-10T15:00' });
	await processBooking(supervisor, '批准预约');
	await api(action('批准预约'), 409, supervisor, 'POST');
	const approved = await api(one, 200, employee);
	assert.equal(approved[table.workflow.fieldId], '已批准');
	assert.equal(approved.people, 36);
	assert.deepEqual((await api(one + '/history', 200, employee)).map(item => item.action),
		['批准预约', '改期重提', '退回调整', '提交预约']);
	await api(path, 201, other, 'POST', { ...booking, room: '西园会议厅' });
	button('场地统计').click();
	await wait(() => find('.chart-entry'));
	assert.match(find('.site-chart').textContent, /东园报告厅/);
	assert.doesNotMatch(find('.site-chart').textContent, /西园会议厅/);
	assert.deepEqual(await api(path + '/count', 200, supervisor), { count: 1 });
	assert.deepEqual(await api(path + '/count', 200, west), { count: 1 });
}

test('园区服务从空白搭建到交付，角色接力办理同一笔预约', async t => {
	let design;
	await t.test('空白页面、表单、统计、访问控制与审批，设计包往返保留绑定', async t => {
		const editor = await buildPark(t);
		const initial = materialize(structuredClone(editor.draft()));
		design = parseDesign(JSON.parse(JSON.stringify(exportDesign(initial, []))));
		assert.deepEqual(design, initial);
		await preview(editor);
		assert.deepEqual(structuredClone(editor.draft()), initial.app);
	});
	// The editor window and its iframe are closed before allocating the application DOM.
	await t.test('运营发布活动、访客查详情、员工改期、主管审批和组织统计隔离', t => exercise(t, design));
});
