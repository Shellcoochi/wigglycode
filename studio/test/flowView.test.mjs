/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { build } from 'esbuild';
import { customerApp } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { venueBooking } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

/** Keep the emitted application in a single DOM and switch identities through the login form. */
function bookingView(t, send) {
	const document = openApp(t, send);
	const find = selector => document.querySelector(selector);
	const button = name => [...document.querySelectorAll('button')].find(item => item.textContent === name);
	const input = name => find('dialog [name="' + name + '"]');
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	async function login(token) {
		if (button('退出登录')) { button('退出登录').click(); }
		await wait(() => find('input[name="token"]'));
		find('input[name="token"]').value = token;
		button('登录').click();
		await wait(() => find('.records footer') || find('.records .empty h3'));
	}
	return { document, find, button, input, wait, login };
}

test('失焦回填不会被迟到响应覆盖，跨表校验保留当前输入，保存后跳至本条详情', async t => {
	using database = new DatabaseSync(':memory:');
	const app = venueBooking();
	const api = endpoint(database, materialize(app));
	const [office] = app.access.organizations;
	const [staff, , admin] = app.access.roles;
	const employee = issueMember(database, app.access, '小叶', office.id, staff.id);
	const operator = issueMember(database, app.access, '小王', office.id, admin.id);
	for (const record of [
		{ staffNo: 'A1', department: '工程部', limit: 20 },
		{ staffNo: 'A2', department: '设计部', limit: 8 }
	]) { await api('/api/employees', 201, operator, 'POST', record); }
	const slow = Promise.withResolvers();
	const lookups = [];
	const writes = [];
	const { document, find, login, wait, button, input } = bookingView(t, async (path, status, token, method, record) => {
		if (path.startsWith('/api/employees?')) {
			const params = new URL(path, 'https://offline.invalid').searchParams;
			lookups.push(params);
			if (params.get('staffNo') === 'A1') { await slow.promise; }
		}
		if (path === '/api/bookings' && method === 'POST') { writes.push(record); }
		return api(path, status, token, method, record);
	});
	await login(employee);
	button('新增场地申请').click();
	await wait(() => input('staffNo'));
	const key = input('staffNo');
	assert.equal(input('department').readOnly, true);
	assert.equal(input('reason'), null);
	assert.equal(input('room'), null);
	key.focus();
	key.value = 'A1';
	assert.equal(lookups.length, 0);
	key.blur();
	await wait(() => lookups.length === 1);
	assert.equal(lookups[0].get('$select'), 'department,limit');
	key.focus();
	key.value = 'A2';
	key.blur();
	await wait(() => input('department').value === '设计部');
	slow.resolve();
	input('purpose').value = '新品发布会';
	input('people').value = '9';
	input('startsAt').value = '2027-04-05T09:00';
	const submit = () => find('dialog button[type="submit"]').click();
	submit();
	await wait(() => find('dialog [role="alert"]')?.textContent.includes('人数超出'));
	assert.equal(writes.length, 0);
	assert.equal(document.activeElement, input('people'));
	assert.equal(input('purpose').value, '新品发布会');
	assert.equal(input('department').value, '设计部');
	input('people').value = '8';
	submit();
	await wait(() => button('提交审批'));
	assert.equal(writes.length, 1);
	assert.equal(Object.hasOwn(writes[0], 'department'), false);
	assert.match(find('dialog dl').textContent, /设计部/);
	button('提交审批').click();
	await wait(() => button('确认提交审批'));
	button('确认提交审批').click();
	await wait(() => find('dialog .timeline strong')?.textContent === '提交审批');
	assert.equal(button('编辑'), undefined);
});

test('主管退回后仅发起人能修改时间，行政分配失败可重试且审计只出现一次', async t => {
	using database = new DatabaseSync(':memory:');
	const app = venueBooking();
	const api = endpoint(database, materialize(app));
	const [office] = app.access.organizations;
	const [staff, manager, admin] = app.access.roles.map(role => issueMember(database, app.access, role.name, office.id, role.id));
	await api('/api/employees', 201, admin, 'POST', { staffNo: 'K1', department: '设计部', limit: 15 });
	await api('/api/bookings', 201, staff, 'POST', { staffNo: 'K1', purpose: '发布会', people: 8, startsAt: '2027-04-05T09:00' });
	const path = '/api/bookings/1/transitions/';
	await api(path + 'submit', 200, staff, 'POST');
	let fail = true;
	const sent = [];
	const { find, login, wait, button, input } = bookingView(t, (url, status, token, method, body) => {
		if (url.startsWith(path)) {
			sent.push(body);
			if (url === path + 'assign' && fail) {
				fail = false;
				throw new Error('场地暂不可用');
			}
		}
		return api(url, status, token, method, body);
	});
	async function start(token, action) {
		await login(token);
		assert.equal(button(action), undefined);
		button('详情').click();
		await wait(() => button(action));
		button(action).click();
		await wait(() => button('确认' + action));
	}
	async function finish(action) {
		button('确认' + action).click();
		await wait(() => find('dialog .timeline strong')?.textContent === action);
		find('dialog button[title="关闭"]').click();
		await wait(() => !find('dialog'));
	}
	await start(manager, '退回');
	assert.equal(input('reason').required, true);
	assert.equal(input('room'), null);
	input('reason').value = '请改为下午';
	await finish('退回');
	assert.deepEqual(sent[0], { fields: { reason: '请改为下午' } });
	await start(staff, '调整时间并重提');
	assert.match(find('.timeline').textContent, /请改为下午/);
	assert.equal(input('people'), null);
	input('startsAt').value = '2027-04-05T14:00';
	await finish('调整时间并重提');
	assert.deepEqual(sent[1], { fields: { startsAt: '2027-04-05T14:00' } });
	await start(manager, '通过');
	await finish('通过');
	await start(admin, '分配场地');
	input('room').value = '西楼 302';
	button('确认分配场地').click();
	await wait(() => find('dialog [role="alert"]')?.textContent === '场地暂不可用');
	assert.equal(input('room').value, '西楼 302');
	assert.equal((await api('/api/bookings/1', 200, staff)).status, '待分配');
	await finish('分配场地');
	const history = await api('/api/bookings/1/history', 200, staff);
	assert.equal(history.length, 5);
	assert.deepEqual(history[0].changes, { room: '西楼 302' });
});

