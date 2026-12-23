/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const { customerApp } = createRequire(import.meta.url)('../out/application.js');

/** Run a copy outside the extension so imports can only resolve the exported modules. */
function project(root) {
	mkdirSync(join(root, 'public'));
	for (const name of ['index.html', 'app.css', 'app.js', 'forms.json']) {
		writeFileSync(join(root, 'public', name), '{}');
	}
	const app = customerApp();
	const save = () => writeFileSync(join(root, 'application.json'), JSON.stringify(app));
	save();
	for (const name of ['server.mjs', 'database.mjs', 'access.mjs', 'publication.mjs', 'sync.mjs']) {
		copyFileSync(join(import.meta.dirname, '../runtime', name), join(root, name));
	}
	const env = { HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(root, 'db') };
	const filename = join(env.DATA_DIR, 'app.sqlite');
	function run(command, expected = 0) {
		const result = spawnSync(process.execPath, ['server.mjs', command], { cwd: root, env, encoding: 'utf8' });
		assert.equal(result.status, expected, result.stderr);
		return result.stdout;
	}
	return { app, save, env, filename, run, plan: () => JSON.parse(run('--plan')) };
}

test('预览只读，导出的建库脚本和服务端迁移一致，危险变更整批阻止', () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-schema-'));
	const { app, save, filename, run, plan } = project(directory.path);
	assert.equal(plan().sql.length, 2);
	assert.equal(existsSync(filename), false);
	// CLI schema commands must work even when no custom module or web assets are present.
	using memory = new DatabaseSync(':memory:');
	memory.exec(run('--schema'));
	assert.throws(() => memory.prepare('INSERT INTO followups(customerId,content) VALUES (?,?)').run(100, '孤立记录'), /FOREIGN KEY/);
	run('--migrate');
	assert.deepEqual(plan(), { sql: [], blocked: [] });
	const customers = app.tables[0];
	customers.fields.reverse();
	customers.fields.push({ id: 'source', label: '渠道', type: 'text', required: false, unique: false });
	save();
	assert.deepEqual(plan(), { sql: ['ALTER TABLE "customers" ADD COLUMN "source" TEXT;'], blocked: [] });
	app.tables.pop();
	save();
	assert.equal(plan().blocked.length, 1);
	run('--migrate', 1);
	using database = new DatabaseSync(filename);
	assert.equal(database.prepare("SELECT name FROM pragma_table_info('customers') WHERE name='source'").get(), undefined);
	assert.deepEqual(database.prepare("SELECT sql FROM sqlite_schema WHERE type='table'").all(), memory.prepare("SELECT sql FROM sqlite_schema WHERE type='table'").all());
});

