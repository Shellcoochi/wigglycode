/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { issueMember, revokeMember } from '../runtime/access.mjs';
import { migrate, migrationPlan } from '../runtime/database.mjs';
import { projectForms, projectSchema } from '../runtime/projection.mjs';
import { endpoint } from './http.mjs';

const require = createRequire(import.meta.url);
const { customerApp, tablePageId, validateApplication } = require('../out/application.js');
const { materialize } = require('../out/forms.js');
const { blankSitePage, collectionBlock, siteBlock } = require('../out/site.js');

function design() {
	const app = customerApp();
	const home = blankSitePage('首页');
	const hidden = blankSitePage('内部说明');
	const group = siteBlock('group');
	group.children.push(siteBlock('button', hidden.meta.id), collectionBlock('cards', app.tables[1]), collectionBlock('metric', app.tables[0]));
	home.components[0].children.push(group);
	app.site = { pages: [home, hidden], accent: '#123456', footer: '客户服务' };
	const viewHome = { pageId: home.meta.id, actions: ['view'] };
	const customers = tablePageId('customers');
	app.access = {
		roles: [
			{ id: 'visitor', name: '访客', grants: [viewHome] },
			{ id: 'editor', name: '编辑', grants: [viewHome, { pageId: customers, actions: ['view', 'create', 'update'] }] },
			{ id: 'reviewer', name: '审核', grants: [
				{ pageId: customers, actions: ['view', 'disable'] },
				{ pageId: tablePageId('followups'), actions: ['view'] }
			] },
			{ id: 'pending', name: '待授权', grants: [] }
		],
		organizations: [
			{ id: 'sales', name: '销售部', roleIds: ['editor', 'reviewer', 'pending'] },
			{ id: 'external', name: '外部', roleIds: ['visitor'] }
		]
	};
	return materialize(app);
}

test('角色、组织和授权须引用有效的页面和操作，设计文件不能夹带令牌', () => {
	const { app } = design();
	function invalid(change, error) {
		const copy = structuredClone(app);
		change(copy.access);
		assert.throws(() => validateApplication(copy), error);
	}
	invalid(policy => policy.roles[0].token = 'secret');
	invalid(policy => policy.publicRoleId = 'missing', /不存在的角色/);
	invalid(policy => policy.publicRoleId = 'editor', /公开角色仅支持查看/);
	invalid(policy => policy.roles[1].id = 'VISITOR', /重复/);
	invalid(policy => policy.organizations[0].roleIds.push('missing'), /不存在的角色/);
	invalid(policy => policy.roles[0].grants[0].pageId = 'missing', /不存在的页面/);
	invalid(policy => policy.roles[0].grants[0].actions.push('create'), /网站页面/);
	invalid(policy => policy.roles[1].grants[1].actions = ['update'], /先授权查看/);
	invalid(policy => policy.roles[2].grants[1].actions.push('disable'), /不能授权停用/);
	invalid(policy => policy.roles[2].grants.shift(), /先授权查看客户/);
});

test('访客仅能读取公开角色的页面与表，失效令牌和权限不足的成员不能降级为访客', async () => {
	using database = new DatabaseSync(':memory:');
	const project = design();
	const { access } = project.app;
	access.publicRoleId = 'visitor';
	access.organizations.pop();
	access.roles[0].grants.push({ pageId: tablePageId('customers'), actions: ['view'] });
	validateApplication(project.app);
	const api = endpoint(database, project);
	assert.deepEqual(await api('/auth/session', 200), { required: true, guest: true, grants: access.roles[0].grants });
	const home = await api('/api/schema', 200);
	assert.equal(home.site.pages.length, 1);
	assert.deepEqual(home.tables.map(table => table.id), ['customers']);
	assert.deepEqual(await api('/forms.json', 200), {});
	await api('/api/customers', 200);
	await api('/api/followups', 403);
	await api('/api/customers', 403, undefined, 'POST', {});
	await api('/api/customers/1', 403, undefined, 'PATCH', {});
	await api('/api/customers/1/disable', 403, undefined, 'POST');
	const token = issueMember(database, access, '新人', 'sales', 'pending');
	await api('/api/schema', 403, token);
	revokeMember(database, '新人');
	await api('/auth/session', 401, token);
	await api('/forms.json', 401, token);
	await api('/api/customers', 401, token);
	access.publicRoleId = 'editor';
	await api('/api/customers', 401);
	access.publicRoleId = 'pending';
	assert.deepEqual(await api('/auth/session', 200), { required: true });
	await api('/api/schema', 401);
});

