/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { customerApp, defaultPage, emptyApp, tablePageId, validateApplication } from '../out/application.js';
import { blankSitePage, cardPage, recordFormButton } from '../out/site.js';
import { expenseApproval, storefront } from '../out/starters.js';
import { setupEditor } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act, useState } from 'react';
			import { createRoot } from 'react-dom/client';
			import { AccessPanel } from './webview-ui/src/studio/AccessPanel';
			import { Workflows } from './webview-ui/src/studio/Workflow';
			const root = createRoot(document.getElementById('root'));
			window.simulate = action => act(async () => action());
			window.design = (initial, workflow) => {
				function Editor() {
					const [app, update] = useState(initial);
					const save = next => { window.draft = next; update(next); };
					return workflow ? <Workflows scopeRef={{}} app={app} update={save} /> : <AccessPanel app={app} update={save} />;
				}
				return window.simulate(() => root.render(<Editor />));
			};
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

/** Both roles start without rights, so each added grant must originate in the panel. */
function design() {
	return validateApplication({
		...customerApp(), site: { pages: [blankSitePage('首页', 'home')], accent: '#136e65', footer: '' },
		access: {
			publicRoleId: 'guest',
			roles: [{ id: 'staff', name: '销售', grants: [] }, { id: 'guest', name: '访客', grants: [] }],
			organizations: [{ id: 'head', name: '总部', roleIds: ['staff'] }, { id: 'child', name: '分部', roleIds: ['staff'] }]
		}
	});
}

/** Mount the policy editors in memory. No desktop process or development server is used. */
async function fixture(t, app = design(), workflow = false) {
	const editor = setupEditor(t, {}, bundle, '');
	const { find, window } = editor;
	await window.design(app, workflow);
	const field = label => find('[aria-label="' + label + '"]');
	const toggle = label => window.simulate(() => field(label).click());
	const policy = () => structuredClone(window.draft.access);
	return { ...editor, field, toggle, policy };
}

/** A legacy guest has implicit read access. The reviewer can see status but not the phone column. */
async function startWorkflow(t) {
	const app = design();
	const pageId = tablePageId('customers');
	const [staff, guest] = app.access.roles;
	staff.grants = [{ pageId, actions: ['view', 'update'], writeFields: ['name', 'phone'] }];
	guest.grants = [{ pageId, actions: ['view'] }];
	app.access.roles.push({ id: 'reviewer', name: '审核人', grants: [{ pageId, actions: ['view'], readFields: ['code', 'active'] }] });
	const editor = await fixture(t, app, true);
	const { click, edit, find, window } = editor;
	await click('创建流程');
	await edit(find('[placeholder="如 提交审批"]'), '提交审批');
	await edit(find('[placeholder="如 待审批"]'), '待审批');
	const confirm = () => window.simulate(() => find('dialog button[type="submit"]').click());
	return { ...editor, confirm };
}

test('从空白应用显式分配组织，成员令牌沿用所选组织，撤销分配不影响访客', async t => {
	const { click, edit, choose, toggle, policy, find, field, window } = await fixture(t, emptyApp());
	await click('启用访问控制');
	const guest = policy().roles[0];
	await choose(find('.access-guest [role=combobox]'), guest.id);
	await toggle('默认组织 · 分配角色');
	assert.match(find('.role-organizations').textContent, /未登录访客无需加入组织/);
	assert.doesNotMatch(find('.role-organizations').textContent, /无法签发/);

	await click('组织管理');
	await click('新增组织');
	await edit(find('dialog input'), '运营部');
	await click('确定');
	await click('默认组织');
	await click('角色权限');
	await click('新增角色');
	await edit(find('dialog input'), '主管');
	await click('确定');
	const manager = policy().roles[1];
	assert.equal((field('运营部 · 分配角色').getAttribute('aria-checked') === 'true'), false);
	assert.match(find('.role-organizations').textContent, /未分配组织/);
	await toggle('运营部 · 分配角色');
	const department = policy().organizations[1];
	assert.deepEqual(policy().organizations.map(item => item.roleIds), [[], [manager.id]]);
	assert.deepEqual(policy().roles[1].grants, []);
	assert.match(find('.role-organizations').textContent, /已分配 1 个组织/);
	await click('成员令牌');
	await edit(find('.access-fields input'), '王主管');
	assert.ok(find('.access-command code').textContent.endsWith('--member 王主管 ' + department.id + ' ' + manager.id));

	await click('组织管理');
	await window.simulate(() => find('.access-detail [role=checkbox][aria-checked=true]').click());
	await click('角色权限');
	assert.equal((field('运营部 · 分配角色').getAttribute('aria-checked') === 'true'), false);
	assert.equal(policy().publicRoleId, guest.id);
	assert.deepEqual(policy().roles, [guest, manager]);
});

