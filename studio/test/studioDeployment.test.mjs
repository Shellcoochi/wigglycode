/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp, emptyApp } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { Delivery } from '../out/delivery.js';
import { hash } from '../out/generation.js';
import { Publish } from '../out/publish.js';
import { portalTemplate } from '../out/site.js';
import { writeStarter } from '../out/start.js';
import { storefront } from '../out/starters.js';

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

/** Real project files and generated sources, with no network listeners, desktop UI or SSH connections. */
async function fixture(t) {
	const temp = mkdtempDisposableSync(join(tmpdir(), 'studio-deploy-'));
	t.after(() => temp.remove());
	const root = join(temp.path, '项目');
	mkdirSync(root);
	await writeStarter(root, customerApp());
	const project = await snapshot(root);
	const destination = { directory: join(temp.path, 'release'), port: 3060 };
	const target = { ...destination, projectId: project.projectId };
	const messages = [];
	const runtime = {};
	const options = {
		root, assets: join(import.meta.dirname, '..'), userData: join(temp.path, 'settings'),
		projectId: project.projectId, runtime,
		log: assert.fail, confirm: assert.fail, exportFile: assert.fail,
		status: (kind, message, extra) => messages.push({ kind, message, ...extra }),
		deployment: view => { options.latestView = view; },
		configureTarget: async () => destination
	};
	const studio = new Publish(options);
	await studio.restore();
	assert.equal(options.latestView, null);
	const build = command => studio.build(command, project.prepare(project.app), project.check);
	return { root, studio, options, runtime, target, build, latest: () => messages.at(-1) };
}

test('只有同目录同工程可恢复部署目标，手动刷新才查询 SSH，远端地址不作为本机入口', async t => {
	const { studio, options, target, latest } = await fixture(t);
	const destination = { alias: 'demo', port: target.port };
	options.configureTarget = async current => {
		assert.deepEqual(current, { directory: options.root + '-deploy', port: 3000 });
		return destination;
	};
	await studio.manage('configureTarget');
	const restored = new Publish(options);
	const inspect = t.mock.method(restored.remote, 'inspectDeployment', async request => {
		assert.deepEqual(request, { ...destination, projectId: target.projectId });
		return { state: 'running', active: { version: 'v1' } };
	});
	await restored.restore();
	assert.equal(options.latestView.remote, true);
	assert.equal(options.latestView.status, undefined);
	assert.equal(inspect.mock.callCount(), 0);
	await restored.manage('inspectDeployment');
	assert.equal(options.latestView.status.state, 'running');
	assert.equal(latest().url, undefined);
	for (const change of [{ root: options.root + '-copy' }, { projectId: randomUUID() }]) {
		const other = new Publish({ ...options, ...change });
		await other.restore();
		assert.equal(options.latestView, null);
		await assert.rejects(other.manage('stopDeployment'), /配置部署目标/);
	}
});

test('拒绝工程内目录、错误端口和伪造的目标标识，保留上次有效部署位置', async t => {
	const { studio, root, options, target } = await fixture(t);
	await studio.manage('configureTarget');
	for (const invalid of [
		{ directory: root }, { directory: join(root, 'release') }, { directory: '../部署目录' },
		{ alias: '-F' }, { alias: 'server', port: 65536 }, { alias: 'server', port: 0 },
		{ alias: 'server', projectId: randomUUID() }, { alias: 'server', directory: target.directory }
	]) {
		options.configureTarget = async () => ({ port: 3000, ...invalid });
		await assert.rejects(studio.manage('configureTarget'));
	}
	await new Publish(options).restore();
	assert.equal(options.latestView.location, target.directory);
	assert.equal(options.latestView.port, target.port);
});

test('首次发布禁止经上层符号链接在工程中创建部署目录', async t => {
	const { studio, root, options, target } = await fixture(t);
	symlinkSync(root, target.directory, 'junction');
	options.configureTarget = async () => ({ port: target.port, directory: join(target.directory, 'release') });
	await assert.rejects(studio.manage('configureTarget'), /工程目录之外/);
	assert.equal(existsSync(join(root, 'release')), false);
});

test('部署预检呈现迁移阻断，确认发布前复核文档，确认后沿用同一份已检查的文件', async t => {
	const { root, target, runtime, build, latest, options } = await fixture(t);
	const modules = { validation: hash(readFileSync(join(options.assets, 'runtime/validate.mjs'))), business: hash('旧扩展') };
	const active = { id: randomUUID(), version: 'v1', data: '原数据库', modules };
	const previous = { id: randomUUID(), version: 'v1', data: '历史库' };
	runtime.inspectDeployment = async () => ({ state: 'running', active, previous });
	let stage;
	let blocked = ['不能自动删除字段'];
	runtime.preflight = async (directory, requested) => {
		assert.deepEqual(requested, target);
		stage = directory;
		return { sql: ['ALTER TABLE customers ADD COLUMN source TEXT'], blocked };
	};
	await build('preflight');
	const report = latest();
	assert.equal(report.operation, 'preflight');
	assert.equal(report.kind, 'error');
	assert.match(report.details, /原数据库[\s\S]+不能自动删除字段/);
	assert.match(report.details, /业务函数将恢复为内置模板/);
	assert.doesNotMatch(report.details, /校验模块将恢复|旧扩展/);
	assert.equal(existsSync(stage), false);
	await build('deploy');
	assert.equal(latest().kind, 'error');
	blocked = [];
	const file = join(root, '.lowcode', 'application.json');
	const before = readFileSync(file, 'utf8');
	options.confirm = async (_, button, detail) => {
		assert.equal(button, '发布');
		assert.match(detail, /ALTER TABLE/);
		assert.match(detail, /业务函数将恢复为内置模板/);
		writeFileSync(file, before + '\n');
	};
	await assert.rejects(build('deploy'), /设计已变更/);
	assert.equal(existsSync(stage), false);
	writeFileSync(file, before);
	options.confirm = async () => {};
	runtime.deploy = async (directory, requested, expected) => {
		assert.equal(directory, stage);
		assert.equal(readFileSync(join(directory, 'version.txt'), 'utf8').trim(), report.version);
		assert.deepEqual(requested, target);
		assert.deepEqual(expected, { active: active.id, previous: previous.id });
		return { version: report.version, url: 'http://127.0.0.1:3060', port: 3060 };
	};
	await build('deploy');
	assert.equal(latest().version, report.version);
	assert.equal(existsSync(stage), false);
});

