/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { schemaSql } from '../runtime/database.mjs';

const require = createRequire(import.meta.url);
const { applyApplicationOperations, customerApp, displayFields, DisplayExpressionError, referencesFor, renameField, renderDisplay, validateApplication } = require('../out/application.js');
const { materialize, parseDesign, portable } = require('../out/forms.js');

test('显示表达式按首次出现顺序提供示例字段，输入值按原文插入', () => {
	const expression = '{{ code }} · {{name}} / {{code}} / {{\n active\t}}';
	const first = { code: '0007', name: '{{code}}', active: false };
	assert.deepEqual(displayFields(expression), ['code', 'name', 'active']);
	assert.equal(renderDisplay(expression, first), '0007 · {{code}} / 0007 / false');
	assert.equal(renderDisplay(expression, { ...first, name: '甲', active: true }), '0007 · 甲 / 0007 / true');
	assert.equal(renderDisplay('{{n}} · {{v}}', { n: 0, v: null }), '0 · ');
	assert.deepEqual(displayFields(''), []);
	assert.equal(renderDisplay('', {}), '');
});

test('未知字段定位使用原表达式中的完整占位符范围，选择后可插入正确字段', () => {
	const expression = '{{code}}\r\n📌 {{ missing }} · {{name}}';
	const values = { code: '007', name: '甲' };
	assert.throws(() => renderDisplay(expression, values), error => {
		assert.ok(error instanceof DisplayExpressionError);
		assert.match(error.message, /第 2 行，第 3 列.*missing/);
		assert.equal(expression.slice(error.start, error.end), '{{ missing }}');
		const corrected = expression.slice(0, error.start) + '{{code}}' + expression.slice(error.end);
		assert.equal(renderDisplay(corrected, values), '007\r\n📌 007 · 甲');
		return true;
	});
	assert.throws(() => renderDisplay('{{constructor}}', {}), DisplayExpressionError);
});

test('花括号错误、脚本与运算均定位在原始文本，校验失败不会更改已保存的设计', () => {
	const app = customerApp();
	for (const fragment of ['{{code', '{{ code }', '{code}', '}}', '{{}}', '{{name.toString()}}', '{{ code + name }}']) {
		const expression = '{{code}} · ' + fragment;
		for (const inspect of [displayFields, text => renderDisplay(text, { code: '007', name: '甲' })]) {
			assert.throws(() => inspect(expression), error => {
				assert.ok(error instanceof DisplayExpressionError);
				assert.equal(expression.slice(error.start, error.end), fragment);
				return true;
			});
		}
		assert.throws(() => applyApplicationOperations(app, [
			{ type: 'patchPage', tableId: 'customers', patch: { display: expression } }
		]), /客户\.display.*第 1 行，第 12 列/);
	}
	assert.deepEqual(app, customerApp());
});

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

test('字段改标签保留数据库结构、引用、手工布局和单独编辑过的文案', () => {
	const { app, forms } = materialize(customerApp());
	const nodes = forms.customers.components[0].children;
	nodes.unshift(nodes.splice(1, 1)[0]);
	nodes[0].style = { padding: 12 };
	nodes[1].children[0].props.children = '手写编号说明';
	const { app: changed, summary } = applyApplicationOperations(app, [
		{ type: 'setFieldLabel', tableId: 'customers', fieldId: 'name', label: '  企业名称  ' },
		{ type: 'setFieldLabel', tableId: 'customers', fieldId: 'code', label: '企业编号' },
		{ type: 'setFieldLabel', tableId: 'followups', fieldId: 'customerId', label: '关联企业' }
	]);
	assert.match(summary[0], /客户.*name.*客户名称.*企业名称/);
	assert.equal(schemaSql(changed), schemaSql(app));
	assert.deepEqual(changed.rules, app.rules);
	assert.deepEqual(changed.pages, app.pages);
	assert.equal(changed.tables[0].fields[1].label, '企业名称');
	assert.deepEqual(changed.tables[1].fields[0], { ...app.tables[1].fields[0], label: '关联企业' });
	const updated = materialize(changed, forms, app).forms.customers.components[0].children;
	assert.deepEqual(updated.map(node => node.id), nodes.map(node => node.id));
	assert.deepEqual(updated[0].style, nodes[0].style);
	assert.equal(updated[0].children[0].props.children, '企业名称');
	assert.equal(updated[1].children[0].props.children, '手写编号说明');
	assert.equal(nodes[0].children[0].props.children, '客户名称');
	assert.deepEqual(app, customerApp());
});

