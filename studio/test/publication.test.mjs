/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaultPage, tablePageId, validateApplication } from '../out/application.js';
import { modelContext } from '../out/applicationAI.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { openApi } from '../out/openApi.js';
import { contentStudio } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { migrationPlan } from '../runtime/database.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

const path = '/api/articles';
const one = path + '/1';
const revisions = one + '/versions';
const input = { title: '新刊', body: '未公开正文', category: '山野', author: '小木' };

/** Start from a serialized design to exercise the same schema as the independent application. */
function journal(db, original = contentStudio()) {
	const { access } = original;
	const [office] = access.organizations;
	access.organizations.push({ ...office, id: 'branch', name: '分社' });
	access.roles.push({ id: 'reader', name: '订阅者', grants: [{ pageId: tablePageId('articles'), actions: ['view', 'export'] }] });
	office.roleIds.push('reader');
	const design = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(original), []))));
	const api = endpoint(db, design);
	const member = (name, role, org = office.id) => issueMember(db, access, name, org, access.roles[role].id);
	const editor = member('编辑甲', 1);
	const reviewer = member('审核人', 2);
	return {
		app: design.app, api, editor, reviewer, peer: member('编辑乙', 1), other: member('分社审核', 2, 'branch'), subscriber: member('读者', 3),
		decide: (token, version, action, params = {}, code = 200) => api(revisions, code, token, 'POST', { version, action, ...params })
	};
}

test('内容发布的角色配置经过校验，操作权限和版本记录不会随公开结构下发', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, app, editor, reviewer } = journal(db);
	const { paths, components } = openApi(app);
	assert.ok(paths['/api/articles/{id}/versions'].post.responses[409]);
	assert.deepEqual(components.schemas['Patch.articles'].required, ['$version']);
	assert.doesNotMatch(JSON.stringify(await api('/api/schema', 200)), /editorialRole|publication|RoleId/);
	assert.doesNotMatch(JSON.stringify(modelContext(app)), /authorRoleId|reviewerRoleId/);
	assert.equal((await api('/api/schema', 200, editor)).tables[0].editorialRole, 'author');
	assert.equal((await api('/api/schema', 200, reviewer)).tables[0].editorialRole, 'reviewer');
	app.access.roles[1].grants[1].scope = 'all';
	assert.throws(() => validateApplication(app), /本人/);
	app.access.roles[1].grants[1].scope = 'own';
	app.tables[0].publication.reviewerRoleId = app.tables[0].publication.authorRoleId;
	assert.throws(() => validateApplication(app), /分别指定/);
});

test('草稿在详情、搜索、计数、导出和聚合中均不可见，退回后编辑旧副本不能覆盖新稿', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, editor, peer, reviewer, other, subscriber, decide } = journal(db);
	await api(path, 201, editor, 'POST', input);
	await api(one, 404);
	await api(one, 404, peer);
	await api(revisions, 403);
	await api(revisions, 404, other);
	assert.deepEqual(await api(path + '?q=未公开', 200), []);
	assert.deepEqual(await api(path + '/aggregate?$group=category&$op=count', 200), []);
	assert.deepEqual(await api(path + '/export', 200, subscriber), []);
	assert.deepEqual(await api(path + '/count', 200), { count: 0 });
	await decide(editor, 1, 'submit');
	await decide(editor, 1, 'approve', {}, 403);
	await api(path + '?$select=$status', 403);
	await api(path + '?$status=pending', 403);
	const queue = await api(path + '?$status=pending&$select=title,$status', 200, reviewer);
	assert.equal(queue[0].$status, 'pending');
	assert.equal(queue[0].body, undefined);
	await decide(other, 1, 'approve', {}, 404);
	await api(one, 409, editor, 'PATCH', { $version: 1, title: '修改审批中稿件' });
	await decide(reviewer, 1, 'reject', { reason: '补充来源' });
	await api(one, 400, editor, 'PATCH', { title: '缺少版本' });
	await api(one, 200, editor, 'PATCH', { $version: 1, title: '第一期' });
	await api(one, 409, editor, 'PATCH', { $version: 1, title: '旧标签页' });
	const previous = await api(revisions + '?version=1', 200, editor);
	assert.equal(previous.record.title, input.title);
	assert.equal(previous.entries[1].reason, '补充来源');
	assert.equal(previous.entries.length, 2);
	await decide(editor, 2, 'submit');
	await decide(reviewer, 1, 'approve', {}, 409);
	await decide(reviewer, 2, 'approve');
	assert.equal((await api(one, 200)).title, '第一期');
	assert.equal((await api(path + '/export', 200, subscriber))[0].title, '第一期');
});

