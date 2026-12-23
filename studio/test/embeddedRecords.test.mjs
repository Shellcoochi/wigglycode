/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, referencesFor, renameField, tablePageId, validateApplication } from '../out/application.js';
import { exportDesign, materialize, parseDesign, portable } from '../out/forms.js';
import { findNode } from '../out/pageModel.js';
import { collectionBlock, group, recordFormButton, siteBlock, sitePage } from '../out/site.js';
import { visibleForms, visibleSchema } from '../runtime/access.mjs';

/** The same table supplies a nested row editor and an independent form launcher. */
function desk() {
	const app = customerApp();
	const [customers] = app.tables;
	const create = recordFormButton(customers);
	const edit = recordFormButton('edit');
	const link = siteBlock('button', tablePageId(customers.id));
	const cards = collectionBlock('cards', customers, undefined, ['name']);
	cards.children.push(group('actions', '操作', [edit]));
	const page = sitePage('desk', '客户工作台', [create, cards, link]);
	app.site = { pages: [page], accent: '#136e65', footer: '' };
	return { app, create, cards, edit, link };
}

test('新增指定数据表，编辑跟随卡片，设计包和运行模型保留相同表单与按钮', () => {
	const { app } = desk();
	const design = materialize(app);
	findNode('submit', design.forms.customers.components).props.children = '提交资料';
	const imported = parseDesign(JSON.parse(JSON.stringify(exportDesign(design, []))));
	assert.deepEqual(portable(imported), design);
});

test('拒绝失效的表单目标、越出卡片的编辑动作与多重绑定', () => {
	const { app, cards, create, edit } = desk();
	const check = node => validateApplication({ ...app, site: { ...app.site, pages: [sitePage('desk', '客户', [node])] } });
	check(create);
	assert.throws(() => check(edit), /数据卡片内/);
	assert.throws(() => check({ ...create, componentName: 'Text' }), /只能绑定到按钮/);
	assert.throws(() => check({ ...create, props: { 'data-create': 'missing' } }), /已有数据表/);
	assert.throws(() => check({ ...create, props: { ...create.props, 'data-page': 'desk' } }), /其他动作/);
	for (const key of ['data-create', 'data-edit']) {
		assert.throws(() => check({ ...create, bindings: { [key]: { type: 'static' } } }), /固定的目标/);
	}
	edit.props['data-create'] = 'customers';
	assert.throws(() => check(cards), /其他动作/);
	delete edit.props['data-create'];
	edit.props['data-edit'] = 'true';
	assert.throws(() => check(cards), /编辑当前记录/);
});

test('无需开放管理列表，可按授权分别发布新增和编辑按钮与可写表单', () => {
	const { app, create, edit, link } = desk();
	const { forms } = materialize(app);
	for (const actions of [[], ['create'], ['update'], ['create', 'update']]) {
		const session = {
			required: true, member: { name: '客户经理' }, grants: [
				{ pageId: 'desk', actions: ['view'] },
				{ pageId: tablePageId('customers'), actions: ['view', ...actions], writeFields: ['code', 'name'] }
			]
		};
		const schema = visibleSchema(app, session);
		const nodes = schema.site.pages[0].components;
		assert.equal(!!findNode(create.id, nodes), actions.includes('create'));
		assert.equal(!!findNode(edit.id, nodes), actions.includes('update'));
		assert.equal(findNode(link.id, nodes), undefined);
		const exposed = visibleForms(forms, session, app);
		assert.equal(!!exposed.customers, !!actions.length);
		if (actions.length) {
			assert.ok(findNode('input_name', exposed.customers.components));
			assert.equal(findNode('input_phone', exposed.customers.components), undefined);
		}
	}
});

test('添加字段不会扩大既有角色权限，字段改名时读写授权随之更新', () => {
	const { app } = desk();
	const pageId = tablePageId('customers');
	app.access = {
		organizations: [], roles: [
			{ id: 'reader', name: '查阅员', grants: [{ pageId, actions: ['view'] }] },
			{ id: 'editor', name: '编辑员', grants: [{ pageId, actions: ['view', 'update'], readFields: ['name'], writeFields: ['name'] }] }
		]
	};
	const added = applyApplicationOperations(app, [{
		type: 'addField', tableId: 'customers', field: { id: 'notes', label: '内部备注', type: 'text', required: false, unique: false }
	}]).app;
	const [reader, editor] = added.access.roles;
	assert.deepEqual(reader.grants[0].readFields, app.tables[0].fields.map(field => field.id));
	assert.deepEqual(editor.grants[0].readFields, ['name']);
	assert.equal(app.access.roles[0].grants[0].readFields, undefined);
	const uses = referencesFor(added, 'customers', 'name');
	assert.ok(uses.includes('编辑员 · 字段读取权限'));
	assert.ok(uses.includes('编辑员 · 字段写入权限'));
	const renamed = validateApplication(renameField(added, 'customers', 'name', 'company'));
	const grant = renamed.access.roles[1].grants[0];
	assert.deepEqual(grant.readFields, ['company']);
	assert.deepEqual(grant.writeFields, ['company']);
});
