/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { authenticate, authorizeWorkflow, issueMember } from '../runtime/access.mjs';
import { migrate, migrationPlan, transition } from '../runtime/database.mjs';
import { endpoint } from './http.mjs';

const require = createRequire(import.meta.url);
const { materialize } = require('../out/forms.js');
const { expenseApproval } = require('../out/starters.js');
const input = { applicant: '小李', purpose: '差旅', amount: 300 };
const path = '/api/expenses/1';
const action = path + '/transitions/';
const log = path + '/history';

/** The starter's random IDs must resolve through the deployment policy, never through display names. */
function project(database, app = expenseApproval(), validate) {
	const design = materialize(app);
	const api = endpoint(database, design, validate);
	const { access } = design.app;
	const organization = access.organizations[0].id;
	const author = issueMember(database, access, '小李', organization, access.roles[0].id);
	const reviewer = issueMember(database, access, '小王', organization, access.roles[1].id);
	return { api, author, reviewer, app: design.app };
}

test('报销模板按角色提交、退回、重提与通过，状态不能直接写入且操作不能重复', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, author, reviewer, app } = project(database);
	const actions = async token => (await api('/api/schema', 200, token)).tables[0].workflow.transitions.map(step => step.id);
	assert.deepEqual(await actions(author), ['submit']);
	assert.deepEqual(await actions(reviewer), ['approve', 'return']);
	await api('/api/expenses', 403, author, 'POST', { ...input, status: '已通过' });
	const created = await api('/api/expenses', 201, author, 'POST', input);
	assert.equal(created.status, '草稿');
	assert.deepEqual(await api(log, 200, author), []);
	await api(path, 403, author, 'PATCH', { status: '已通过' });
	await api(path, 403, reviewer, 'PATCH', { amount: 0 });
	await api(action + 'approve', 401, undefined, 'POST');
	await api(action + 'approve', 403, author, 'POST', { roleId: app.access.roles[1].id });
	await api(action + 'approve', 409, reviewer, 'POST');
	await api(action + 'submit', 400, author, 'POST', { amount: 0, status: '已通过' });
	const submitted = await api(action + 'submit', 200, author, 'POST');
	assert.deepEqual(submitted, { ...created, status: '待审批' });
	await api(action + 'submit', 409, author, 'POST');
	await api(path, 409, author, 'PATCH', { amount: 200 });
	assert.equal((await api(action + 'return', 200, reviewer, 'POST')).status, '草稿');
	await api(path, 200, author, 'PATCH', { amount: 200 });
	await api(action + 'submit', 200, author, 'POST');
	const final = await api(action + 'approve', 200, reviewer, 'POST');
	assert.deepEqual(final, { ...created, amount: 200, status: '已通过' });
	await api(action + 'approve', 409, reviewer, 'POST');
	await api(path, 409, author, 'PATCH', { amount: 300 });
	app.access.roles[1].name = '新负责人';
	const history = await api(log, 200, author);
	assert.deepEqual(history.map(row => row.action), ['通过', '提交审批', '退回', '提交审批']);
	const { createdAt, ...decision } = history[0];
	assert.equal(new Date(createdAt).toISOString(), createdAt);
	assert.deepEqual(decision, { id: 4, member: '小王', organization: '公司', role: '负责人', action: '通过', from: '待审批', to: '已通过' });
	assert.deepEqual(migrationPlan(database, app), { sql: [], blocked: [] });
});