async function start(root, env) {
	copyFileSync(join(import.meta.dirname, '../runtime/business.mts'), join(root, 'custom/business.mts'));
	const child = spawn(process.execPath, ['server.mjs'], { cwd: root, env });
	const exit = once(child, 'exit');
	let log = '';
	child.stderr.on('data', chunk => log += chunk);
	const ready = await Promise.race([once(child.stdout, 'data'), exit]);
	assert.ok(Buffer.isBuffer(ready[0]), log);
	const status = JSON.parse(ready[0]);
	async function api(path, method = 'GET', data, expected = 200) {
		const response = await fetch(status.url + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
		const body = await response.json();
		assert.equal(response.status, expected, path + ' · ' + JSON.stringify(body));
		return body;
	}
	return {
		api, status, pid: child.pid,
		async [Symbol.asyncDispose]() {
			if (env.WIGGLY_CONTROL_FILE) {
				writeFileSync(env.WIGGLY_CONTROL_FILE, 'stop');
			} else {
				child.kill('SIGTERM');
			}
			assert.deepEqual(await exit, [0, null], log);
		}
	};
}

test('独立服务执行写入规则与手写校验，停用和增量升级保留原记录', { timeout: 20000 }, async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-service-'));
	const root = directory.path;
	const { app, save, env, plan } = project(root);
	writeFileSync(join(root, 'version.txt'), 'abc123\n');
	mkdirSync(join(root, 'custom'));
	writeFileSync(join(root, 'custom/validate.mjs'),
		'export function validate({tableId,record}) { if (tableId==="followups" && !record.content.trim()) return "请补充沟通内容"; }');
	const control = join(root, 'service.json');
	{
		await using service = await start(root, { ...env, WIGGLY_CONTROL_FILE: control });
		const { api, status } = service;
		assert.deepEqual(JSON.parse(readFileSync(control, 'utf8')), { ...status, pid: service.pid });
		assert.deepEqual(await api('/health'), { ok: true, version: 'abc123' });
		assert.deepEqual(await api('/api/schema'), app);
		writeFileSync(join(root, 'public/forms.json'), '{"next":true}');
		assert.deepEqual(await api('/forms.json'), {});
		await api('/custom/validate.mjs', 'GET', undefined, 404);
		await api('/custom/business.mts', 'GET', undefined, 404);
		const customer = { code: 'C01', name: '春风 100%' };
		const created = await api('/api/customers', 'POST', customer, 201);
		assert.equal(created.active, true);
		assert.equal(created.createdAt, new Date(created.createdAt).toISOString());
		await api('/api/customers', 'POST', customer, 409);
		await api('/api/customers', 'POST', { name: ' ', code: 'C02' }, 400);
		await api('/api/customers/1', 'PATCH', { name: '  ' }, 400);
		await api('/api/customers/1', 'PATCH', { id: 2 }, 400);
		await api('/api/customers?invalid=1', 'GET', undefined, 400);
		assert.deepEqual(await api('/api/customers?q=%25&active=true'), [created]);
		assert.deepEqual(await api('/api/customers?q=' + encodeURIComponent("' OR 1=1")), []);
		const updated = await api('/api/customers/1', 'PATCH', { phone: '010' });
		assert.deepEqual(updated, { ...created, phone: '010' });
		const follow = { customerId: 1, content: '已电话沟通' };
		await api('/api/followups', 'POST', { ...follow, customerId: 404 }, 400);
		assert.deepEqual(await api('/api/followups', 'POST', { ...follow, content: '  ' }, 422), { error: '请补充沟通内容' });
		const saved = await api('/api/followups', 'POST', follow, 201);
		assert.equal((await api('/api/customers/1/disable', 'POST')).active, false);
		assert.deepEqual(await api('/api/followups', 'POST', follow, 409), { error: app.rules[0].message });
		assert.deepEqual(await api('/api/followups?customerId=1'), [saved]);
		const amended = await api('/api/followups/1', 'PATCH', { content: '补充原记录', customerId: 1 });
		assert.equal(amended.content, '补充原记录');
		const other = await api('/api/customers', 'POST', { code: 'C002', name: '另一客户' }, 201);
		await api('/api/followups/1', 'PATCH', { customerId: other.id });
		await api('/api/followups/1', 'PATCH', { customerId: 1 }, 409);
	}
	assert.equal(existsSync(control), false);
	app.tables[0].fields.push({ id: 'source', label: '来源', type: 'text', required: false, unique: false });
	app.rules[0].enabled = false;
	save();
	await using service = await start(root, env);
	assert.deepEqual(plan(), { sql: [], blocked: [] });
	const row = await service.api('/api/customers/1');
	assert.equal(row.source, null);
	assert.equal(row.active, false);
	assert.equal(row.phone, '010');
	await service.api('/api/customers/1', 'PATCH', { source: '官网' });
	assert.deepEqual(await service.api('/api/customers?source=官网&active=false'), [{ ...row, source: '官网' }]);
	await service.api('/api/followups', 'POST', { customerId: 1, content: '规则已关闭' }, 201);
});

test('日期字段兼容本地与带时区的 ISO 时间，非法日期不会触发 SQLite 执行错误', async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-types-'));
	const root = directory.path;
	const { app, save, env } = project(root);
	app.tables[0].fields.push(
		{ id: 'appointment', label: '预约时间', type: 'datetime', required: false, unique: false },
		{ id: 'budget', label: '预算', type: 'number', required: false, unique: false },
		{ id: 'preferred', label: '优先', type: 'boolean', required: false, unique: false }
	);
	save();
	mkdirSync(join(root, 'custom'));
	writeFileSync(join(root, 'custom/validate.mjs'), 'export function validate() {}');
	await using service = await start(root, { ...env, VERSION: '123abc' });
	const { api } = service;
	const appointment = '2028-02-29T08:30:11.123+08:00';
	const customer = { code: 'C02', name: '青禾商贸', budget: 0, preferred: false, appointment };
	const row = await api('/api/customers', 'POST', customer, 201);
	assert.equal(row.appointment, appointment);
	assert.equal(row.preferred, false);
	assert.equal(row.budget, 0);
	const filters = new URLSearchParams({ appointment, budget: '0', preferred: 'false' });
	assert.deepEqual(await api('/api/customers?' + filters), [row]);
	for (const invalid of ['December 25, 2026 10:45', '2026-02-29T09:00', '2026-02-28T24:01']) {
		await api('/api/customers/1', 'PATCH', { appointment: invalid }, 400);
	}
	await api('/api/customers/1', 'PATCH', { budget: '0' }, 400);
	await api('/api/customers/1', 'PATCH', { preferred: 1 }, 400);
	assert.deepEqual(await api('/api/customers/1'), row);
	const local = await api('/api/customers/1', 'PATCH', { appointment: '2027-01-01T11:30' });
	assert.equal(local.appointment, '2027-01-01T11:30');
});
