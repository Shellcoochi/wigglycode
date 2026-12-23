/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp } from '../out/application.js';
import { Delivery } from '../out/delivery.js';
import { expectedRelease } from '../out/deploymentStatus.js';
import { materialize } from '../out/forms.js';
import { buildSource, businessFile, customFile, exportSource, hash, withBuiltSource } from '../out/generation.js';
import { detail, list, write } from '../runtime/database.mjs';

const extension = join(import.meta.dirname, '..');
const read = path => readFileSync(path, 'utf8');
const hook = "export function validate({ record }) { if (record.code === 'TEST') return '请填写正式编号'; }";

test('构建期间校验模块变更时拒绝发布，保留生成目录并清理临时源码', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'release-draft-'));
	const generated = join(temp.path, '.wiggly', 'generated');
	mkdirSync(generated, { recursive: true });
	mkdirSync(join(temp.path, 'custom'));
	writeFileSync(join(generated, 'server.mjs'), '手动修改');
	let stage;
	await assert.rejects(withBuiltSource(extension, process.execPath, temp.path, randomUUID(), materialize(customerApp()), async (source, check) => {
		stage = source.directory;
		writeFileSync(join(temp.path, customFile), hook);
		await check();
	}), /校验模块已更改/);
	assert.equal(existsSync(stage), false);
	assert.equal(read(join(generated, 'server.mjs')), '手动修改');
});

/** Stand in for readiness and graceful shutdown only. Build, plan, migration, release pointers and SQLite are real. */
function simulateProcesses(t, delivery, port) {
	t.mock.method(Server.prototype, 'listen', () => assert.fail('禁止监听端口'));
	t.mock.method(process, 'kill', (pid, signal) => {
		assert.equal(pid, process.pid);
		assert.equal(signal, 0);
		return true;
	});
	const url = 'http://127.0.0.1:' + port;
	let control;
	t.mock.method(globalThis, 'fetch', async path => {
		assert.equal(path, url + '/health');
		return Response.json({ ok: true, version: JSON.parse(read(control)).version });
	});
	const timer = setInterval(() => {
		if (control && read(control) === 'stop') {
			unlinkSync(control);
			control = undefined;
		}
	}, 10);
	t.after(() => clearInterval(timer));
	return t.mock.method(delivery, 'start', async directory => {
		assert.equal(control, undefined);
		control = join(directory, '.wiggly-service.json');
		const running = { port, url, version: read(join(directory, 'version.txt')).trim() };
		writeFileSync(control, JSON.stringify({ ...running, pid: process.pid }), { flag: 'wx' });
		return running;
	});
}