test('局部页面操作按顺序合并，保留未指定的字段顺序、列表列和页面行为', () => {
	const app = customerApp();
	const custom = { ...app.pages[0], fields: ['name', 'code'], columns: ['createdAt', 'name'], errorMode: 'toast' };
	const { app: changed, summary } = applyApplicationOperations(app, [
		{ type: 'setPage', page: custom },
		{ type: 'patchPage', tableId: 'customers', patch: { title: '企业档案', refresh: false } },
		{ type: 'patchPage', tableId: 'customers', patch: { filters: [], display: '' } }
	]);
	assert.deepEqual(changed.pages[0], { ...custom, title: '企业档案', refresh: false, filters: [], display: '' });
	assert.deepEqual(changed.pages[1], app.pages[1]);
	assert.match(summary[1], /客户.*企业档案.*不刷新/);
	assert.match(summary[2], /企业档案.*清空筛选项.*清空显示表达式/);
	assert.deepEqual(app, customerApp());
	assert.equal(custom.refresh, true);
});

test('局部操作可引用同批新增字段，提供的数组整体替换', () => {
	const field = { id: 'source', label: '来源', type: 'text', required: false, unique: false };
	const patch = {
		fields: ['name', 'source', 'code'], columns: ['source', 'name'], filters: ['source'],
		display: '{{name}} · {{source}}', errorMode: 'inline'
	};
	const app = customerApp();
	const { app: changed } = applyApplicationOperations(app, [
		{ type: 'addField', tableId: 'customers', field },
		{ type: 'setFieldLabel', tableId: 'customers', fieldId: 'source', label: '客户来源' },
		{ type: 'patchPage', tableId: 'customers', patch }
	]);
	assert.deepEqual(changed.pages[0], { ...app.pages[0], ...patch });
	assert.deepEqual(changed.tables[0].fields.at(-1), { ...field, label: '客户来源' });
	assert.equal(field.label, '来源');
});

test('非法局部修改拒绝整批操作，不能改标识、绕过绑定校验或注入额外属性', () => {
	const app = customerApp();
	const rename = { type: 'setFieldLabel', tableId: 'customers', fieldId: 'name', label: '企业名称' };
	const update = { type: 'patchPage', tableId: 'customers', patch: { title: '企业档案' } };
	const operations = [
		{ ...rename, label: '   ' }, { ...rename, fieldId: 'missing' }, { ...rename, tableId: 'unknown' },
		{ ...rename, id: 'other' }, { ...rename, required: false }, { ...rename, reference: 'other' },
		{ ...update, tableId: 'unknown' }, { ...update, extra: true },
		...[{}, { tableId: 'followups' }, { title: '  ' }, { columns: [] }, { columns: ['code', 'code'] },
			{ fields: ['code'] }, { fields: ['code', 'name', 'active'] }, { filters: ['missing'] },
			{ display: '{{missing}}' }, { refresh: 'false' }, { errorMode: 'dialog' }, { script: 'blocked' }
		].map(patch => ({ ...update, patch }))
	];
	for (const bad of operations) {
		assert.throws(() => applyApplicationOperations(app, [rename, update, bad]), JSON.stringify(bad));
		assert.deepEqual(app, customerApp());
	}
});
