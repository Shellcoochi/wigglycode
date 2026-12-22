/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempDisposableSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp } from '../out/application.js';

// Exercise the actual Studio command dispatcher with editor buffers and delivery adapters in memory.
const hooks = registerHooks({
	resolve(name, context, next) {
		return name === 'vscode'
			? { url: new URL('./projectImport.vscode.mjs', import.meta.url).href, format: 'module', shortCircuit: true }
			: next(name, context);
	}
});
const require = createRequire(import.meta.url);
const { Studio } = require('../out/studio.js');
const { writeStarter } = require('../out/start.js');
const { storefront } = require('../out/starters.js');
const { portalTemplate } = require('../out/site.js');
const { emptyApp } = require('../out/application.js');
const { LowCodeProjectProvider } = require('../out/lowCodeProjectProvider.js');
const { workspace, window, CancellationError } = require('vscode');
hooks.deregister();

test('首次创建写入网站与表单，重复选择同一目录不会覆盖已有工程', async t => {
	for (const app of [{ ...emptyApp(), site: portalTemplate() }, storefront()]) {
		const root = mkdtempDisposableSync(join(tmpdir(), 'studio-create-'));
		t.after(() => root.remove());
		const read = file => JSON.parse(readFileSync(join(root.path, '.lowcode', file), 'utf8'));
		await writeStarter(root.path, app);
		const manifest = read('project.json');
		assert.deepEqual(manifest.pages, app.tables.map(table => 'form_' + table.id));
		for (const id of manifest.pages) {
			assert.equal(read('pages/' + id + '.page.json').meta.id, id);
		}
		await assert.rejects(writeStarter(root.path, customerApp()), { code: 'EEXIST' });
		assert.deepEqual(read('application.json'), app);
		assert.deepEqual(read('project.json'), manifest);
	}
});

function fixture(t) {
	const root = mkdtempDisposableSync(join(tmpdir(), 'studio-deploy-'));
	t.after(() => root.remove());
	const app = customerApp();
	const project = { id: randomUUID(), version: '1.0.0', name: '客户', pages: [] };
	const manifest = { version: 1, getText: () => JSON.stringify(project) };
	const document = { uri: { path: 'application.json' }, version: 2, getText: () => JSON.stringify(app) };
	const target = { directory: join(root.path, 'release'), port: 3060, projectId: project.id };
	const store = new Map([['wigglycode.target', target]]);
	const extensionPath = join(import.meta.dirname, '..');
	const context = { extensionPath, extensionUri: { path: extensionPath }, workspaceState: store };
	Object.assign(workspace, {
		isTrusted: true, textDocuments: [], onDidChangeTextDocument() {}, openTextDocument: () => manifest,
		applyEdit: () => assert.fail('部署操作不能保存设计')
	});
	window.showWarningMessage = () => assert.fail('不应请求确认');
	const messages = [];
	const panel = {
		onDidChangeViewState() {}, onDidDispose() {},
		webview: { asWebviewUri: uri => uri.path, onDidReceiveMessage() {}, postMessage: message => messages.push(message) }
	};
	const projects = { folder: { uri: { fsPath: root.path } }, load: LowCodeProjectProvider.prototype.load };
	const runtime = {};
	const studio = new Studio(context, { projects }, runtime, { appendLine() {} }, document, panel);
	const stylesheet = /name="application-stylesheet" content="data:text\/css;base64,([^"]+)"/.exec(panel.webview.html);
	assert.deepEqual(Buffer.from(stylesheet[1], 'base64'), readFileSync(join(extensionPath, 'webview-dist/app.css')));
	studio.remote = {};
	const send = (command, payload) => studio.receive(command, payload);
	const latest = command => messages.findLast(item => item.command === command).payload;
	return { store, project, manifest, target, runtime, remote: studio.remote, send, latest, document, payload: { app, version: document.version } };
}

