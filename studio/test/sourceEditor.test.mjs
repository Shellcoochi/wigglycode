/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { businessFile, customFile } from '../out/generation.js';
import { SourceEditor } from '../out/sourceEditor.js';

const design = '.lowcode/application.json';
const generated = '.wiggly/generated/';

function fixture(t) {
	const root = mkdtempDisposableSync(join(tmpdir(), 'wiggly-code-'));
	t.after(() => root.remove());
	const editor = new SourceEditor(root.path, join(import.meta.dirname, '..'));
	const path = name => join(root.path, name);
	function write(name, text) {
		mkdirSync(dirname(path(name)), { recursive: true });
		writeFileSync(path(name), text);
	}
	write(design, '{"name":"小店"}\n');
	return { root: root.path, path, write, editor, open: file => editor.handle({ action: 'open', file }) };
}

test('查看工程不会写入校验文件；只有主动保存才创建文件，外部修改后拒绝覆盖', async t => {
	const { path, editor, open, write } = fixture(t);
	const first = await open('validation');
	assert.equal(first.revision, null);
	assert.match(first.text, /export function validate/);
	assert.equal(existsSync(path(customFile)), false);
	const save = (revision, text) => editor.handle({ action: 'save', file: 'validation', revision, text });
	const saved = await save(first.revision, first.text);
	assert.deepEqual(await open('validation'), saved);
	await assert.rejects(save(null, '并发写'), /外部修改/);
	const next = await save(saved.revision, 'export function validate() { return "请检查"; }');
	assert.equal(readFileSync(path(customFile), 'utf8'), next.text);
	write(customFile, '外部写入');
	await assert.rejects(save(next.revision, '旧版'), /外部修改/);
	assert.equal(readFileSync(path(customFile), 'utf8'), '外部写入');
});

test('设计文件只读，校验模块无法指定保存路径，不接受指向其他文件的链接', async t => {
	const { path, open, editor } = fixture(t);
	const before = await open('design');
	assert.equal(before.text, '{"name":"小店"}\n');
	await assert.rejects(editor.handle({ action: 'save', file: 'validation', text: '改写', path: design, revision: null }));
	symlinkSync(path('.lowcode'), path('custom'), 'junction');
	await assert.rejects(open('validation'), /链接/);
	await assert.rejects(editor.handle({ action: 'save', file: 'validation', text: '新建', revision: null }), /链接/);
	assert.deepEqual(await open('design'), before);
	assert.equal(existsSync(path('.lowcode/validate.mjs')), false);
});

test('业务函数独立保存和检查冲突，拒绝任意写入目标和硬链接', async t => {
	const { editor, path, write, open } = fixture(t);
	const blank = await open('business');
	assert.equal(blank.path, businessFile);
	assert.match(blank.text, /export type Check/);
	assert.equal(existsSync(path(businessFile)), false);
	const command = { action: 'save', file: 'business', revision: null, text: blank.text };
	for (const file of ['design', 'generated', '../outside', 'custom/business.mts']) {
		await assert.rejects(editor.handle({ ...command, file }));
	}
	const saved = await editor.handle(command);
	assert.deepEqual(await open('business'), saved);
	assert.equal(existsSync(path(customFile)), false);
	write(businessFile, 'export const rules = [];');
	await assert.rejects(editor.handle({ ...command, revision: saved.revision }), /业务函数已在外部修改/);
	linkSync(path(businessFile), path('other'));
	await assert.rejects(open('business'), /链接/);
});

test('生成源码覆盖前后端文件，清单也不能授权访问凭据、链接或越界路径', async t => {
	const { path, editor, write } = fixture(t);
	const read = file => editor.handle({ action: 'generated', path: file });
	await assert.rejects(read(), /生成源码/);
	const frontend = 'frontend/webview-ui/src/ApplicationView.tsx';
	const files = ['server.mjs', frontend, '.env', '../outside', 'frontend/src/../../bad.ts', 'frontend/src/link/child.ts'];
	write(generated + '.wiggly-files.json', JSON.stringify(Object.fromEntries(files.map(name => [name, 'entry']))));
	write(generated + 'server.mjs', 'server');
	write(generated + frontend, 'view');
	mkdirSync(path(generated + 'frontend/src'));
	symlinkSync(path('.lowcode'), path(generated + 'frontend/src/link'), 'junction');
	assert.equal((await read()).text, 'server');
	assert.equal((await read(frontend)).text, 'view');
	for (const name of files.slice(2)) { await assert.rejects(read(name), /构建清单|链接/); }
});

