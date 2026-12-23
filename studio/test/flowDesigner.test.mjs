/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { customerApp, renameField, tablePageId, validateApplication } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { contentStudio, expenseApproval } from '../out/starters.js';
import { setupEditor } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act, useState } from 'react';
			import { createRoot } from 'react-dom/client';
			import { Workflows } from './webview-ui/src/studio/Workflow';
			window.simulate = action => act(async () => action());
			window.show = initial => {
				function Editor() {
					const [app, update] = useState(initial);
					return <Workflows scopeRef={{}} app={app} update={next => { window.draft = next; update(next); }} />;
				}
				return window.simulate(() => createRoot(document.getElementById('root')).render(<Editor />));
			};
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

/** Edit the approval branch in the real workflow dialog without launching a desktop window. */
async function editing(t, app) {
	const editor = setupEditor(t, {}, bundle, '');
	const { click, window, find } = editor;
	await window.show(app);
	await click('编辑「通过」');
	const step = find('[aria-label="第 2 条流转"]');
	const field = name => step.querySelector('[aria-label="' + name + '"]');
	const save = () => window.simulate(() => find('dialog button[type="submit"]').click());
	return { ...editor, step, field, save };
}

test('节点专属字段移出普通表单，保留列与角色授权，流转的处理范围和必填项可重开', async t => {
	const app = expenseApproval();
	const { field, find, choose, save, window, button } = await editing(t, app);
	assert.ok(field('费用说明 · 填写要求').closest('details').open);
	await choose(field('处理人范围'), 'organization');
	await choose(field('费用说明 · 填写要求'), 'required');
	await window.simulate(() => find('dialog .workflow-settings summary').click());
	await window.simulate(() => find('[aria-label="费用说明 · 仅流程可填"]').click());
	await save();
	const saved = structuredClone(window.draft);
	assert.deepEqual(saved.access, app.access);
	assert.deepEqual(saved.tables[0].fields, app.tables[0].fields);
	assert.ok(!saved.pages[0].fields.includes('notes'));
	assert.match(button('编辑「通过」').textContent, /仅记录所属组织.*费用说明（必填）/);
	const imported = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(saved), []))));
	const flow = imported.app.tables[0].workflow;
	assert.deepEqual(flow.nodeOnly, ['notes']);
	assert.deepEqual(flow.transitions[1], {
		...app.tables[0].workflow.transitions[1], handler: 'organization', fields: ['notes'], required: ['notes']
	});
	assert.doesNotMatch(JSON.stringify(imported.forms.expenses), /input_notes/);
	const renamed = renameField(imported.app, 'expenses', 'notes', 'comment');
	const changed = validateApplication(renamed).tables[0].workflow;
	assert.deepEqual(changed.nodeOnly, ['comment']);
	assert.deepEqual(changed.transitions[1].fields, ['comment']);
	assert.deepEqual(changed.transitions[1].required, ['comment']);
});

test('更换执行角色后保留不兼容的选择，修正前禁止提交且不自动授权', async t => {
	const app = expenseApproval();
	const [author] = app.access.roles;
	author.grants[0].writeFields = ['applicant', 'purpose', 'amount'];
	const { field, find, choose, save, window, step } = await editing(t, app);
	const notes = field('费用说明 · 填写要求');
	await choose(notes, 'required');
	await choose(notes, 'optional');
	assert.equal(notes.value, 'optional');
	await choose(notes, 'required');
	await choose(step.querySelector('select'), author.id);
	assert.equal(notes.value, 'required');
	assert.match(step.textContent, /请取消填写或更换角色/);
	await save();
	assert.match(find('dialog [role="alert"]').textContent, /读写权限/);
	assert.equal(window.draft, undefined);
	await choose(notes, 'none');
	assert.equal(notes.disabled, true);
	await choose(field('处理人范围'), 'owner');
	const purpose = field('报销事由 · 填写要求');
	assert.equal(purpose.querySelector('[value="optional"]'), null);
	await choose(purpose, 'required');
	await save();
	const saved = structuredClone(window.draft);
	assert.deepEqual(saved.access, app.access);
	const action = saved.tables[0].workflow.transitions[1];
	assert.equal(action.handler, 'owner');
	assert.deepEqual(action.fields, ['purpose']);
	assert.deepEqual(action.required, ['purpose']);
});

test('导入时拒绝越权、重复、非业务字段及未开放填写的必填项', () => {
	const app = expenseApproval();
	const table = app.tables[0];
	const flow = table.workflow;
	const [submit, approve] = flow.transitions;
	for (const [patch, message] of [
		[{ fields: ['status'] }, /状态/],
		[{ fields: ['missing'] }, /missing/],
		[{ fields: ['notes', 'notes'] }, /重复/],
		[{ required: ['notes'] }, /必填项/]
	]) {
		flow.transitions[0] = { ...submit, ...patch };
		assert.throws(() => validateApplication(app), message);
	}
	flow.transitions[0] = submit;
	flow.nodeOnly = ['amount'];
	assert.throws(() => validateApplication(app), /非必填业务字段/);
	delete flow.nodeOnly;
	approve.fields = ['notes'];
	const reviewer = app.access.roles[1].grants[0];
	reviewer.readFields = ['status', 'purpose'];
	assert.throws(() => validateApplication(app), /读写权限/);
	reviewer.readFields.push('notes');
	reviewer.writeFields = [];
	assert.throws(() => validateApplication(app), /读写权限/);
	reviewer.writeFields.push('notes');
	validateApplication(app);
});

test('回填字段不可由节点改写，表单事件依赖不能改成流程专属字段', () => {
	const app = expenseApproval();
	const directory = customerApp();
	app.tables.push(directory.tables[0]);
	app.pages.push(directory.pages[0]);
	app.access.roles[0].grants.push({ pageId: tablePageId('customers'), actions: ['view'] });
	const table = app.tables[0];
	table.form = { lookups: [{
		field: 'applicant', tableId: 'customers', match: 'code', assign: [{ source: 'name', target: 'notes' }], checks: []
	}] };
	validateApplication(app);
	table.workflow.transitions[1].fields = ['notes'];
	assert.throws(() => validateApplication(app), /回填/);
	delete table.workflow.transitions[1].fields;
	table.workflow.nodeOnly = ['notes'];
	assert.throws(() => validateApplication(app), /先移除.*表单事件/);
});

test('在流程面板配置编辑与审核角色，设计包保留内容发布策略', async t => {
	const app = contentStudio();
	const policy = app.tables[0].publication;
	delete app.tables[0].publication;
	const { click, choose, find, window } = setupEditor(t, {}, bundle, '');
	await window.show(app);
	await click('设置内容发布');
	await choose(find('[aria-label="编辑角色"]'), policy.authorRoleId);
	await choose(find('[aria-label="审核角色"]'), policy.reviewerRoleId);
	await click('保存发布规则');
	assert.match(find('.release-route').textContent, /草稿与修订编辑.*审核与退回审核人/);
	const saved = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(window.draft), []))));
	assert.deepEqual(saved.app.tables[0].publication, policy);
});