test('仅凭部署库令牌登录，组织限角色，重发、撤销与设计变更即时生效', async () => {
	using database = new DatabaseSync(':memory:');
	const project = design();
	const api = endpoint(database, project);
	const { access } = project.app;
	assert.throws(() => issueMember(database, access, '小李', 'external', 'editor'), /未分配/);
	const first = issueMember(database, access, '小李', 'sales', 'editor');
	assert.notEqual(database.prepare('SELECT tokenHash FROM _wiggly_members').get().tokenHash, first);
	assert.deepEqual(await api('/auth/session', 200), { required: true });
	assert.deepEqual(await api('/health', 200, 'invalid'), { ok: true, version: '1' });
	await api('/auth/session', 401, 'invalid');
	for (const path of ['/api/schema', '/forms.json', '/api/customers', '/api/customers/1']) {
		await api(path + '?role=editor&organization=sales', 401);
	}
	const token = issueMember(database, access, '小李', 'sales', 'editor');
	await api('/auth/session', 401, first);
	migrate(database, project.app);
	assert.deepEqual(await api('/auth/session', 200, token), {
		required: true, member: { name: '小李', organization: '销售部', role: '编辑' }, grants: access.roles[1].grants
	});
	access.organizations[0].roleIds = ['reviewer'];
	await api('/api/schema', 401, token);
	revokeMember(database, '小李');
	access.organizations[0].roleIds.push('editor');
	await api('/api/schema', 401, token);
});

test('页面、表单、嵌套链接与数据区块按角色裁剪，拒绝隐藏表的列表、详情及写入', async () => {
	using database = new DatabaseSync(':memory:');
	const project = design();
	project.app.site.header = { brand: '体验中心', sticky: true };
	const hiddenLink = siteBlock('button', tablePageId('followups'));
	project.forms.customers.components[0].children.push(hiddenLink);
	const api = endpoint(database, project);
	const { access } = project.app;
	const visitor = issueMember(database, access, '访客', 'external', 'visitor');
	const editor = issueMember(database, access, '编辑', 'sales', 'editor');
	const pending = issueMember(database, access, '新人', 'sales', 'pending');
	const reviewer = issueMember(database, access, '审核', 'sales', 'reviewer');
	for (const path of ['/api/schema', '/forms.json', '/api/customers']) {
		await api(path, 403, pending);
	}
	const home = await api('/api/schema', 200, visitor);
	assert.deepEqual(home.site.header, project.app.site.header);
	assert.doesNotMatch(JSON.stringify(home), /内部说明/);
	assert.deepEqual(home.site.pages[0].components[0].children[0].children, []);
	assert.deepEqual(home.tables, []);
	assert.deepEqual(await api('/forms.json', 200, visitor), {});
	const schema = await api('/api/schema', 200, editor);
	assert.ok(!Object.hasOwn(schema, 'access'));
	assert.deepEqual(schema.tables.map(table => table.id), ['customers']);
	assert.deepEqual(schema.pages.map(page => page.tableId), ['customers']);
	assert.deepEqual(schema.rules, []);
	assert.equal(schema.site.pages.length, 1);
	assert.deepEqual(schema.site.pages[0].components[0].children[0].children.map(node => node.props['data-collection']), ['customers']);
	const forms = await api('/forms.json', 200, editor);
	// Studio has only the design-time policy. Its schema and forms must match the authenticated response.
	const role = access.roles[1];
	const selected = { roleId: role.id, grants: role.grants, member: true };
	assert.deepEqual(JSON.parse(JSON.stringify(projectSchema(project.app, selected))), schema);
	assert.deepEqual(JSON.parse(JSON.stringify(projectForms(project.forms, selected, project.app))), forms);
	assert.deepEqual(Object.keys(forms), ['customers']);
	assert.ok(!forms.customers.components[0].children.some(node => node.id === hiddenLink.id));
	assert.deepEqual(await api('/forms.json', 200, reviewer), {});
	const editorGrants = access.roles[1].grants;
	editorGrants.push({ pageId: tablePageId('followups'), actions: ['view'] });
	assert.ok(!(await api('/forms.json', 200, editor)).customers.components[0].children.some(node => node.id === hiddenLink.id));
	editorGrants.at(-1).actions.push('open');
	assert.deepEqual((await api('/forms.json', 200, editor)).customers.components[0].children.at(-1), hiddenLink);
	editorGrants.pop();
	await api('/api/followups?customerId=1', 403, editor);
	await api('/api/followups/1', 403, editor);
	await api('/api/followups', 403, editor, 'POST', {});
	await api('/api/followups/1', 403, editor, 'PATCH', {});
	await api('/api/customers/favorites', 404, editor);
	await api('/api/customers/favorites', 404, editor, 'POST', { productId: 1, favorite: true });
	assert.equal((await api('/api/schema', 200, reviewer)).site, undefined);
	access.roles[2].grants.shift();
	await api('/api/followups', 403, reviewer);
});

