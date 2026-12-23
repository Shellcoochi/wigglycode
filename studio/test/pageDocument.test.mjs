/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

// Exercise the same gesture history and page schema used by the desktop designer.
const { outputFiles } = await build({
	stdin: {
		contents: `
			export { PageDocument } from '../webview-ui/src/pageDocument';
			export { applyPageOperations, resolveBinding, validatePage } from '../src/pageModel';
		`,
		resolveDir: import.meta.dirname,
	},
	bundle: true,
	platform: 'node',
	format: 'esm',
	write: false,
});
const { PageDocument, applyPageOperations, resolveBinding, validatePage } = await import(
	`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

/** A real, valid page with both a variable binding and a nested container. */
function createPage(id = 'customers') {
	return validatePage({
		meta: { id, name: '客户管理', version: '1.0.0' },
		variables: [{ id: 'v1', name: 'customer', type: 'string', defaultValue: '新客户' }],
		dataSources: [],
		components: [{
			id: 'root', componentName: 'Container', isContainer: true,
			children: [{
				id: 'form', componentName: 'Container', isContainer: true,
				children: [{
					id: 'title', componentName: 'Text', props: { children: '客户', size: 'xl' },
					bindings: { children: { type: 'variable', variablePath: 'customer' } }
				}]
			}]
		}]
	});
}

test('表达式和预览共用路径，保留空串、零和 false，禁止取原型上的值', () => {
	const context = { variables: { customer: [{ name: '', count: 0 }] }, dataSources: { enabled: false } };
	assert.equal(resolveBinding({ type: 'expression', expression: '{{customer[0].name}}' }, context), '');
	assert.equal(resolveBinding({ type: 'variable', variablePath: 'customer[0].count' }, context), 0);
	assert.equal(resolveBinding({ type: 'datasource', datasourceId: 'enabled' }, context), false);
	assert.equal(resolveBinding({ type: 'variable', variablePath: 'customer.constructor' }, context), undefined);
});

function updateTitle(title) {
	return { type: 'update', id: 'title', patch: { title } };
}

test('表单只保留最近五十步，撤销到窗口起点后再编辑会清除重做分支', () => {
	const page = new PageDocument(createPage(), () => {});
	for (let i = 1; i <= 57; i++) { page.edit([updateTitle(String(i))]); }
	for (let i = 0; i < 50; i++) { page.undo(); }
	assert.equal(page.canUndo, false);
	assert.equal(page.current.components[0].children[0].children[0].title, '7');
	page.redo();
	page.edit([updateTitle('分支')]);
	assert.equal(page.canRedo, false);
	page.undo();
	assert.equal(page.current.components[0].children[0].children[0].title, '8');
});

test('同一批操作不能删除原组件再复用它的 ID，即使新组件嵌套在容器内', () => {
	const page = createPage();
	assert.throws(() => applyPageOperations(page, [
		{ type: 'remove', id: 'title' },
		{ type: 'insert', parentId: 'root', node: {
			id: 'wrapper', componentName: 'Container', isContainer: true, children: [{ id: 'title', componentName: 'Button' }]
		} }
	]), /组件 ID 重复 · title/);
	assert.equal(page.components[0].children[0].children[0].componentName, 'Text');
});

test('插入、移动、属性合并、解除绑定和删除作为一批编辑生效', () => {
	const page = createPage();
	const original = structuredClone(page);
	const changed = applyPageOperations(page, [
		{ type: 'insert', parentId: 'form', node: { id: 'save', componentName: 'Button' } },
		{ type: 'move', id: 'title', parentId: 'form', index: 1 },
		{ type: 'update', id: 'title', patch: { props: { children: '新增客户' }, bindings: { children: undefined } } },
		{ type: 'move', id: 'save', parentId: 'root' },
		{ type: 'remove', id: 'save' }
	]);
	const children = changed.components[0].children[0].children;
	assert.deepEqual(children, [
		{ id: 'title', componentName: 'Text', props: { children: '新增客户', size: 'xl' }, bindings: {} }
	]);
	assert.equal(changed.components[0].children.length, 1);
	assert.deepEqual(page, original);
});

test('无效引用、重复 ID 或非法移动导致整批变更失败，原页面保持不变', () => {
	const page = createPage();
	const original = structuredClone(page);
	const displayed = [];
	const editor = new PageDocument(page, next => displayed.push(next));
	for (const invalid of [
		{ type: 'update', id: 'title', patch: { bindings: { children: { type: 'expression', expression: '{{customer.name()}}' } } } },
		{ type: 'update', id: 'title', patch: { bindings: { children: { type: 'variable', variablePath: 'missing' } } } },
		{ type: 'update', id: 'title', patch: { bindings: { children: { type: 'datasource', datasourceId: 'missing' } } } },
		{ type: 'insert', parentId: 'root', node: { id: 'title', componentName: 'Button' } },
		{ type: 'move', id: 'form', parentId: 'form' },
		{ type: 'move', id: 'title', parentId: 'form', index: 2 },
		{ type: 'remove', id: 'root' }
	]) {
		assert.throws(() => editor.edit([updateTitle('未提交'), invalid]));
	}
	assert.equal(editor.current, page);
	assert.equal(editor.canUndo, false);
	assert.deepEqual(displayed, []);
	assert.deepEqual(page, original);
});

test('连续编辑可逐步撤销和重做，撤销后再编辑会清空旧分支', () => {
	const displayed = [];
	const page = createPage();
	const editor = new PageDocument(page, next => displayed.push(next));
	editor.edit([updateTitle('客')]);
	editor.edit([updateTitle('客户')]);
	const saved = editor.current;
	editor.edit([{ type: 'update', id: 'title', patch: { style: { width: '240px' } } }]);
	const latest = editor.current;
	const title = latest.components[0].children[0].children[0];
	assert.deepEqual([title.title, title.style.width], ['客户', '240px']);
	editor.undo();
	assert.equal(editor.current, saved);
	editor.redo();
	assert.equal(editor.current, latest);
	editor.undo();
	editor.edit([updateTitle('新分支')]);
	assert.equal(editor.canRedo, false);
	editor.redo();
	assert.equal(displayed.at(-1), editor.current);
	editor.undo();
	editor.undo();
	editor.undo();
	assert.equal(editor.current, page);
	assert.equal(editor.canUndo, false);
});

test('预览和取消保持页面不变，应用整批 AI 修改后可一次撤销', () => {
	const displayed = [];
	const page = createPage();
	const editor = new PageDocument(page, next => displayed.push(next));
	editor.preview(page, [updateTitle('取消')]);
	const proposal = editor.preview(page, [updateTitle('客户列表'), { type: 'remove', id: 'title' }]);
	assert.equal(editor.current, page);
	assert.equal(proposal.count, 2);
	assert.equal(displayed.length, 0);
	editor.apply(proposal);
	assert.equal(editor.current, proposal.page);
	assert.equal(editor.current.components[0].children[0].children.length, 0);
	editor.undo();
	assert.equal(editor.current, page);
});

test('过期的 AI 响应不能跨文档或覆盖本地修改', () => {
	const page = createPage();
	const editor = new PageDocument(page, () => {});
	assert.throws(() => editor.preview(createPage('orders'), [updateTitle('错误页面')]), /已更改/);
	const proposal = editor.preview(page, [updateTitle('AI 调整')]);
	editor.edit([updateTitle('局部编辑')]);
	assert.throws(() => editor.preview(page, [updateTitle('旧请求')]), /已更改/);
	assert.throws(() => editor.apply(proposal), /已过期/);
	assert.equal(editor.current.components[0].children[0].children[0].title, '局部编辑');
});