test('回滚确认区分同一版本的两个快照，取消不执行，失败后重新读取服务状态', async t => {
	const { studio, options, runtime, target } = await fixture(t);
	await studio.manage('configureTarget');
	const active = { id: randomUUID(), version: 'v1', data: '当前库' };
	const previous = { id: randomUUID(), version: 'v1', data: '之前的库' };
	let state = 'running';
	runtime.inspectDeployment = async () => ({ state, active, previous });
	options.confirm = async () => { throw new Error('已取消'); };
	await assert.rejects(studio.manage('rollback'), /已取消/);
	options.confirm = async (_, button, detail) => {
		assert.equal(button, '回滚');
		assert.match(detail, /当前库[\s\S]+之前的库/);
	};
	runtime.rollback = async (requested, expected) => {
		assert.deepEqual(requested, target);
		assert.deepEqual(expected, { active: active.id, previous: previous.id });
		state = 'stopped';
		throw new Error('模拟恢复失败');
	};
	await assert.rejects(studio.manage('rollback'), /模拟恢复失败/);
	assert.equal(options.latestView.status.state, 'stopped');
	assert.equal(options.latestView.url, undefined);
});

test('开发库预检和 ZIP 导出不覆盖源码，重新生成时保留未授权改动并拦截校验模块变化', async t => {
	const { build, root, options, latest, runtime, studio } = await fixture(t);
	const generated = join(root, '.wiggly', 'generated');
	const data = join(root, '.wiggly', 'data');
	runtime.plan = async (path, directory) => {
		assert.notEqual(path, generated);
		assert.equal(directory, data);
		return { sql: ['CREATE TABLE customers'], blocked: [] };
	};
	await build('plan');
	assert.match(latest().details, /CREATE TABLE/);
	options.exportFile = async (extension, archive, check) => {
		check();
		assert.equal(extension, 'zip');
		assert.equal(archive.toString('ascii', 0, 2), 'PK');
		return join(root, '应用.zip');
	};
	await build('exportSource');
	assert.equal(existsSync(generated), false);
	const version = latest().version;
	await build('generate');
	assert.equal(latest().version, version);
	const changed = join(generated, 'public', 'index.html');
	writeFileSync(changed, '本地改动');
	options.confirm = async (_, button, detail) => {
		assert.equal(button, '覆盖这些文件');
		assert.equal(detail, 'public/index.html');
		throw new Error('已取消');
	};
	await assert.rejects(build('generate'), /已取消/);
	assert.equal(readFileSync(changed, 'utf8'), '本地改动');
	options.confirm = async () => {
		mkdirSync(join(root, 'custom'));
		writeFileSync(join(root, 'custom', 'validate.mjs'), 'export function validate() {}');
	};
	await assert.rejects(build('run'), /校验模块已更改/);
	assert.equal(readFileSync(changed, 'utf8'), '本地改动');
	options.confirm = async () => {};
	runtime.run = async (source, directory, buildVersion) => {
		assert.equal(source, generated);
		assert.equal(directory, data);
		assert.notEqual(buildVersion, version);
		return { port: 4200, url: 'http://127.0.0.1:4200', version: buildVersion, reused: true };
	};
	await build('run');
	assert.match(latest().message, /复用/);
	runtime.stop = t.mock.fn();
	await studio.manage('stop');
	assert.equal(runtime.stop.mock.callCount(), 1);
});

test('相同工程、开发库与构建版本复用健康实例，切换版本才重启', async t => {
	const runtime = new Delivery('node', () => {});
	const status = { port: 4100, version: 'one', url: 'http://127.0.0.1:4100' };
	const plan = t.mock.method(runtime, 'plan', async () => ({ blocked: [], sql: [] }));
	const stop = t.mock.method(runtime, 'stop', async () => { runtime.preview = undefined; });
	const start = t.mock.method(runtime, 'start', async () => {
		runtime.preview = {};
		return { ...status };
	});
	const probe = t.mock.method(globalThis, 'fetch', async url => {
		assert.equal(url, status.url + '/health');
		return Response.json({ ok: true, version: status.version });
	});
	const run = () => runtime.run('generated', 'data', status.version);
	assert.deepEqual(await run(), status);
	assert.deepEqual(await run(), { ...status, reused: true });
	assert.equal(probe.mock.callCount(), 1);
	assert.equal(plan.mock.callCount(), 1);
	assert.equal(start.mock.callCount(), 1);
	assert.equal(stop.mock.callCount(), 1);
	status.version = 'two';
	assert.deepEqual(await run(), status);
	assert.equal(start.mock.callCount(), 2);
	assert.equal(stop.mock.callCount(), 2);
});