test('Git 只读比较已保存设计与校验，不运行仓库的过滤器或文件监视器', async t => {
	const { root, path, write, open } = fixture(t);
	const git = (...args) => execFileSync('git', args, {
		cwd: root,
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' }
	});
	assert.match((await open('git')).text, /没有独立的 Git/);
	git('init', '-q');
	assert.match((await open('git')).text, /工作区 · 新增/);
	git('add', design);
	git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
	assert.match((await open('git')).text, /无改动/);
	write(design, '{"name":"门户"}\n');
	git('add', design);
	write(design, '{"name":"新门户"}\n');
	write(customFile, 'export function validate() {}');
	write(businessFile, 'export const rules = [];');
	write('.gitattributes', '*.json filter=local');
	git('config', 'filter.local.clean', 'touch filter-ran && cat');
	git('config', 'core.fsmonitor', 'touch monitor-ran; echo');
	const { text } = await open('git');
	assert.match(text, /已暂存 · 修改 · .lowcode\/application.json/);
	assert.match(text, /工作区 · 修改 · .lowcode\/application.json/);
	assert.match(text, /工作区 · 新增 · custom\/validate.mjs/);
	assert.match(text, /工作区 · 新增 · custom\/business.mts/);
	assert.match(text, /-{"name":"小店"}/);
	assert.match(text, /\+{"name":"新门户"}/);
	assert.equal(existsSync(path('filter-ran')), false);
	assert.equal(existsSync(path('monitor-ran')), false);
});

test('代码面板切换时可保留草稿，快捷键保存后发生冲突不丢失输入，设计文件只读', async t => {
	const { editor, path, write } = fixture(t);
	const { window } = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true });
	const channels = [];
	window.MessageChannel = class extends MessageChannel {
		constructor() { super(); channels.push(this); }
	};
	t.after(() => {
		window.close();
		for (const { port1, port2 } of channels) { port1.close(); port2.close(); }
	});
	// JSDOM has no geometry. A test transaction goes through the real CodeMirror view and IPC handler.
	window.requestAnimationFrame = () => 1;
	window.IS_REACT_ACT_ENVIRONMENT = true;
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	const dirty = [];
	window.wiggly = { code: command => editor.handle(command), setEditorDirty: value => dirty.push(value) };
	const root = join(import.meta.dirname, '..');
	const bundle = buildSync({
		stdin: {
			resolveDir: root, loader: 'tsx', contents: `
				import { act } from 'react';
				import { createRoot } from 'react-dom/client';
				import { EditorView } from 'codemirror';
				import { CodePanel } from './webview-ui/src/studio/CodePanel';
				const root = createRoot(document.getElementById('root'));
				window.renderPanel = app => act(async () => root.render(<CodePanel app={app} file="validation" close={() => root.unmount()} />));
				window.view = () => EditorView.findFromDOM(document.querySelector('.cm-content'));
				window.simulate = action => act(async () => { action(); });
			`
		},
		bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
		alias: { '@': join(root, 'webview-ui/src') }
	});
	window.eval(bundle.outputFiles[0].text);
	const click = label => window.simulate(() => [...window.document.querySelectorAll('button')].find(button => button.textContent === label).click());
	const insert = text => window.simulate(() => window.view().dispatch({ changes: { from: 0, insert: text } }));
	const label = '名称");\nthrow new Error("字段标签不得作为代码执行"); //';
	await window.renderPanel({ tables: [{ id: 'events', name: '活动', fields: [{ id: 'name', label }] }] });
	await insert('// 测试\n');
	assert.equal(dirty.at(-1), true);
	await click('应用设计');
	await click('继续编辑');
	assert.match(window.view().state.doc.toString(), /测试/);
	await window.simulate(() => window.view().contentDOM.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 's', ctrlKey: true, bubbles: true, cancelable: true
	})));
	assert.equal(dirty.at(-1), false);
	assert.match(readFileSync(path(customFile), 'utf8'), /测试/);
	await insert('// 新草稿\n');
	write(customFile, '外部改动');
	await click('保存模块');
	assert.match(window.document.querySelector('[role=alert]').textContent, /外部修改/);
	assert.match(window.view().state.doc.toString(), /新草稿/);
	await click('应用设计');
	await click('放弃修改');
	assert.equal(dirty.at(-1), false);
	assert.equal(window.view().state.readOnly, true);
	await click('业务函数');
	const field = window.document.querySelector('[aria-label="业务函数字段"]');
	await window.simulate(() => {
		field.value = 'events.name';
		field.dispatchEvent(new window.Event('change', { bubbles: true }));
	});
	await click('插入非空校验示例');
	assert.equal(dirty.at(-1), true);
	await click('保存模块');
	const { rules } = await import(pathToFileURL(path(businessFile)));
	assert.equal(rules.length, 1);
	assert.equal(rules[0].fieldId, 'name');
	assert.equal(rules[0].check(' '), '请填写' + label);
	assert.equal(rules[0].check(false), undefined);
	assert.equal(readFileSync(path(customFile), 'utf8'), '外部改动');
	await click('关闭');
	assert.equal(window.document.querySelector('dialog'), null);
});
