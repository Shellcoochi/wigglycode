/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import { readFileSync } from 'node:fs';

// Exercise the actual React controls. Only the operating-system bridge and unavailable DOM APIs are simulated.
const root = join(import.meta.dirname, '..');
const stylesheet = readFileSync(join(root, 'webview-dist/app.css'));
const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act } from 'react';
			import { createRoot } from 'react-dom/client';
			import { FormEditor } from './webview-ui/src/index';
			import { ModelSettings } from './webview-ui/src/studio/ModelSettings';
			import { customerApp } from './src/application';
			import { materialize } from './src/forms';
			const root = createRoot(document.getElementById('root'));
			const close = () => root.unmount();
			const design = materialize(customerApp());
			window.renderForm = save => act(async () => root.render(
				<FormEditor design={design} page={design.forms.customers} save={save} close={close} />
			));
			window.renderSettings = () => act(async () => root.render(<ModelSettings onClose={close} />));
			window.simulate = action => act(async () => action());
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

function setup(t, bridge) {
	const resources = '<meta name="application-stylesheet" content="data:text/css;base64,' + stylesheet.toString('base64') + '">';
	const virtualConsole = new VirtualConsole();
	// jsdom does not yet implement CSS layers. Check the embedded bytes instead of stylesheet layout.
	virtualConsole.on('jsdomError', error => {
		if (error.type !== 'css parsing') { throw error; }
	});
	const { window } = new JSDOM(resources + '<div id="root"></div>', { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
	window.TextDecoder = TextDecoder;
	const frame = window.HTMLIFrameElement.prototype;
	const { get } = Object.getOwnPropertyDescriptor(frame, 'contentDocument');
	Object.defineProperty(frame, 'contentDocument', { get() {
		const document = get.call(this);
		if (document) {
			const view = document.defaultView;
			view.scrollTo = () => {};
			view.HTMLDialogElement.prototype.showModal = window.HTMLDialogElement.prototype.showModal;
			view.HTMLDialogElement.prototype.close = window.HTMLDialogElement.prototype.close;
		}
		return document;
	} });
	const channels = [];
	window.MessageChannel = class extends MessageChannel {
		constructor() { super(); channels.push(this); }
	};
	t.after(() => {
		window.close();
		for (const { port1, port2 } of channels) { port1.close(); port2.close(); }
	});
	window.IS_REACT_ACT_ENVIRONMENT = true;
	window.CSS = { escape: id => id };
	window.structuredClone = structuredClone;
	window.ResizeObserver = class { observe() {} disconnect() {} };
	window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	window.wiggly = bridge;
	window.eval(bundle.outputFiles[0].text);
	const find = query => window.document.querySelector(query);
	const button = title => [...window.document.querySelectorAll('button')].find(button => button.textContent === title || button.title === title);
	const edit = (element, value) => window.simulate(() => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
		element.dispatchEvent(new window.Event('input', { bubbles: true }));
	});
	const click = title => window.simulate(() => button(title).click());
	return { window, find, button, edit, click };
}

test('表单设计内可直接插入、撤销、重做、预览、保存，未保存退出时可取消或放弃', async t => {
	const dirty = [];
	const saved = [];
	const { window, find, button, click } = setup(t, { setEditorDirty: value => dirty.push(value) });
	await window.renderForm(async page => { saved.push(page); });
	assert.ok(find('#root').inert);
	assert.ok(button('保存表单').disabled);
	await click('按钮');
	assert.equal(dirty.at(-1), true);
	await click('撤销');
	assert.equal(dirty.at(-1), false);
	await click('重做');
	await click('预览');
	assert.equal(find('.form-palette'), null);
	const preview = find('iframe').contentDocument;
	assert.ok(preview.querySelector('style').textContent.startsWith(stylesheet.toString()));
	assert.ok(preview.querySelector('dialog[open] .record-form [data-field="name"]'));
	assert.match(preview.querySelector('.record-form').textContent, /按钮/);
	await click('结构');
	assert.match(find('pre').textContent, /按钮/);
	await click('设计');
	await click('返回设计');
	await click('继续编辑');
	assert.equal(saved.length, 0);
	await click('保存表单');
	assert.equal(dirty.at(-1), false);
	assert.equal(saved[0].components[0].children.at(-1).componentName, 'Button');
	await click('撤销');
	await click('返回设计');
	await click('放弃修改');
	assert.equal(dirty.at(-1), false);
	assert.equal(saved.length, 1);
	assert.equal(find('[data-form-editor]'), null);
	assert.equal(find('#root').inert, false);
});

test('表单 AI 修改先预览，取消不落盘，保存失败仍保留可编辑的工作副本', async t => {
	const { window, find, button, edit, click } = setup(t, {
		setEditorDirty() {},
		async proposePage(page, prompt) {
			assert.equal(prompt, '更新按钮文案');
			return [{ type: 'update', id: 'submit', patch: { props: { children: '确认提交' } } }];
		}
	});
	await window.renderForm(async () => { throw new Error('外部修改冲突'); });
	await click('AI 调整');
	await edit(find('textarea'), '更新按钮文案');
	await click('生成预览');
	assert.match(find('iframe').contentDocument.querySelector('.record-form').textContent, /确认提交/);
	await click('取消');
	assert.ok(button('保存表单').disabled);
	await click('AI 调整');
	await click('生成预览');
	await click('应用更改');
	await click('保存表单');
	assert.match(find('.form-error').textContent, /外部修改冲突/);
	assert.equal(find('[data-node-id=submit]').textContent, '确认提交');
	await click('返回设计');
	await click('放弃修改');
});

test('密钥不回填，更换接口清空输入，保存后才能测试，删除需要确认', async t => {
	const calls = [];
	const saved = { endpoint: 'https://model.example.org/v1/chat/completions', model: 'sample' };
	const { window, find, button, edit, click } = setup(t, {
		async configureModel(command) {
			calls.push(command);
			if (command.action === 'delete') { return { endpoint: '', model: '' }; }
			return saved;
		}
	});
	await window.renderSettings();
	const key = find('input[type=password]');
	assert.equal(key.value, '');
	assert.ok(button('保存配置').disabled);
	assert.ok(!button('测试连接').disabled);
	await edit(key, 'fake-key');
	assert.ok(button('测试连接').disabled);
	assert.ok(!button('保存配置').disabled);
	await edit(find('input[type=url]'), 'https://changed.example.org/');
	assert.equal(key.value, '');
	assert.ok(button('保存配置').disabled);
	await edit(key, 'new-fake-key');
	await click('保存配置');
	assert.equal(key.value, '');
	assert.equal(calls.at(-1).apiKey, 'new-fake-key');
	await click('测试连接');
	await click('删除配置');
	await click('取消');
	assert.equal(calls.at(-1).action, 'test');
	await click('删除配置');
	await click('确认删除');
	assert.equal(calls.at(-1).action, 'delete');
	assert.equal(button('测试连接'), undefined);
	await click('关闭');
	assert.equal(find('dialog'), null);
});