test('关联选择即时回填，连续新增清空当前表单并始终复用一个弹窗', async t => {
	using database = new DatabaseSync(':memory:');
	const app = customerApp();
	const [, followups] = app.tables;
	followups.fields.find(field => field.id === 'owner').label = '客户电话';
	followups.form = {
		lookups: [{
			field: 'customerId', tableId: 'customers', match: 'id',
			assign: [{ source: 'phone', target: 'owner' }], checks: []
		}],
		success: { action: 'again' }
	};
	const api = endpoint(database, materialize(app));
	const customer = await api('/api/customers', 201, undefined, 'POST', { code: 'C1', name: '山岚', phone: '12345' });
	const { document, button, wait, input, find } = bookingView(t, api);
	await wait(() => button('跟进记录'));
	button('跟进记录').click();
	await wait(() => button('新增跟进记录'));
	button('新增跟进记录').click();
	await wait(() => input('customerId'));
	for (const content of ['来电', '回访']) {
		const picker = input('customerId');
		picker.value = String(customer.id);
		picker.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
		await wait(() => input('owner').value === '12345');
		input('content').value = content;
		find('dialog button[type="submit"]').click();
		await wait(() => input('customerId') && input('customerId') !== picker);
		assert.equal(input('content').value, '');
		assert.equal(input('owner').value, '');
		assert.equal(document.querySelectorAll('dialog[open]').length, 1);
	}
	const rows = await api('/api/followups', 200);
	assert.deepEqual(rows.map(row => [row.content, row.owner]), [['回访', '12345'], ['来电', '12345']]);
});

test('预览按真实名册重算回填，校验失败不改状态和历史，节点专属字段仅在对应操作可填', async () => {
	const { outputFiles } = await build({
		stdin: {
			contents: `export { previewRecords } from '../webview-ui/src/applicationRecords';`,
			resolveDir: import.meta.dirname
		},
		bundle: true, platform: 'node', format: 'esm', jsx: 'automatic', write: false
	});
	const { previewRecords } = await import(
		`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
	);
	const app = venueBooking();
	const [table, directory] = app.tables;
	const records = previewRecords(app);
	const staffNo = (await records.detail(directory, 1)).staffNo;
	const create = { table, action: 'create' };
	const values = { staffNo, purpose: '分享会', people: 8, startsAt: '2027-04-05T09:00' };
	await assert.rejects(records.write(create, { ...values, room: '会客厅' }), /节点/);
	await assert.rejects(records.write(create, { ...values, department: '销售部' }), /回填/);
	const row = await records.write(create, values);
	assert.equal(row.department, (await records.detail(directory, 1)).department);
	await records.write({ table: directory, action: 'update', id: 1 }, { limit: 5 });
	await assert.rejects(records.transition(table, row.id, 'submit'), /人数超出/);
	assert.equal((await records.detail(table, row.id)).status, '草稿');
	assert.deepEqual(await records.history(table, row.id), []);
	await records.write({ table, action: 'update', id: row.id }, { people: 4 });
	await records.transition(table, row.id, 'submit');
	await assert.rejects(records.transition(table, row.id, 'return'), /原因/);
	await records.transition(table, row.id, 'return', { reason: '时间冲突' });
	await assert.rejects(records.transition(table, row.id, 'resubmit', { people: 19 }), /只能填写/);
	await records.transition(table, row.id, 'resubmit', { startsAt: '2027-04-05T14:00' });
	await records.transition(table, row.id, 'approve');
	await records.transition(table, row.id, 'assign', { room: '南楼 302' });
	assert.equal((await records.detail(table, row.id)).room, '南楼 302');
	assert.deepEqual((await records.history(table, row.id))[0].changes, { room: '南楼 302' });
});
