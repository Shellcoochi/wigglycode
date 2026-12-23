/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp, emptyApp } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { planImport } from '../out/projectImport.js';
import { sitePage } from '../out/site.js';
import { writeStarter } from '../out/start.js';

function page(id) {
	return sitePage(id, id, []);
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

/** Use the same disk files as a desktop session, even when simulating a second editor. */
async function project(t, initial = emptyApp()) {
	const root = mkdtempDisposableSync(join(tmpdir(), 'studio-project-'));
	t.after(() => root.remove());
	await writeStarter(root.path, initial);
	const file = name => join(root.path, '.lowcode', name);
	const read = name => readFileSync(file(name), 'utf8');
	const write = (name, text) => writeFileSync(file(name), text);
	return { file, read, write, capture: () => snapshot(root.path) };
}

test('空白工程改名后保存与撤销同步工程清单，保留部署标识', async t => {
	const { read, capture } = await project(t);
	const initial = await capture();
	const manifest = () => JSON.parse(read('project.json'));
	await initial.save(initial.prepare({ ...initial.app, name: '青溪园区服务' }));
	const saved = await capture();
	assert.equal(manifest().name, '青溪园区服务');
	assert.equal(saved.projectId, initial.projectId);
	await saved.restore(initial, initial.pages);
	assert.equal(manifest().name, initial.app.name);
	assert.equal(manifest().id, initial.projectId);
});

function importPages(state, pages) {
	const incoming = archive(pages);
	return state.save(incoming.design, planImport(state.pages, incoming.pages));
}

test('导入保持目标工程身份和连接，撤销与重做同步恢复应用、页面和顺序', async t => {
	const { capture, file, read, write } = await project(t, customerApp());
	const before = await capture();
	const home = page('home');
	await importPages(before, [home]);
	home.dataSources.push({ id: 'api', name: '本地连接', type: 'api', config: { url: 'local-only' } });
	write('pages/home.page.json', JSON.stringify(home));
	const original = await capture();
	const replacement = page('home');
	replacement.meta.name = '新标题';
	await importPages(original, [page('new'), replacement]);
	const current = await capture();
	assert.equal(current.projectId, before.projectId);
	assert.equal(current.pages[1].meta.name, '新标题');
	assert.deepEqual(current.pages.map(value => value.meta.id), ['new', 'home', ...before.pages.map(value => value.meta.id)]);
	assert.doesNotMatch(read('pages/home.page.json'), /local-only/);
	await current.restore(original, original.pages);
	assert.match(read('pages/home.page.json'), /local-only/);
	assert.equal(readdirSync(file('pages')).includes('new.page.json'), false);
	const undone = await capture();
	assert.deepEqual(undone.pages, original.pages);
	await undone.restore(current, current.pages);
	const redone = await capture();
	assert.deepEqual(redone.pages, current.pages);
	await redone.restore(before, before.pages);
	assert.deepEqual((await capture()).app, customerApp());
	assert.deepEqual(readdirSync(file('pages')).sort(), before.pages.map(value => value.meta.id + '.page.json').sort());
});

test('导入碰到清单外文件时回滚已写的替换页、新页，保留同名文件', async t => {
	const { capture, write, read, file } = await project(t);
	await importPages(await capture(), [page('home')]);
	const state = await capture();
	const replacement = page('home');
	replacement.meta.name = '改动标题';
	write('pages/NEW.page.json', '本机文件');
	await assert.rejects(importPages(state, [replacement, page('added'), page('new')]), /标识被占用/);
	state.check();
	assert.equal(read('pages/NEW.page.json'), '本机文件');
	assert.equal(readdirSync(file('pages')).includes('added.page.json'), false);
	assert.equal(readdirSync(file('')).some(item => item.startsWith('.save-')), false);
});

test('外部编辑或删除任一设计文件后，原快照不能保存、导入或撤销', async t => {
	for (const name of ['application.json', 'project.json', 'pages/home.page.json']) {
		const { capture, file, read, write } = await project(t);
		await importPages(await capture(), [page('home')]);
		const state = await capture();
		const changed = read(name).replace('1', '2');
		write(name, changed);
		assert.throws(state.check, /设计已变更/);
		await assert.rejects(importPages(state, [page('new')]), /设计已变更/);
		await assert.rejects(state.restore(state, state.pages), /设计已变更/);
		assert.equal(read(name), changed);
		unlinkSync(file(name));
		await assert.rejects(state.save(state.prepare(state.app)), /设计已变更/);
	}
});

test('保存布局只允许修改当前页面组件；保留本地连接、行尾和再次添加的业务表布局', async t => {
	const { capture, read, write } = await project(t, customerApp());
	const layout = (await capture()).pages[0];
	const name = 'pages/' + layout.meta.id + '.page.json';
	layout.dataSources.push({ id: 'api', name: '本地连接', type: 'api', config: { url: 'local-only' } });
	write(name, JSON.stringify(layout, null, 2).replaceAll('\n', '\r\n'));
	const state = await capture();
	const edited = structuredClone(layout);
	edited.meta.name = '另一页面';
	edited.components[0].title = '手工布局';
	edited.dataSources = [];
	await assert.rejects(state.savePage(page('unknown')), /没有该页面/);
	await state.savePage(edited);
	assert.doesNotMatch(read(name), /(?<!\r)\n/);
	const after = await capture();
	assert.deepEqual(after.pages[0].dataSources, layout.dataSources);
	assert.equal(after.pages[0].meta.name, layout.meta.name);
	assert.equal(after.pages[0].components[0].title, '手工布局');
	await after.save(after.prepare(emptyApp()));
	const blank = await capture();
	await blank.save(blank.prepare(customerApp()));
	assert.deepEqual((await capture()).pages, after.pages);
});

test('表单布局不能移除已绑定的输入框或提交按钮，失败后可直接修正再保存', async t => {
	const { capture } = await project(t, customerApp());
	const state = await capture();
	for (const id of ['submit', 'field_' + state.app.pages[0].fields[0]]) {
		const layout = structuredClone(state.pages[0]);
		const root = layout.components[0];
		root.children = root.children.filter(node => node.id !== id);
		await assert.rejects(state.savePage(layout), /提交按钮和输入绑定/);
		state.check();
	}
	const repaired = structuredClone(state.pages[0]);
	repaired.components[0].title = '可编辑布局';
	await state.savePage(repaired);
	assert.equal((await capture()).pages[0].components[0].title, '可编辑布局');
});

test('拒绝越界或大小写冲突的清单、标识不符的页面、链接文件和链接目录', async t => {
	const { capture, file, read, write } = await project(t);
	await importPages(await capture(), [page('home')]);
	const manifest = JSON.parse(read('project.json'));
	for (const pages of [['../home'], ['Home', 'home']]) {
		write('project.json', JSON.stringify({ ...manifest, pages }));
		await assert.rejects(capture(), /project.json/);
	}
	write('project.json', JSON.stringify(manifest));
	const original = file('pages/home.page.json');
	write('pages/home.page.json', JSON.stringify(page('other')));
	await assert.rejects(capture(), /meta.id/);
	renameSync(original, file('other'));
	symlinkSync(file('other'), original, 'file');
	await assert.rejects(capture(), /普通文件/);
	renameSync(file('pages'), file('old-pages'));
	symlinkSync(file('old-pages'), file('pages'), 'junction');
	await assert.rejects(capture(), /设计目录/);
});
