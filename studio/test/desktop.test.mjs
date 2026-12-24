/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempDisposableSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { compileFunction } from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { customerApp } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { writeStarter } from '../out/start.js';
import { Workspace } from '../out/workspace.js';
import { Studio } from '../out/studio.js';

const assets = join(import.meta.dirname, '..');
const require = createRequire(import.meta.url);

async function eventually(read) {
	for (let attempt = 0; attempt < 150; attempt++) {
		const value = read();
		if (value) { return value; }
		await delay(20);
	}
	assert.fail('未出现预期界面 · ' + read);
}

/**
 * Execute the shipped main, preload and studio bundles. Substitute only Electron's native
 * window, IPC transport and file dialogs. No listener, subprocess or real profile is needed.
 */
function desktop(t, directory, showMessageBox) {
	const app = Object.assign(new EventEmitter(), {
		getAppPath: () => assets, getPath: () => directory, requestSingleInstanceLock: () => true,
		whenReady: () => Promise.resolve(), setName() {}
	});
	const ipcMain = new EventEmitter();
	const handlers = new Map();
	ipcMain.handle = (channel, callback) => handlers.set(channel, callback);
	const errors = [];
	const windows = [];
	const ports = [];
	const execute = (file, electron, process) => compileFunction(readFileSync(join(assets, 'dist', file + '.cjs'), 'utf8'),
		['require', 'process'], { filename: file })(name => name === 'electron' ? electron : require(name), process);
	class BrowserWindow extends EventEmitter {
		static getAllWindows() { return windows; }
		constructor(options) {
			super();
			this.options = options;
			this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
			windows.push(this);
		}
		setTitle(title) { this.title = title; }
		async loadFile(file, { query }) {
			this.window?.close();
			const url = pathToFileURL(file);
			url.search = new URLSearchParams(query).toString();
			const html = readFileSync(file, 'utf8');
			const virtualConsole = new VirtualConsole();
			virtualConsole.on('jsdomError', error => { if (error.type !== 'css parsing') { errors.push(error.message); } });
			const { window } = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
			this.window = window;
			const sender = this.webContents;
			const senderFrame = sender.mainFrame = { url: url.href };
			const ipcRenderer = new EventEmitter();
			ipcRenderer.send = (name, ...args) => ipcMain.emit(name, { sender, senderFrame }, ...structuredClone(args));
			ipcRenderer.invoke = async (name, ...args) => handlers.get(name)({ sender, senderFrame }, ...structuredClone(args));
			sender.send = (name, data) => ipcRenderer.emit(name, {}, structuredClone(data));
			execute('preload', { ipcRenderer, contextBridge: { exposeInMainWorld(name, value) { window[name] = value; } } }, { isMainFrame: true });
			window.Element.prototype.scrollIntoView = () => {};
			window.MessageChannel = class extends MessageChannel {
				constructor() { super(); ports.push(this.port1, this.port2); }
			};
			Object.assign(window, {
				TextDecoder, TextEncoder, structuredClone, CSS: { escape: id => id },
				ResizeObserver: class { observe() {} disconnect() {} },
				matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
			});
			// jsdom does not implement scrolling for the blank iframe that backs the actual canvas.
			const frame = window.HTMLIFrameElement.prototype;
			const { get } = Object.getOwnPropertyDescriptor(frame, 'contentDocument');
			Object.defineProperty(frame, 'contentDocument', { get() {
				const doc = get.call(this);
				if (doc) { doc.defaultView.scrollTo = () => {}; }
				return doc;
			} });
			window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
			window.HTMLDialogElement.prototype.close = function () { this.open = false; };
			window.eval(window.document.querySelector('script').textContent);
		}
	}
	t.after(() => {
		for (const win of windows) { win.window.close(); }
		for (const port of ports) { port.close(); }
	});
	execute('main', {
		app, BrowserWindow, ipcMain,
		Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
		dialog: { showMessageBox, showOpenDialog: async () => ({ canceled: false, filePaths: [directory] }), showErrorBox: (_, text) => errors.push(text) }
	}, process);
	return { windows, errors, handlers };
}

