/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Delivery } from '../out/delivery.js';
import { hash } from '../out/generation.js';

const read = file => readFileSync(file, 'utf8');
const files = [
	'application.json', 'server.mjs', 'database.mjs', 'access.mjs', 'projection.mjs', 'publication.mjs', 'sync.mjs', 'build.mjs', 'package.json', 'schema.sql', 'Dockerfile', 'compose.yaml',
	'custom/validate.mjs', 'custom/business.mts', 'public/index.html', 'public/app.js', 'public/app.css', 'public/forms.json'
];

/** The package contains inert bytes only. No executable, process or network port is needed in these tests. */
function fixture(t) {
	const temp = mkdtempDisposableSync(join(tmpdir(), 'wiggly-status-'));
	t.after(() => temp.remove());
	const target = { directory: join(temp.path, 'target'), projectId: randomUUID(), port: 4031 };
	const expected = { active: randomUUID(), previous: randomUUID() };
	const state = { ...expected, projectId: target.projectId, port: target.port };
	const releases = join(target.directory, 'releases');
	const manifest = join(target.directory, '.wiggly-deploy.json');
	const active = join(releases, state.active);
	const previous = join(releases, state.previous);
	const source = join(temp.path, 'source');
	const signal = join(active, '.wiggly-service.json');
	const running = { url: 'http://127.0.0.1:' + target.port, port: target.port, version: 'b100' };
	const instance = { ...running, pid: 12345 };
	const delivery = new Delivery(join(temp.path, 'no-executable'), () => {});
	const listen = t.mock.method(Server.prototype, 'listen', () => assert.fail('测试不允许探测或监听端口'));
	const command = t.mock.method(delivery, 'command', () => assert.fail('测试不允许执行发布包'));
	const start = t.mock.method(delivery, 'start', () => assert.fail('测试不允许启动服务'));
	const plan = t.mock.method(delivery, 'plan', () => assert.fail('未预期的迁移预检'));
	const kill = t.mock.method(process, 'kill', (pid, signal) => {
		assert.equal(pid, instance.pid);
		assert.equal(signal, 0);
		return true;
	});
	const health = t.mock.method(globalThis, 'fetch', async (url, options) => {
		assert.equal(url, running.url + '/health');
		assert.equal(options.redirect, 'error');
		return Response.json({ ok: true, version: running.version });
	});
	t.after(() => {
		assert.equal(listen.mock.callCount(), 0);
		assert.equal(command.mock.callCount(), 0);
	});

	function publish() {
		for (const directory of [source, active, previous]) {
			for (const name of files) {
				const path = join(directory, name);
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, name);
			}
			writeFileSync(join(directory, 'version.txt'), directory === previous ? 'a100' : running.version);
			writeFileSync(join(directory, 'project-id.txt'), target.projectId);
			if (directory !== source) {
				mkdirSync(join(directory, 'data'));
				writeFileSync(join(directory, 'data', 'app.sqlite'), directory);
				writeFileSync(join(directory, 'server.log'), '启动日志');
			}
		}
		writeFileSync(manifest, JSON.stringify(state));
	}
	return { delivery, target, expected, manifest, releases, active, previous, source, signal, running, instance, publish, start, plan, kill, health };
}

test('读取未发布、已停止和运行中的目标只检查元数据与已知服务健康状态', async t => {
	const { delivery, target, expected, active, previous, signal, instance, publish, health, kill } = fixture(t);
	assert.deepEqual(await delivery.inspectDeployment(target), { state: 'unpublished' });
	assert.equal(existsSync(target.directory), false);
	publish();
	const modules = { validation: hash('custom/validate.mjs'), business: hash('custom/business.mts') };
	const info = (directory, id, version) => ({ id, version, modules, data: join(directory, 'data', 'app.sqlite'), log: join(directory, 'server.log') });
	const details = { active: info(active, expected.active, 'b100'), previous: info(previous, expected.previous, 'a100') };
	assert.deepEqual(await delivery.inspectDeployment(target), { state: 'stopped', ...details });
	assert.equal(health.mock.callCount(), 0);
	assert.equal(kill.mock.callCount(), 0);
	writeFileSync(signal, JSON.stringify(instance));
	assert.deepEqual(await delivery.inspectDeployment(target), { state: 'running', ...details });
	assert.equal(health.mock.callCount(), 1);
	assert.equal(read(signal), JSON.stringify(instance));
	assert.equal(existsSync(join(target.directory, '.wiggly-lock')), false);
});