test('页面、数据、管理页及导出独立设置，调整字段保留记录范围与其他授权', async t => {
	const { toggle, field, policy, choose, window, find } = await fixture(t);
	await toggle('首页 · 查看页面');
	assert.deepEqual(policy().roles[0].grants, [{ pageId: 'home', actions: ['view'] }]);
	await toggle('客户 · 查看数据');
	const grant = () => policy().roles[0].grants[1];
	assert.deepEqual(grant(), { pageId: tablePageId('customers'), actions: ['view'], readFields: ['code', 'name', 'phone', 'active'] });
	await choose(field('客户 · 记录范围'), 'subtree');
	await toggle('客户 · 打开管理页');
	await toggle('客户 · 导出');
	await toggle('客户 · 编辑');
	await window.simulate(() => find('.grant-fields summary').click());
	await toggle('联系电话 · 可读');
	assert.equal(field('联系电话 · 可写').disabled, true);
	await toggle('联系电话 · 可读');
	assert.equal((field('联系电话 · 可写').getAttribute('aria-checked') === 'true'), false);
	assert.equal(field('启用 · 可写'), null);
	await toggle('客户编号 · 可写');
	assert.equal(field('客户 · 新增').disabled, true);
	assert.match(find('.grant-table').textContent, /必填字段 · 客户编号/);
	await toggle('客户编号 · 可写');
	await toggle('客户 · 新增');
	assert.equal(field('客户编号 · 可读').disabled, true);
	assert.equal(field('客户编号 · 可写').disabled, true);
	await toggle('客户 · 打开管理页');
	assert.deepEqual(grant().actions, ['view', 'export', 'update', 'create']);
	assert.equal(grant().scope, 'subtree');
	assert.deepEqual(grant().writeFields, ['name', 'code']);
	assert.equal((field('首页 · 查看页面').getAttribute('aria-checked') === 'true'), true);
});

test('公开角色只能按字段查看数据，关联表仅在关联字段可见时必需', async t => {
	const { click, field, toggle, policy, find } = await fixture(t);
	await click('访客');
	await toggle('跟进记录 · 查看数据');
	assert.deepEqual(policy().roles[1].grants[0].readFields, ['content', 'owner']);
	assert.equal(field('客户 · 可读').disabled, true);
	assert.match(find('.grant-fields').textContent, /先授权查看客户/);
	for (const action of ['打开管理页', '导出', '记录范围', '新增', '编辑']) {
		assert.equal(field('跟进记录 · ' + action), null);
	}
	assert.equal(field('跟进内容 · 可写'), null);
	await toggle('客户 · 查看数据');
	await toggle('客户 · 可读');
	await toggle('客户 · 查看数据');
	assert.match(find('.access-detail [role="alert"]').textContent, /先授权查看客户/);
	assert.equal((field('客户 · 查看数据').getAttribute('aria-checked') === 'true'), true);
	await toggle('客户 · 可读');
	await toggle('客户 · 查看数据');
	assert.equal(find('.access-detail [role="alert"]'), null);
	assert.equal(policy().roles[1].grants.length, 1);
});