test('升级带走 WAL 中已提交的记录，失败恢复原库，双向回滚保留各自的数据', async t => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'release-upgrade-'));
	const projectId = randomUUID();
	const target = { directory: join(temp.path, 'target'), port: 3000, projectId };
	const id = randomUUID();
	const active = join(target.directory, 'releases', id);
	const data = join(active, 'data');
	mkdirSync(data, { recursive: true });
	mkdirSync(join(temp.path, 'custom'));
	writeFileSync(join(temp.path, customFile), hook);
	const design = materialize(customerApp());
	const { app, forms } = design;
	const nodes = forms.customers.components[0].children;
	nodes.unshift(nodes.splice(1, 1)[0]);
	const first = await buildSource(extension, process.execPath, active, projectId, design, hook);
	const manifest = join(target.directory, '.wiggly-deploy.json');
	writeFileSync(manifest, JSON.stringify({ port: target.port, projectId, active: id }));
	const delivery = new Delivery(process.execPath, () => {});
	const start = simulateProcesses(t, delivery, target.port);
	const inspect = () => delivery.inspectDeployment(target);
	execFileSync(process.execPath, ['server.mjs', '--migrate'], { cwd: active, env: { DATA_DIR: data } });
	await start(active);
	const before = await inspect();
	assert.equal(before.active.version, first.version);

	// Keep a writer open to ensure a copy of the main database file alone would miss this transaction.
	using original = new DatabaseSync(before.active.data);
	original.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
	const saved = write(original, app, app.tables[0], 'create', undefined, { code: 'C1', name: '鹭岛' }, () => {});
	assert.equal(existsSync(before.active.data + '-wal'), true);
	const { app: next } = applyApplicationOperations(app, [
		{ type: 'addField', tableId: 'customers', field: { id: 'source', label: '来源', type: 'text', required: false, unique: false } },
		{ type: 'patchPage', tableId: 'customers', patch: { fields: [...app.pages[0].fields, 'source'], filters: ['source'] } }
	]);
	const updated = materialize(next, forms, app);
	const business = read(join(active, businessFile)) + '\n// 业务扩展修改\n';
	writeFileSync(join(temp.path, businessFile), business);
	const exported = await exportSource(extension, process.execPath, temp.path, projectId, updated);
	await withBuiltSource(extension, process.execPath, temp.path, projectId, updated, async candidate => {
		assert.equal(candidate.version, exported.version);
		assert.equal(candidate.files[customFile], hook);
		assert.equal(candidate.files[businessFile], business);
		assert.equal(JSON.parse(candidate.files['public/forms.json']).customers.components[0].children[0].id, nodes[0].id);
		const plan = await delivery.preflight(candidate.directory, target);
		assert.deepEqual(plan.blocked, []);
		assert.equal(plan.sql.length, 1);
		assert.match(plan.sql[0], /ALTER TABLE.*source/);
		const expected = expectedRelease(before);
		start.mock.mockImplementationOnce(async () => { throw new Error('模拟启动失败'); });
		await assert.rejects(delivery.deploy(candidate.directory, target, expected), /模拟启动失败/);
		const recovered = await inspect();
		assert.deepEqual(recovered.active, before.active);
		assert.equal(recovered.history[0].failure, 'start');
		assert.equal(recovered.history[0].result, 'recovered');
		assert.doesNotMatch(read(manifest), /模拟启动失败|请填写正式编号|业务扩展修改/);
		await assert.rejects(delivery.deploy(candidate.directory, target, expected), /部署版本已变化/);
		assert.equal((await delivery.deploy(candidate.directory, target, expectedRelease(recovered))).version, exported.version);
		const after = await inspect();
		assert.equal(after.history[0].result, 'success');
		assert.equal(after.history[0].to.modules.business, hash(business));
		assert.equal(after.history[0].from.id, before.active.id);
		assert.equal(after.history[0].to.id, after.active.id);
		assert.deepEqual(after.previous, before.active);
		assert.equal((await delivery.deploy(candidate.directory, target, expectedRelease(after))).reused, true);
		assert.deepEqual(await inspect(), after);
		{
			using upgraded = new DatabaseSync(after.active.data);
			assert.deepEqual({ ...detail(upgraded, next.tables[0], saved.id) }, { ...saved, source: null });
			write(upgraded, next, next.tables[0], 'create', undefined, { code: 'C2', name: '星港', source: '展会' }, () => {});
		}
		await delivery.rollback(target, expectedRelease(after));
		const restored = await inspect();
		assert.equal(restored.history[0].action, 'rollback');
		assert.equal(restored.history[0].result, 'success');
		assert.deepEqual(restored.active, before.active);
		assert.deepEqual(restored.previous, after.active);
		assert.deepEqual(list(original, app.tables[0], new URLSearchParams()), [saved]);
		assert.deepEqual(await delivery.plan(active, data), { sql: [], blocked: [] });
		await delivery.rollback(target, expectedRelease(restored));
		const repeated = await inspect();
		assert.deepEqual(repeated.active, after.active);
		assert.deepEqual(repeated.previous, after.previous);
		assert.deepEqual(repeated.history.map(change => change.action), ['rollback', 'rollback', 'deploy', 'deploy']);
		await assert.rejects(delivery.rollback(target, expectedRelease(after)), /部署版本已变化/);
		assert.equal(read(join(target.directory, 'releases', repeated.active.id, businessFile)), business);
		writeFileSync(join(active, businessFile), 'export const rules = [];');
		assert.equal((await inspect()).previous.unavailable, true);
		await assert.rejects(delivery.rollback(target, expectedRelease(repeated)), /手写模块已被修改/);
		assert.equal((await inspect()).state, 'running');
		using reopened = new DatabaseSync(after.active.data, { readOnly: true });
		assert.deepEqual(list(reopened, next.tables[0], new URLSearchParams('source=展会')).map(row => row.code), ['C2']);
	});
});