test('历史记录按表和记录隔离，公开查看权不授予审批或查阅历史的权限', async () => {
	using database = new DatabaseSync(':memory:');
	const app = expenseApproval();
	app.tables.push({ ...app.tables[0], id: 'travel', name: '出差申请' });
	app.pages.push({ ...app.pages[0], tableId: 'travel' });
	for (const role of app.access.roles) {
		role.grants.push({ ...role.grants[0], pageId: 'table:travel' });
	}
	app.access.roles.push({ id: 'visitor', name: '访客', grants: [{ pageId: 'table:expenses', actions: ['view'] }] });
	app.access.publicRoleId = 'visitor';
	const { api, author, reviewer } = project(database, app);
	await api('/api/expenses', 201, author, 'POST', input);
	await api('/api/expenses', 201, author, 'POST', input);
	await api('/api/travel', 201, author, 'POST', input);
	await api(action + 'submit', 200, author, 'POST');
	assert.equal((await api(log, 200, reviewer)).length, 1);
	assert.deepEqual(await api('/api/expenses/2/history', 200, reviewer), []);
	assert.deepEqual(await api('/api/travel/1/history', 200, reviewer), []);
	await api('/api/expenses/3/history', 404, reviewer);
	assert.deepEqual((await api('/api/schema', 200)).tables[0].workflow.transitions, []);
	await api(path, 200);
	await api(log, 403);
	await api(action + 'approve', 403, undefined, 'POST');
});

test('停用仅限草稿，已停用的记录不可提交', async () => {
	using database = new DatabaseSync(':memory:');
	const app = expenseApproval();
	app.tables[0].fields.push({ id: 'active', label: '启用', type: 'boolean', required: true, unique: false });
	app.tables[0].activeFieldId = 'active';
	app.access.roles[0].grants[0].actions.push('disable');
	const { api, author } = project(database, app);
	await api('/api/expenses', 201, author, 'POST', input);
	await api('/api/expenses', 201, author, 'POST', input);
	await api(action + 'submit', 200, author, 'POST');
	await api(path + '/disable', 409, author, 'POST');
	await api('/api/expenses/2/disable', 200, author, 'POST');
	await api('/api/expenses/2/transitions/submit', 409, author, 'POST');
});

test('自定义校验和历史写入失败时，流程状态及留痕共同回滚', async () => {
	using database = new DatabaseSync(':memory:');
	let change;
	const { api, author, app } = project(database, expenseApproval(), item => {
		if (item.operation === 'transition') {
			change = item;
			return '请先附票据';
		}
	});
	await api('/api/expenses', 201, author, 'POST', input);
	assert.equal((await api(action + 'submit', 422, author, 'POST')).error, '请先附票据');
	assert.equal(change.transition.id, 'submit');
	assert.equal(change.member.name, '小李');
	assert.equal(change.previous.status, '草稿');
	assert.equal(change.record.status, '待审批');
	assert.equal((await api(path, 200, author)).status, '草稿');
	assert.deepEqual(await api(log, 200, author), []);
	const session = authenticate(database, app, 'Bearer ' + author);
	const table = app.tables[0];
	const step = authorizeWorkflow(session, table, 'submit');
	database.exec("CREATE TRIGGER rejectHistory BEFORE INSERT ON _wiggly_history BEGIN SELECT RAISE(ABORT, '记录失败'); END");
	assert.throws(() => transition(database, app, table, 1, step, session, () => undefined), /记录失败/);
	assert.equal((await api(path, 200, author)).status, '草稿');
	assert.deepEqual(await api(log, 200, author), []);
});

test('升级仅填充缺失状态，已有未知状态阻断整批迁移', () => {
	using database = new DatabaseSync(':memory:');
	const app = expenseApproval();
	const previous = structuredClone(app);
	delete previous.tables[0].workflow;
	previous.tables[0].fields = previous.tables[0].fields.filter(field => field.id !== 'status');
	migrate(database, previous);
	database.exec("INSERT INTO expenses (applicant, purpose, amount) VALUES ('小李', '差旅', 300)");
	const flow = app.tables[0].workflow;
	flow.initial = flow.transitions[0].from = flow.transitions[2].to = "申请人'草稿";
	migrate(database, app);
	const status = () => database.prepare('SELECT status FROM expenses').get().status;
	assert.equal(status(), flow.initial);
	database.exec("UPDATE expenses SET status = '历史状态'");
	assert.match(migrationPlan(database, app).blocked[0], /请先迁移/);
	assert.throws(() => migrate(database, app), /请先迁移/);
	assert.equal(status(), '历史状态');
	database.exec('UPDATE expenses SET status = NULL');
	migrate(database, app);
	assert.equal(status(), flow.initial);
	assert.deepEqual(migrationPlan(database, app), { sql: [], blocked: [] });
});
