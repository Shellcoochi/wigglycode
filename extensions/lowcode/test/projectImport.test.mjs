/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import { emptyApp } from '../out/application.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { planImport } from '../out/projectImport.js';

// Provide only the document and edit API used by snapshot. Inspect the actual single edit
// submitted by the host, without opening an editor or executing any imported code.
const hooks = registerHooks({
	resolve(name, context, next) {
		return name === 'vscode'
			? { url: new URL('./projectImport.vscode.mjs', import.meta.url).href, format: 'module', shortCircuit: true }
			: next(name, context);
	}
});
const require = createRequire(import.meta.url);
const { snapshot } = require('../out/applicationProject.js');
const { workspace } = require('vscode');
const { newPage, serialize } = require('../out/lowCodeProjectProvider.js');
hooks.deregister();

function page(id) {
	const value = newPage(id);
	value.meta.id = id;
	return value;
}

function archive(pages) {
	return parseDesignArchive(exportDesign(materialize(emptyApp()), pages));
}

test('导入顺序优先，本机独有页面排在末尾，未变化的页面不丢失本地连接', () => {
	const home = page('home');
	home.dataSources.push({ id: 'api', name: '活动接口', type: 'api', config: { headers: { Authorization: 'local-only' } } });
	const local = [page('notes'), home];
	const next = archive([home, page('new')]);
	const plan = planImport(local, next.pages);
	assert.deepEqual(plan.order, ['home', 'new', 'notes']);
	assert.deepEqual(plan.changes.map(p => p.meta.id), ['new']);
	assert.doesNotMatch(plan.summary, /活动接口/);
	next.pages[0].meta.name = '改版';
	const changed = planImport(local, next.pages);
	assert.match(changed.summary, /home.*活动接口/);
	assert.doesNotMatch(JSON.stringify(changed), /local-only/);
	assert.equal(home.dataSources[0].config.headers.Authorization, 'local-only');
	assert.throws(() => planImport(local, [page('Home')]), /大小写冲突/);
});

function project() {
	const documents = new Map();
	const edits = [];
	function open(path, value) {
		const doc = {
			version: 1, uri: { path }, isDirty: false, text: serialize(value),
			positionAt: offset => offset, getText() { return this.text; }, async save() { this.isDirty = false; return true; }
		};
		documents.set(path, doc);
		return doc;
	}
	const app = open('application.json', emptyApp());
	const old = open('pages/home.page.json', page('home'));
	const manifest = { id: 'local', name: '目标工程', version: '1.0.0', pages: ['home'] };
	const document = open('project.json', manifest);
	const projects = {
		folder: { uri: { path: '/workspace' } },
		load: () => ({ project: manifest, document, version: 1 }),
		pageUri: id => ({ path: 'pages/' + id + '.page.json' })
	};
	workspace.openTextDocument = uri => documents.get(uri.path);
	workspace.fs = { readDirectory: () => [['home.page.json', 1]] };
	workspace.applyEdit = async edit => {
		edits.push(edit.entries);
		for (const [path, text] of edit.entries) {
			const doc = documents.get(path);
			if (doc) { doc.text = text; doc.isDirty = true; }
		}
		return true;
	};
	return { app, old, document, edits, capture: scope => snapshot(projects, app, 1, scope) };
}

test('仅导入页面也一次提交，清单沿用目标工程身份，普通生成不打开独立画布', async () => {
	const { capture, document, old, edits } = project();
	assert.equal((await capture()).pages.length, 0);
	const state = await capture('project');
	const updated = structuredClone(state.pages[0]);
	updated.meta.name = '新标题';
	const incoming = archive([page('new'), updated]);
	await state.save(incoming.design, planImport(state.pages, incoming.pages));
	assert.equal(edits.length, 1);
	assert.deepEqual(edits[0].map(([path]) => path), ['pages/new.page.json', 'pages/home.page.json', 'project.json']);
	assert.deepEqual(JSON.parse(document.text), { id: 'local', name: '目标工程', version: '1.0.0', pages: ['new', 'home'] });
	assert.equal(JSON.parse(old.text).meta.name, '新标题');
	assert.equal(old.isDirty, false);
});

test('拒绝未保存的更改、确认期间的新版本和清单外同名文件，均不提交任何编辑', async () => {
	for (const reason of ['dirty', 'revision', 'collision']) {
		const { capture, old, edits } = project();
		const state = await capture('project');
		const incoming = archive([page('new'), page('home')]);
		incoming.pages[1].meta.name = '改动标题';
		if (reason === 'dirty') { old.isDirty = true; }
		if (reason === 'revision') { old.version++; }
		if (reason === 'collision') { workspace.fs.readDirectory = () => [['NEW.page.json', 1]]; }
		await assert.rejects(state.save(incoming.design, planImport(state.pages, incoming.pages)), /先保存|设计已变更|标识被占用/);
		assert.equal(edits.length, 0);
	}
});