test('重开工作台只恢复本工程的目标，手动刷新才查询 SSH，远端地址不作为本机入口', async t => {
	const { store, target, remote, send, latest, project } = fixture(t);
	const destination = { alias: 'demo', projectId: target.projectId, port: target.port };
	store.set('wigglycode.target', destination);
	await send('ready');
	assert.equal(latest('deployment').remote, true);
	assert.equal(latest('deployment').status, undefined);
	remote.inspectDeployment = async request => {
		assert.deepEqual(request, destination);
		return { state: 'running', active: { version: 'v1' } };
	};
	await send('inspectDeployment');
	assert.equal(latest('deployment').status.state, 'running');
	assert.equal(latest('status').url, undefined);
	project.id = randomUUID();
	await send('ready');
	assert.equal(latest('deployment'), null);
	await assert.rejects(send('stopDeployment'), /配置部署目标/);
});

test('未保存的工程标识和旧版临时标识不能绑定部署目录', async t => {
	const { send, manifest, payload } = fixture(t);
	manifest.isDirty = true;
	await assert.rejects(send('preflight', payload), /先保存工程清单/);
	manifest.isDirty = false;
	manifest.getText = () => JSON.stringify({ version: '0.0.1', name: '旧工程', pages: [] });
	await assert.rejects(send('configureTarget'), /先保存工程清单/);
	await assert.rejects(send('deploy', payload), /先保存工程清单/);
});

test('部署预检呈现迁移阻断，确认发布前复核文档，确认后沿用同一份已检查的文件', async t => {
	const { target, runtime, send, latest, document, payload } = fixture(t);
	const active = { id: randomUUID(), version: 'v1', data: '原数据库' };
	const previous = { id: randomUUID(), version: 'v1', data: '历史库' };
	runtime.inspectDeployment = async () => ({ state: 'running', active, previous });
	let stage;
	let blocked = ['不能自动删除字段'];
	runtime.preflight = async (directory, requested) => {
		assert.deepEqual(requested, target);
		stage = directory;
		return { sql: ['ALTER TABLE customers ADD COLUMN source TEXT'], blocked };
	};
	await send('preflight', payload);
	const report = latest('status');
	assert.equal(report.operation, 'preflight');
	assert.equal(report.kind, 'error');
	assert.match(report.details, /原数据库[\s\S]+不能自动删除字段/);
	assert.equal(existsSync(stage), false);
	await send('deploy', payload);
	assert.equal(latest('status').kind, 'error');
	blocked = [];
	window.showWarningMessage = (_, { detail }, button) => {
		assert.match(detail, /ALTER TABLE/);
		document.version++;
		return button;
	};
	await assert.rejects(send('deploy', payload), /设计已变更/);
	assert.equal(existsSync(stage), false);
	payload.version = document.version;
	window.showWarningMessage = (_, options, button) => button;
	runtime.deploy = async (directory, requested, expected) => {
		assert.equal(directory, stage);
		assert.equal(readFileSync(join(directory, 'version.txt'), 'utf8').trim(), report.version);
		assert.deepEqual(requested, target);
		assert.deepEqual(expected, { active: active.id, previous: previous.id });
		return { version: report.version, url: 'http://127.0.0.1:3060', port: 3060 };
	};
	await send('deploy', payload);
	assert.equal(latest('status').version, report.version);
	assert.equal(existsSync(stage), false);
});

test('回滚确认区分同一版本的两个快照，取消不执行，失败后重新读取服务状态', async t => {
	const { send, latest, runtime, target, project } = fixture(t);
	project.pages.push('form_invalid');
	const active = { id: randomUUID(), version: 'v1', data: '当前库' };
	const previous = { id: randomUUID(), version: 'v1', data: '之前的库' };
	let state = 'running';
	runtime.inspectDeployment = async () => ({ state, active, previous });
	window.showWarningMessage = () => undefined;
	await assert.rejects(send('rollback'), CancellationError);
	window.showWarningMessage = (_, { detail }, button) => {
		assert.match(detail, /当前库[\s\S]+之前的库/);
		return button;
	};
	runtime.rollback = async (requested, expected) => {
		assert.deepEqual(requested, target);
		assert.deepEqual(expected, { active: active.id, previous: previous.id });
		state = 'stopped';
		throw new Error('模拟恢复失败');
	};
	await assert.rejects(send('rollback'), /模拟恢复失败/);
	assert.equal(latest('deployment').status.state, 'stopped');
	assert.equal(latest('deployment').url, undefined);
});