test('按生效时间切换公开版本，下线不回退到旧稿，迁移预检禁止移除保护或丢失作者归属', async t => {
	using db = new DatabaseSync(':memory:');
	const { api, editor, reviewer, decide, app } = journal(db);
	await api(path, 201, editor, 'POST', input);
	await decide(editor, 1, 'submit');
	await decide(reviewer, 1, 'approve');
	await api(one, 200, editor, 'PATCH', { $version: 1, title: '特刊' });
	await decide(editor, 2, 'submit');
	await decide(editor, 2, 'cancel');
	await decide(editor, 2, 'submit');
	await decide(reviewer, 2, 'approve', { publishAt: 1 }, 400);
	const publishAt = Date.now() + 60000;
	await decide(reviewer, 2, 'approve', { publishAt });
	assert.equal((await api(one + '?$live=1', 200, reviewer)).title, input.title);
	assert.equal((await api(one, 200, reviewer)).title, '特刊');
	assert.deepEqual(await api(path + '?title=特刊', 200), []);
	t.mock.method(Date, 'now', () => publishAt);
	assert.equal((await api(one, 200)).title, '特刊');
	await decide(reviewer, 2, 'unpublish');
	await api(one, 404);
	assert.equal((await api(revisions, 200, editor)).entries[1].status, 'withdrawn');
	const edited = structuredClone(app);
	delete edited.tables[0].publication;
	assert.match(migrationPlan(db, edited).blocked.join(''), /迁移稿件/);
	db.exec('DELETE FROM _wiggly_ownership');
	assert.match(migrationPlan(db, app).blocked.join(''), /作者归属/);
});

test('其他业务表不能通过关联或回填旁路读到草稿，公开版本的唯一键不能被挪用', async () => {
	using db = new DatabaseSync(':memory:');
	const app = contentStudio();
	app.tables[0].fields[0].unique = true;
	const index = {
		id: 'picks', name: '推荐', x: 440, y: 50, fields: [
			{ id: 'article', type: 'reference', reference: 'articles', label: '文章', required: true, unique: false },
			{ id: 'copy', type: 'text', label: '文案', required: true, unique: false }
		],
		form: { lookups: [{ field: 'article', tableId: 'articles', match: 'id', assign: [{ source: 'title', target: 'copy' }], checks: [] }] }
	};
	app.tables.push(index);
	app.pages.push(defaultPage(index));
	app.access.roles[1].grants.push({ pageId: tablePageId('picks'), actions: ['view', 'create'] });
	app.access.roles[0].grants.push({ pageId: tablePageId('picks'), actions: ['view'] });
	const { api, editor, reviewer, decide } = journal(db, app);
	await api(path, 201, editor, 'POST', input);
	await api('/api/picks', 422, editor, 'POST', { article: 1 });
	await decide(editor, 1, 'submit');
	await decide(reviewer, 1, 'approve');
	await api(one, 200, editor, 'PATCH', { $version: 1, title: '内部' });
	assert.equal((await api('/api/picks', 201, editor, 'POST', { article: 1 })).copy, input.title);
	await api(path, 201, editor, 'POST', input);
	await api(path + '/2/versions', 200, editor, 'POST', { version: 1, action: 'submit' });
	await api(path + '/2/versions', 409, reviewer, 'POST', { version: 1, action: 'approve' });
	await decide(reviewer, 2, 'unpublish');
	assert.equal((await api('/api/picks/1', 200)).article, null);
	assert.deepEqual(await api('/api/picks?article=1', 200), []);
});

test('生成的刊物从待审版本办理发布，退出审核账号后读者能打开正文', async t => {
	using db = new DatabaseSync(':memory:');
	const { api, editor, reviewer, decide } = journal(db);
	await api(path, 201, editor, 'POST', input);
	await decide(editor, 1, 'submit');
	const document = openApp(t, api);
	const button = name => [...document.querySelectorAll('button')].find(node => node.textContent === name);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	await wait(() => button('成员登录'));
	assert.doesNotMatch(document.body.textContent, /未公开正文|新刊/);
	button('成员登录').click();
	await wait(() => document.querySelector('[name=token]'));
	document.querySelector('[name=token]').value = reviewer;
	button('登录').click();
	await wait(() => document.querySelector('a[href="#/table:articles"]'));
	document.querySelector('a[href="#/table:articles"]').click();
	await wait(() => button('版本与发布'));
	button('版本与发布').click();
	await wait(() => button('通过并发布'));
	assert.equal(button('撤回审核'), undefined);
	button('通过并发布').click();
	await wait(() => document.querySelector('.publication-panel')?.textContent.includes('读者可见 V1'));
	document.querySelector('dialog [title="关闭"]').click();
	await wait(() => !document.querySelector('dialog'));
	button('退出登录').click();
	await wait(() => document.querySelector('button[data-detail]'));
	document.querySelector('button[data-detail]').click();
	await wait(() => document.querySelector('dialog dl')?.textContent.includes(input.body));
	assert.equal(document.querySelector('.publication-panel'), null);
});