test('独立发行文件在一个窗口内完成模板预览、创建、打开和返回，子框架无法使用工程接口', async t => {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'wiggly-launch-'));
	t.after(() => dir.remove());
	const { windows, errors, handlers } = desktop(t, dir.path);
	const win = await eventually(() => windows[0]);
	const { webPreferences } = win.options;
	assert.equal(webPreferences.sandbox, true);
	assert.equal(webPreferences.contextIsolation, true);
	assert.equal(webPreferences.nodeIntegration, false);
	const button = text => eventually(() => [...win.window.document.querySelectorAll('button')].find(node => node.textContent.includes(text)));
	(await button('门户网站')).click();
	await button('退出预览');
	(await button('使用模板')).click();
	await button('应用与模板');
	const project = await snapshot(dir.path);
	assert.equal(project.app.site.pages.length, 3);
	assert.equal(project.app.tables.length, 0);
	const sender = win.webContents;
	assert.throws(() => handlers.get('terminal')({ sender, senderFrame: { url: sender.mainFrame.url } }, { action: 'open', id: 1 }), /拒绝/);
	assert.throws(() => handlers.get('code')({ sender, senderFrame: { url: sender.mainFrame.url } }, { action: 'open', file: 'design' }), /拒绝/);
	(await button('应用与模板')).click();
	(await button('返回设计')).click();
	(await button('应用与模板')).click();
	(await button('打开应用')).click();
	await button('应用与模板');
	assert.equal(windows.length, 1);
	assert.deepEqual(errors, []);
});

test('工程会话保留草稿和保存历史，拒绝过期修订、外部修改与未登记网址', async t => {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'wiggly-revisions-'));
	t.after(() => dir.remove());
	const root = dir.path;
	const app = customerApp();
	await writeStarter(root, app);
	const workspace = new Workspace(root, await snapshot(root), root);
	const events = [];
	const session = new Studio(workspace, { assets, userData: root, post: event => events.push(event) });
	await session.receive({ command: 'ready' });
	const changed = { ...app, name: '新客户' };
	await session.receive({ command: 'draft', payload: { base: app, app: changed, version: 1 } });
	assert.deepEqual(new Workspace(root, await snapshot(root), root).readDraft().app, changed);
	await session.receive({ command: 'save', payload: { app: changed, version: 1 } });
	assert.equal(workspace.readDraft(), undefined);
	await assert.rejects(session.receive({ command: 'save', payload: { app, version: 1 } }), /更新/);
	await session.receive({ command: 'undo', payload: { version: 2 } });
	assert.equal((await snapshot(root)).app.name, app.name);
	await session.receive({ command: 'redo', payload: { version: 3 } });
	assert.equal((await snapshot(root)).app.name, changed.name);
	writeFileSync(join(root, '.lowcode', 'application.json'), JSON.stringify(app));
	await assert.rejects(session.receive({ command: 'save', payload: { app: changed, version: 4 } }));
	assert.equal(events.filter(event => event.command === 'document').at(-1).payload.app.name, app.name);
	await assert.rejects(session.receive({ command: 'openUrl', payload: { url: 'https://example.org' } }), /链接/);
});


// Explicit opt-in only. The offline suite never spawns an interactive shell.
if (process.env.WIGGLY_TEST_TERMINAL === '1') {
	test('桌面终端经预加载与主进程确认信任，向独立会话传递输入和进程退出码', async t => {
		const dir = mkdtempDisposableSync(join(tmpdir(), 'wiggly terminal '));
		t.after(() => dir.remove());
		const previous = process.env;
		process.env = { ...previous, HOME: dir.path };
		t.after(() => { process.env = previous; });
		process.env.ZDOTDIR = dir.path;
		await writeStarter(dir.path, customerApp());
		let prompts = 0;
		const { windows, errors } = desktop(t, dir.path, async () => ({ response: prompts++ === 0 ? 0 : 1 }));
		const win = await eventually(() => windows[0]);
		const button = text => eventually(() => [...win.window.document.querySelectorAll('button')].find(node => node.textContent === text));
		(await button('打开应用')).click();
		(await button('终端')).click();
		await button('在当前工程打开终端');
		const bridge = win.window.wiggly;
		const open = id => bridge.terminal({ action: 'open', id, cols: 80, rows: 24 });
		await assert.rejects(open(1));
		assert.equal(prompts, 1);
		const events = [];
		const unsubscribe = bridge.onTerminal(event => events.push(event));
		try {
			await open(1);
			await open(2);
			assert.equal(prompts, 2);
			await bridge.terminal({ action: 'close', id: 2 });
			await bridge.terminal({ action: 'resize', id: 1, cols: 97, rows: 31 });
			await bridge.terminal({ action: 'input', id: 1, data: 'pwd -P; stty size; exit 7\r' });
			const end = await eventually(() => events.find(event => event.id === 1 && 'exitCode' in event));
			assert.equal(end.exitCode, 7);
			const output = events.filter(event => event.id === 1).map(event => event.data).join('');
			assert.ok(output.includes(realpathSync(dir.path)));
			assert.match(output, /31 97/);
			assert.deepEqual(errors, []);
		} finally {
			unsubscribe();
			win.webContents.emit('destroyed');
		}
	});
}