test('残留和受损的控制文件只报告问题，不清理文件或向未知地址发请求', async t => {
	const { delivery, target, signal, instance, publish, health, kill } = fixture(t);
	publish();
	kill.mock.mockImplementation(() => { throw Object.assign(new Error('exited'), { code: 'ESRCH' }); });
	writeFileSync(signal, JSON.stringify(instance));
	const stopped = await delivery.inspectDeployment(target);
	assert.equal(stopped.state, 'stopped');
	assert.match(stopped.issue, /已退出/);
	assert.equal(read(signal), JSON.stringify(instance));
	for (const invalid of ['stop', { ...instance, version: 'other' }, { ...instance, port: 1234 }, { ...instance, url: 'https://example.invalid' }]) {
		const contents = typeof invalid === 'string' ? invalid : JSON.stringify(invalid);
		writeFileSync(signal, contents);
		const status = await delivery.inspectDeployment(target);
		assert.equal(status.state, 'unhealthy');
		assert.match(status.issue, /控制文件|部署记录不符/);
		assert.equal(read(signal), contents);
	}
	assert.equal(health.mock.callCount(), 0);
});

test('健康检查版本不符时拒绝复用，也不覆盖现有服务', async t => {
	const { delivery, target, signal, instance, publish, health, start, plan } = fixture(t);
	publish();
	writeFileSync(signal, JSON.stringify(instance));
	health.mock.mockImplementation(async () => Response.json({ ok: true, version: 'unknown' }));
	const status = await delivery.inspectDeployment(target);
	assert.equal(status.state, 'unhealthy');
	assert.match(status.issue, /健康检查失败/);
	await assert.rejects(delivery.resume(target), /健康检查失败/);
	assert.equal(read(signal), JSON.stringify(instance));
	assert.equal(start.mock.callCount(), 0);
	assert.equal(plan.mock.callCount(), 0);
});

test('原库启动拒绝待迁移的结构，模拟启动沿用版本目录和数据库，不替换历史指针', async t => {
	const { delivery, target, expected, active, releases, manifest, running, publish, start, plan } = fixture(t);
	publish();
	const state = read(manifest);
	const data = join(active, 'data');
	const ids = readdirSync(releases);
	for (const changes of [{ sql: ['ALTER TABLE'], blocked: [] }, { sql: [], blocked: ['字段缺失'] }]) {
		plan.mock.mockImplementation(async () => changes);
		await assert.rejects(delivery.resume(target, expected), /数据库结构不匹配/);
	}
	assert.equal(start.mock.callCount(), 0);
	plan.mock.mockImplementation(async () => ({ sql: [], blocked: [] }));
	start.mock.mockImplementation(async () => running);
	assert.deepEqual(await delivery.resume(target, expected), running);
	assert.deepEqual(plan.mock.calls.at(-1).arguments, [active, data]);
	assert.deepEqual(start.mock.calls[0].arguments, [active, data, target.port]);
	assert.equal(read(join(data, 'app.sqlite')), active);
	assert.deepEqual(readdirSync(releases), ids);
	assert.equal(read(manifest), state);
});