test('更换上级时排除自身和下级，删除仍有下级的组织会在确认框中说明原因', async t => {
	const { click, field, choose, policy, find } = await fixture(t);
	await click('组织管理');
	await click('分部');
	await choose(field('上级组织'), 'head');
	assert.deepEqual(policy().organizations[1], { id: 'child', name: '分部', roleIds: ['staff'], parentId: 'head' });
	await click('总部');
	assert.equal(field('上级组织').options.length, 1);
	await click('删除组织');
	await click('删除');
	assert.match(find('dialog [role="alert"]').textContent, /下级组织/);
	await click('取消');
	await click('分部');
	await choose(field('上级组织'), '');
	assert.equal(Object.hasOwn(policy().organizations[1], 'parentId'), false);
});

test('导入设计也校验组织层级、字段和操作权限', () => {
	const app = design();
	const [head, child] = app.access.organizations;
	head.parentId = 'missing';
	assert.throws(() => validateApplication(app), /上级组织不存在/);
	head.parentId = child.id;
	child.parentId = head.id;
	assert.throws(() => validateApplication(app), /组织层级不能循环/);
	delete head.parentId;
	const table = { pageId: tablePageId('customers'), actions: ['view'] };
	const [staff, guest] = app.access.roles;
	for (const patch of [{ actions: ['view', 'open'] }, { actions: ['view', 'export'] }, { scope: 'own' }, { writeFields: ['name'] }]) {
		guest.grants = [{ ...table, ...patch }];
		assert.throws(() => validateApplication(app), /公开角色/);
	}
	guest.grants = [];
	for (const [patch, expected] of [
		[{ pageId: 'home', readFields: [] }, /网站页面仅支持查看/],
		[{ readFields: ['missing'] }, /可读字段不存在/],
		[{ readFields: ['name'], writeFields: ['code'] }, /可写字段须先授权查看/],
		[{ writeFields: ['active'] }, /不能直接写入/],
		[{ actions: ['view', 'create'], writeFields: ['code'] }, /必填字段 · 客户名称/]
	]) {
		staff.grants = [{ ...table, ...patch }];
		assert.throws(() => validateApplication(app), expected);
	}
});

test('订单操作必须可读商品关键字段，审批人必须可读流程状态', () => {
	for (const action of ['order', 'manageOrders']) {
		const app = storefront();
		const grant = app.access.roles.flatMap(role => role.grants).find(item => item.actions.includes(action));
		grant.actions = ['view', action];
		delete grant.writeFields;
		for (const hidden of ['name', 'price', 'stock', 'active']) {
			grant.readFields = app.tables[0].fields.map(field => field.id).filter(id => id !== hidden);
			assert.throws(() => validateApplication(app), /订单操作须先授权/);
		}
	}
	const app = expenseApproval();
	const reviewer = app.tables[0].workflow.transitions.find(step => step.id === 'approve').roleId;
	const grant = app.access.roles.find(role => role.id === reviewer).grants[0];
	grant.readFields = ['amount'];
	assert.throws(() => validateApplication(app), /须能查看流程状态/);
});

test('流程提示随执行角色更新，主管可仅通过数据卡片办理，无需自动授予管理页', async t => {
	const table = {
		id: 'requests', name: '场地申请', x: 0, y: 0,
		fields: [{ id: 'room', type: 'text', label: '场地', required: true, unique: false }]
	};
	const pageId = tablePageId(table.id);
	const app = validateApplication({
		...emptyApp(), tables: [table], pages: [defaultPage(table)],
		site: { pages: [cardPage('待办', table, ['room'], 'tasks')], accent: '#136e65', footer: '' },
		access: {
			roles: [
				{ id: 'staff', name: '员工', grants: [{ pageId, actions: ['view', 'open'] }] },
				{ id: 'manager', name: '主管', grants: [{ pageId: 'tasks', actions: ['view'] }, { pageId, actions: ['view'] }] }
			],
			organizations: [{ id: 'office', name: '办公室', roleIds: ['manager'] }]
		}
	});
	const { click, edit, choose, find, window, policy } = await fixture(t, app, true);
	await click('创建流程');
	await edit(find('.workflow-setup input'), '待审批');
	await edit(find('[placeholder="如 提交审批"]'), '通过');
	await edit(find('[placeholder="如 待审批"]'), '已通过');
	await choose(find('.workflow-step select'), 'staff');
	const notice = () => find('[aria-label="执行角色检查"]').textContent;
	assert.match(notice(), /员工未分配组织/);
	assert.doesNotMatch(notice(), /未开放/);
	await choose(find('.workflow-step select'), 'manager');
	assert.match(notice(), /主管未开放「场地申请」管理页.*数据卡片/);
	assert.doesNotMatch(notice(), /未分配组织/);
	await window.simulate(() => find('dialog button[type="submit"]').click());
	assert.equal(find('dialog'), null);
	assert.match(notice(), /主管未开放/);
	assert.deepEqual(policy().roles[1].grants[1].actions, ['view']);
	assert.deepEqual(policy().organizations, app.access.organizations);
});

