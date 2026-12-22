/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

// Load the same shared model and document bridge as the Webview without Electron,
// a fake DOM, generated JS in the working tree, or a second implementation.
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

/** Capture host messages separately from canvas and read-only proposal renders. */
function openEditor(page = createPage(), version = 1) {
	const sent = [];
	const displayed = [];
	const previews = [];
	const editor = new PageDocument(
		message => sent.push(message),
		state => displayed.push(state),
		proposal => previews.push(proposal)
	);
	editor.receive({ command: 'document', payload: { page, version } });
	return { editor, sent, displayed, previews };
}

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
	const { editor, sent, displayed } = openEditor(page);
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
	assert.deepEqual({ sent, displayed, page }, { sent: [], displayed: [original], page: original });
});

test('快速编辑先乐观显示，逐次确认后才按顺序发送保存、撤销、重做', () => {
	const { editor, sent, displayed } = openEditor();
	editor.edit([updateTitle('客')]);
	editor.edit([updateTitle('客户')]);
	editor.edit([{ type: 'update', id: 'title', patch: { style: { width: '240px' } } }]);
	for (const command of ['save', 'undo', 'redo']) {
		editor.receive({ command });
	}
	assert.deepEqual(sent, [{ command: 'edit', payload: { page: displayed[1], version: 1 } }]);
	const latest = displayed.at(-1).components[0].children[0].children[0];
	assert.deepEqual([latest.title, latest.style.width], ['客户', '240px']);
	editor.receive({ command: 'accepted', payload: { version: 2 } });
	assert.equal(sent.length, 2);
	assert.deepEqual(sent[1], { command: 'edit', payload: { page: displayed.at(-1), version: 2 } });
	editor.receive({ command: 'accepted', payload: { version: 3 } });
	assert.deepEqual(sent.slice(2), [{ command: 'save' }, { command: 'undo' }, { command: 'redo' }]);
});

test('外部修改覆盖过期草稿，旧确认不能提交新文档的编辑或撤销', () => {
	const { editor, sent, displayed } = openEditor();
	editor.edit([updateTitle('局部输入')]);
	editor.edit([updateTitle('待处理')]);
	editor.receive({ command: 'undo' });
	const external = applyPageOperations(createPage(), [updateTitle('文本编辑器修改')]);
	editor.receive({ command: 'document', payload: { page: external, version: 5 } });
	assert.equal(displayed.at(-1), external);
	editor.edit([updateTitle('新内容')]);
	editor.receive({ command: 'save' });
	editor.receive({ command: 'accepted', payload: { version: 2 } });
	assert.deepEqual(sent.map(message => message.payload.version), [1, 5]);
	editor.receive({ command: 'accepted', payload: { version: 6 } });
	assert.deepEqual(sent.slice(2), [{ command: 'save' }]);
});

test('页面文件出错后暂停编辑，收到修正的文档即可恢复', () => {
	const { editor, sent, displayed } = openEditor();
	editor.receive({ command: 'invalid', payload: { message: '找不到变量' } });
	editor.edit([updateTitle('无效输入')]);
	assert.deepEqual([displayed.at(-1), sent], ['找不到变量', []]);
	editor.receive({ command: 'document', payload: { page: createPage(), version: 4 } });
	editor.edit([updateTitle('已恢复')]);
	assert.equal(sent[0].payload.version, 4);
});

test('预览 AI 草稿保持原页面只读，应用或取消只传递意图，文档由宿主更新', () => {
	const { editor, sent, displayed, previews } = openEditor();
	const proposal = { page: applyPageOperations(createPage(), [updateTitle('客户列表')]), version: 1, count: 1 };
	editor.receive({ command: 'proposal', payload: proposal });
	editor.edit([updateTitle('不应提交')]);
	editor.receive({ command: 'undo' });
	editor.respond('cancelProposal');
	editor.receive({ command: 'dismissProposal' });
	editor.receive({ command: 'proposal', payload: proposal });
	editor.respond('applyProposal');
	assert.deepEqual(sent, [{ command: 'cancelProposal' }, { command: 'applyProposal' }]);
	assert.equal(displayed.length, 1);
	editor.receive({ command: 'document', payload: { page: proposal.page, version: 2 } });
	assert.deepEqual(previews, [proposal, undefined, proposal, undefined]);
	assert.equal(displayed.at(-1), proposal.page);
});

test('AI 结果不能跨文档、跨版本或覆盖未确认的编辑', () => {
	const { editor, sent, previews } = openEditor(createPage(), 5);
	const propose = (page, version) => editor.receive({ command: 'proposal', payload: { page, version, count: 1 } });
	propose(createPage('orders'), 5);
	propose(createPage(), 4);
	editor.edit([updateTitle('编辑中')]);
	propose(createPage(), 5);
	assert.deepEqual(previews, []);
	assert.deepEqual(sent.map(message => message.command), ['cancelProposal', 'cancelProposal', 'edit', 'cancelProposal']);
});