test('健康服务复用前逐项比较发布内容，相同版本号下的手写修改也进入发布预检', async t => {
	const { delivery, target, expected, source, signal, instance, manifest, running, publish, start, plan } = fixture(t);
	publish();
	writeFileSync(signal, JSON.stringify(instance));
	const state = read(manifest);
	assert.deepEqual(await delivery.resume(target, expected), { ...running, reused: true });
	assert.deepEqual(await delivery.deploy(source, target, expected), { ...running, reused: true });
	assert.equal(plan.mock.callCount(), 0);
	plan.mock.mockImplementation(async () => ({ sql: [], blocked: ['模拟预检中止'] }));
	for (const name of ['custom/validate.mjs', 'custom/business.mts', 'public/app.js', 'projection.mjs', 'build.mjs']) {
		const path = join(source, name);
		writeFileSync(path, 'changed');
		await assert.rejects(delivery.deploy(source, target, expected), /模拟预检中止/);
		writeFileSync(path, name);
	}
	assert.equal(start.mock.callCount(), 0);
	assert.equal(read(manifest), state);
	assert.equal(read(signal), JSON.stringify(instance));
});

test('历史版本损坏保留当前状态及确认用 ID，禁止恢复到缺失的库', async t => {
	const { delivery, target, previous, expected, signal, instance, publish } = fixture(t);
	publish();
	writeFileSync(signal, JSON.stringify(instance));
	renameSync(join(previous, 'data'), join(previous, 'data.bak'));
	const result = await delivery.inspectDeployment(target);
	assert.equal(result.state, 'running');
	assert.equal(result.previous.id, expected.previous);
	assert.equal(result.previous.unavailable, true);
	assert.match(result.issue, /历史版本不可恢复/);
	await assert.rejects(delivery.rollback(target, expected), /未找到部署数据库/);
	renameSync(previous, previous + '.bak');
	const missing = await delivery.inspectDeployment(target);
	assert.equal(missing.state, 'running');
	assert.equal(missing.previous.id, expected.previous);
	assert.match(missing.issue, /历史版本不可恢复/);
});

test('目标归属、数据库和停止身份分别核对，资源损坏时仍可停止已确认的自有版本', async t => {
	const { delivery, target, active, expected, publish } = fixture(t);
	publish();
	await assert.rejects(delivery.inspectDeployment({ ...target, projectId: randomUUID() }), /其他工程/);
	await assert.rejects(delivery.resume({ ...target, port: target.port + 1 }), /端口/);
	linkSync(join(active, 'data', 'app.sqlite'), join(active, 'copy.sqlite'));
	assert.equal((await delivery.inspectDeployment(target)).state, 'unhealthy');
	await assert.rejects(delivery.resume(target), /部署数据库/);
	await delivery.stopDeployment(target, expected);
	writeFileSync(join(active, 'project-id.txt'), randomUUID());
	await assert.rejects(delivery.inspectDeployment(target), /工程标识不匹配/);
	await assert.rejects(delivery.stopDeployment(target, expected), /工程标识不匹配/);
});

test('确认后任一版本指针发生变化，四种操作均在锁内中止', async t => {
	const { delivery, target, expected, source, publish, plan, start, health } = fixture(t);
	publish();
	for (const changed of [{ ...expected, active: randomUUID() }, { ...expected, previous: null }]) {
		await assert.rejects(delivery.deploy(source, target, changed), /部署版本已变化/);
		await assert.rejects(delivery.resume(target, changed), /部署版本已变化/);
		await assert.rejects(delivery.rollback(target, changed), /部署版本已变化/);
		await assert.rejects(delivery.stopDeployment(target, changed), /部署版本已变化/);
	}
	assert.equal(health.mock.callCount(), 0);
	assert.equal(plan.mock.callCount(), 0);
	assert.equal(start.mock.callCount(), 0);
	const lock = join(target.directory, '.wiggly-lock');
	assert.equal(existsSync(lock), false);
	mkdirSync(lock);
	await assert.rejects(delivery.resume(target, expected), /目标已锁定/);
	assert.equal(existsSync(lock), true);
});
