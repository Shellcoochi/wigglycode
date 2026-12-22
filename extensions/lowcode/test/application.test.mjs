/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { customerApp, referencesFor, renameField, renderDisplay, validateApplication } = require('../out/application.js');
const { materialize, parseDesign, portable } = require('../out/forms.js');

test('rename updates form, expression, rule and active column references without mutating the original', () => {
	const app = customerApp();
	assert.deepEqual(referencesFor(app, 'customers', 'code'), ['客户 · 表单', '客户 · 列表', '客户 · 显示表达式']);
	const changed = validateApplication(renameField(renameField(app, 'customers', 'active', 'live'), 'customers', 'code', 'no'));
	assert.deepEqual([changed.rules[0].activeFieldId, renderDisplay(changed.pages[0].display, { no: '01', name: '甲' })], ['live', '01 · 甲']);
	assert.equal(app.tables[0].activeFieldId, 'active');
	changed.pages[0].display = '{{no + name}}';
	assert.throws(() => validateApplication(changed), /display/);
	assert.throws(() => validateApplication(renameField(app, 'customers', 'code', 'NAME')), /重复/);
});

test('adding a field preserves manual positions and nested content, with stable round-trips', () => {
	const { app, forms } = materialize(customerApp());
	const nodes = forms.customers.components[0].children;
	nodes.unshift(nodes.splice(1, 1)[0]);
	nodes[0].style = { padding: 12 };
	const next = structuredClone(app);
	next.tables[0].fields.push({ id: 'source', label: '来源', type: 'text', required: false, unique: false });
	next.pages[0].fields.push('source');
	const design = materialize(next, forms, app);
	const updated = design.forms.customers.components[0].children;
	assert.deepEqual(updated.slice(0, 3), nodes.slice(0, 3));
	assert.deepEqual(updated.slice(3).map(n => n.id), ['field_source', 'submit']);
	assert.deepEqual(materialize(next, design.forms, next), design);
	assert.deepEqual(parseDesign({ format: 'wiggly-design/1', ...design }), design);
	updated[0].children.pop();
	assert.throws(() => materialize(next, design.forms, next), /输入绑定/);
});

test('an explicit form reorder moves root field groups around manual and nested content', () => {
	const { app, forms } = materialize(customerApp());
	const root = forms.customers.components[0];
	const [code, name, phone, submit] = root.children;
	code.style = { padding: 12 };
	const note = { id: 'note', componentName: 'Text', props: { children: '联系信息' } };
	const group = { id: 'group', componentName: 'Container', isContainer: true, children: [phone] };
	root.children = [code, note, group, name, submit];
	const next = structuredClone(app);
	next.pages[0].fields = ['name', 'code', 'phone'];
	const design = materialize(next, forms, app);
	assert.deepEqual(design.forms.customers.components[0].children, [name, note, group, code, submit]);
	assert.deepEqual(root.children, [code, note, group, name, submit]);
	assert.deepEqual(materialize(next, design.forms, next), design);
});

test('adding a field in the middle honors its requested position on the first save', () => {
	const { app, forms } = materialize(customerApp());
	const next = structuredClone(app);
	next.tables[0].fields.push({ id: 'source', label: '来源', type: 'text', required: false, unique: false });
	next.pages[0].fields.splice(1, 0, 'source');
	const { customers } = materialize(next, forms, app).forms;
	assert.deepEqual(customers.components[0].children.map(node => node.id),
		['field_code', 'field_source', 'field_name', 'field_phone', 'submit']);
});

test('portable forms exclude private connection config and source data', () => {
	const design = materialize(customerApp());
	design.forms.customers.dataSources.push({ id: 'local', type: 'api', name: '原型', config: {
		url: 'https://example.test/?key=private', headers: { Authorization: 'private' }, data: ['private']
	} });
	assert.doesNotMatch(JSON.stringify(portable(design)), /private/);
	assert.match(JSON.stringify(design), /private/);
});
