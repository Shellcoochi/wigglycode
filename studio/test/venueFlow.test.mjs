/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { venueBooking } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { migrate, migrationPlan } from '../runtime/database.mjs';
import { endpoint } from './http.mjs';

const path = '/api/bookings';
const one = path + '/1';
const step = one + '/transitions/';
const input = { staffNo: 'M001', purpose: '产品评审', people: 12, startsAt: '2027-04-05T10:00' };

/** Exercise the saved design, including actual directory and ownership rows in both offices. */
async function setup(database, options = {}) {
	const original = venueBooking();
	const [staff, manager, admin] = original.access.roles;
	if (options.wide) {
		staff.grants[0].scope = 'all';
		manager.grants[0].scope = 'all';
	}
	const design = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(original), []))));
	const { access } = design.app;
	const api = endpoint(database, design, options.validate);
	const [office, branch] = access.organizations;
	const member = (name, role, org = office) => issueMember(database, access, name, org.id, role.id);
	const operator = member('行政', admin);
	await api('/api/employees', 201, operator, 'POST', { staffNo: 'M001', department: '市场部', limit: 12 });
	await api('/api/employees', 201, member('分部行政', admin, branch), 'POST', { staffNo: 'B001', department: '分部', limit: 40 });
	return {
		api, app: design.app, operator, author: member('小李', staff), peer: member('同事', staff),
		reviewer: member('主管', manager), outsider: member('分部主管', manager, branch)
	};
}

test('回填和校验在保存与提交时重新核验，不能伪造部门、引用外部门名册或直接填场地', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, author, reviewer, operator } = await setup(database);
	const schema = await api('/api/schema', 200, author);
	assert.ok(schema.pages[0].fields.includes('department'));
	assert.equal(schema.pages[0].fields.includes('room'), false);
	assert.equal((await api('/api/schema', 200, reviewer)).tables[0].form, undefined);
	assert.deepEqual(await api('/forms.json', 200, reviewer), {});
	await api(path, 403, author, 'POST', { ...input, department: '技术部' });
	await api(path, 403, author, 'POST', { ...input, room: 'A01' });
	await api(path, 422, author, 'POST', { ...input, staffNo: 'B001' });
	await api(path, 422, author, 'POST', { ...input, people: 13 });
	assert.deepEqual(await api(path + '/count', 200, author), { count: 0 });
	const saved = await api(path, 201, author, 'POST', input);
	assert.equal(saved.department, '市场部');
	await api('/api/employees/1', 200, operator, 'PATCH', { limit: 8, department: '研发部' });
	await api(step + 'submit', 422, author, 'POST');
	assert.deepEqual(await api(one, 200, author), saved);
	assert.deepEqual(await api(one + '/history', 200, author), []);
	const edited = await api(one, 200, author, 'PATCH', { people: 8 });
	assert.equal(edited.department, '研发部');
	await api(step + 'submit', 200, author, 'POST');
	assert.equal((await api(one, 200, reviewer)).status, '待审批');
});

test('表范围放宽时仍按发起人和所属组织限制动作，退回仅能改时间，行政不能绕过流程', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, author, reviewer, outsider, peer, operator } = await setup(database, { wide: true });
	await api(path, 201, author, 'POST', input);
	const available = token => api(one + '/actions', 200, token);
	assert.deepEqual(await available(author), ['submit']);
	assert.deepEqual(await available(peer), []);
	await api(step + 'submit', 403, peer, 'POST');
	await api(step + 'submit', 200, author, 'POST');
	assert.deepEqual(await available(outsider), []);
	await api(step + 'approve', 403, outsider, 'POST');
	await api(step + 'return', 400, reviewer, 'POST', { fields: { reason: '  ' } });
	await api(step + 'return', 403, reviewer, 'POST', { fields: { reason: '改期', room: '三楼' } });
	await api(step + 'return', 200, reviewer, 'POST', { fields: { reason: '改期' } });
	await api(one, 409, author, 'PATCH', { purpose: '不可代改' });
	await api(step + 'resubmit', 403, author, 'POST', { fields: { people: 1 } });
	const next = await api(step + 'resubmit', 200, author, 'POST', { fields: { startsAt: '2027-04-06T15:00' } });
	assert.equal(next.people, input.people);
	assert.equal(next.startsAt, '2027-04-06T15:00');
	await api(step + 'approve', 200, reviewer, 'POST');
	await api(one, 403, operator, 'PATCH', { room: '三楼' });
	await api(step + 'assign', 400, operator, 'POST');
	await api(step + 'assign', 200, operator, 'POST', { fields: { room: '三楼' } });
	await api(step + 'assign', 409, operator, 'POST', { fields: { room: '四楼' } });
	assert.deepEqual(await available(operator), []);
	const log = await api(one + '/history', 200, author);
	assert.equal(log.length, 5);
	assert.deepEqual(log[0].changes, { room: '三楼' });
});

test('自定义校验或审计写入失败时撤销节点填值和状态，重试只留痕一次并按当前权限返回', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, author, reviewer, operator, app } = await setup(database, {
		validate: change => change.operation === 'transition' && change.record.room === '停用' ? '选择其他场地' : undefined
	});
	await api(path, 201, author, 'POST', input);
	await api(step + 'submit', 200, author, 'POST');
	await api(step + 'approve', 200, reviewer, 'POST');
	const assign = (room, status) => api(step + 'assign', status, operator, 'POST', { fields: { room } });
	await assign('停用', 422);
	database.exec("CREATE TRIGGER rejectFields BEFORE INSERT ON _wiggly_history_fields BEGIN SELECT RAISE(ABORT, '审计写入失败'); END");
	const saved = console.error;
	const reports = [];
	try {
		console.error = error => reports.push(error.message);
		await assign('会议室', 500);
	} finally {
		console.error = saved;
	}
	assert.deepEqual(reports, ['审计写入失败']);
	assert.equal((await api(one, 200, author)).status, '待分配');
	assert.equal((await api(one, 200, author)).room, null);
	assert.equal((await api(one + '/history', 200, author)).length, 2);
	database.exec('DROP TRIGGER rejectFields');
	await assign('会议室', 200);
	const grant = app.access.roles[0].grants[0];
	grant.readFields = app.tables[0].fields.map(field => field.id).filter(id => id !== 'room');
	const history = await api(one + '/history', 200, author);
	assert.equal(history.length, 3);
	assert.equal(history[0].changes, undefined);
	assert.equal((await api(one + '/history', 200, operator))[0].changes.room, '会议室');
});

test('提交后绑定流程版本，布局变化允许升级，办理中的权限或节点变化须显式迁移', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, app, author, reviewer, operator } = await setup(database);
	await api(path, 201, author, 'POST', input);
	await api(step + 'submit', 200, author, 'POST');
	const edited = structuredClone(app);
	edited.pages[0].title = '活动场地';
	assert.deepEqual(migrationPlan(database, edited), { blocked: [], sql: [] });
	const flow = edited.tables[0].workflow;
	flow.transitions[2].name = '再次提交';
	assert.match(migrationPlan(database, edited).blocked[0], /办理中/);
	assert.throws(() => migrate(database, edited), /办理中/);
	await api(step + 'approve', 200, reviewer, 'POST');
	await api(step + 'assign', 200, operator, 'POST', { fields: { room: '一楼' } });
	assert.deepEqual(migrationPlan(database, edited).blocked, []);
	flow.transitions.push({ ...flow.transitions[0], id: 'reopen', from: '已分配' });
	assert.match(migrationPlan(database, edited).blocked[0], /重新打开/);
});