test('新建流程只为处理人与编辑角色开放新状态，访客的可读字段保持不变', async t => {
	const { choose, find, confirm, window, policy } = await startWorkflow(t);
	await choose(find('.workflow-step select'), 'reviewer');
	await confirm();
	const id = window.draft.tables[0].workflow.fieldId;
	const [editor, guest, reviewer] = policy().roles.map(role => role.grants[0]);
	assert.equal(editor.readFields.includes(id), true);
	assert.deepEqual(reviewer.readFields, ['code', 'active', id]);
	assert.deepEqual(guest.readFields, ['code', 'name', 'phone', 'active']);
	const app = structuredClone(window.draft);
	app.access.roles[0].grants[0].readFields = ['name', 'phone'];
	assert.throws(() => validateApplication(app), /编辑或停用须先授权查看流程状态/);
	app.access.roles[0].grants[0].readFields.push(id);
	app.access.roles[2].grants[0].readFields = [id];
	assert.throws(() => validateApplication(app), /流程处理人须能查看启用状态/);
});

test('复用既有字段时禁止直接写入，不向其他角色公开已有数据', async t => {
	const { choose, find, confirm, policy, click } = await startWorkflow(t);
	await choose(find('.workflow-setup select'), 'phone');
	assert.equal(find('.workflow-step option[value="reviewer"]').disabled, true);
	await choose(find('.workflow-step select'), 'staff');
	await confirm();
	assert.deepEqual(policy().roles[0].grants[0].writeFields, ['name']);
	assert.deepEqual(policy().roles[2].grants[0].readFields, ['code', 'active']);
	await click('移除流程');
	await confirm();
	assert.deepEqual(policy().roles[0].grants[0].writeFields, ['name']);
});

test('只看已授权与搜索可叠加，筛选不改变角色授权', async t => {
	const app = design();
	app.site.pages.push(blankSitePage('公告', 'news'));
	const { window, find, toggle, edit, field, policy } = await fixture(t, app);
	await toggle('首页 · 查看页面');
	const before = policy();
	const filter = [...find('.grant-filters').querySelectorAll('label')].find(label => label.textContent === '只看已授权');
	await window.simulate(() => filter.querySelector('[role=checkbox]').click());
	assert.ok(field('首页 · 查看页面'));
	assert.equal(field('公告 · 查看页面'), null);
	await edit(field('搜索授权页面'), '公告');
	assert.match(find('.grant-pages [role=status]').textContent, /没有符合条件/);
	assert.deepEqual(policy(), before);
});

test('按角色预览诊断未授权的区块与新增入口，定位不自动授予数据或操作', async t => {
	const app = design();
	const table = app.tables[0];
	const contacts = cardPage('通讯录', table, ['name'], 'contacts');
	contacts.components[0].children.push(recordFormButton(table));
	app.site.pages.push(contacts);
	const { find, click, toggle, policy, window } = await fixture(t, app);
	assert.equal(find('.hidden-bindings'), null);
	await toggle('通讯录 · 查看页面');
	assert.match(find('.hidden-bindings').textContent, /客户 · 数据卡片/);
	await toggle('客户 · 查看数据');
	const before = policy();
	assert.doesNotMatch(find('.hidden-bindings').textContent, /数据卡片/);
	await click('检查数据权限 · 客户');
	assert.equal(window.document.activeElement.getAttribute('aria-label'), '客户 · 查看数据');
	assert.deepEqual(policy(), before);
	await toggle('客户 · 新增');
	assert.equal(find('.hidden-bindings'), null);
});