test('新增、编辑与停用独立授权，状态字段不得绕开停用操作', async () => {
	using database = new DatabaseSync(':memory:');
	const project = design();
	const api = endpoint(database, project);
	const { access } = project.app;
	const editor = issueMember(database, access, '编辑', 'sales', 'editor');
	const reviewer = issueMember(database, access, '审核', 'sales', 'reviewer');
	const input = { code: 'A1', name: '春风' };
	await api('/api/customers', 401, undefined, 'POST', input);
	await api('/api/customers', 403, reviewer, 'POST', input);
	await api('/api/customers', 403, editor, 'POST', { ...input, active: false });
	const created = await api('/api/customers', 201, editor, 'POST', input);
	assert.deepEqual(await api('/api/customers', 200, reviewer), [created]);
	await api('/api/customers/1', 403, reviewer, 'PATCH', { name: '修改' });
	await api('/api/customers/1', 403, editor, 'PATCH', { active: false });
	await api('/api/customers/1/disable', 403, editor, 'POST');
	const changed = await api('/api/customers/1', 200, editor, 'PATCH', { name: '新名称' });
	assert.equal(changed.active, true);
	assert.equal(changed.name, '新名称');
	await api('/api/customers/1/disable', 200, reviewer, 'POST');
	assert.equal((await api('/api/customers/1', 200, editor)).active, false);
});

test('未启用权限的门户无需令牌，已有数据库只新增成员表并保留记录', async () => {
	using database = new DatabaseSync(':memory:');
	const project = design();
	const { access } = project.app;
	delete project.app.access;
	const api = endpoint(database, project);
	assert.deepEqual(await api('/auth/session', 200), { required: false });
	assert.deepEqual(await api('/api/schema', 200), project.app);
	assert.deepEqual(await api('/forms.json', 200), project.forms);
	const created = await api('/api/customers', 201, undefined, 'POST', { code: 'A1', name: '春风', active: false });
	project.app.access = access;
	assert.equal(migrationPlan(database, project.app).sql.length, 2);
	migrate(database, project.app);
	const token = issueMember(database, access, '编辑', 'sales', 'editor');
	assert.deepEqual(await api('/api/customers/1', 200, token), created);
	assert.deepEqual(migrationPlan(database, project.app), { sql: [], blocked: [] });
});
