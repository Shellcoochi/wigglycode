/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { customerApp } from '../out/application.js';
import { Delivery } from '../out/delivery.js';
import { openApi } from '../out/openApi.js';
import { schemaSql } from '../runtime/database.mjs';

/** Use the real server, database and customer design. No running IDE or npm packages in the release. */
function application(directory) {
	const root = join(directory, '应用源码');
	const projectId = randomUUID();
	mkdirSync(root);
	for (const name of ['custom', 'public', 'data']) {
		mkdirSync(join(root, name));
	}
	for (const name of ['server.mjs', 'database.mjs', 'access.mjs', 'publication.mjs', 'sync.mjs', 'Dockerfile', 'compose.yaml']) {
		copyFileSync(join(import.meta.dirname, '../runtime', name), join(root, name));
	}
	const write = (name, value) => writeFileSync(join(root, name), value);
	copyFileSync(join(import.meta.dirname, '../runtime/business.mts'), join(root, 'custom/business.mts'));
	write('package.json', '{}');
	const build = readFileSync(join(import.meta.dirname, '../runtime/build.mjs'));
	write('build.mjs', build);
	write('project-id.txt', projectId);
	write('public/index.html', '<!DOCTYPE html><title>Customers</title>');
	write('public/app.css', 'body { margin: 0; }');
	write('public/app.js', 'document.title = "Customers";');
	write('public/forms.json', '{"customers":[],"followups":[]}');
	write('data/app.sqlite', 'development data');
	write('.env', 'API_KEY=never-copy');
	const update = (design, version, validate = 'export function validate() {}') => {
		write('application.json', JSON.stringify(design));
		write('schema.sql', schemaSql(design));
		write('version.txt', version);
		write('custom/validate.mjs', validate);
	};
	update(customerApp(), 'a100');
	return { root, update, write, projectId, build };
}

async function freePort() {
	await using server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return server.address().port;
}

async function createCustomer(url, code, fields) {
	const response = await fetch(url + '/api/customers', {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ code, name: '春风商贸', ...fields })
	});
	assert.equal(response.status, 201, await response.text());
}

async function customers(url) {
	const response = await fetch(url + '/api/customers');
	assert.equal(response.status, 200);
	return await response.json();
}

function state(target) {
	return JSON.parse(readFileSync(join(target.directory, '.wiggly-deploy.json'), 'utf8'));
}

test('接口清单区分新增、局部修改和可空字段，仅启用状态表提供停用操作', () => {
	const spec = JSON.parse(JSON.stringify(openApi(customerApp())));
	assert.equal(spec.openapi, '3.1.0');
	const schemas = spec.components.schemas;
	assert.deepEqual(schemas['Create.customers'].required, ['code', 'name']);
	assert.equal(schemas['Create.customers'].properties.active.default, true);
	assert.equal(schemas['Patch.customers'].required, undefined);
	assert.deepEqual(schemas['Patch.customers'].properties.phone.type, ['string', 'null']);
	assert.equal(schemas['Patch.customers'].properties.id, undefined);
	assert.equal(schemas['Record.followups'].properties.customerId.minimum, 1);
	const endpoint = spec.paths['/api/customers'];
	assert.deepEqual(endpoint.get.parameters.map(p => p.name), ['q', 'id', 'createdAt', 'code', 'name', 'phone', 'active', '$null', '$select', '$limit', '$before']);
	assert.ok(endpoint.post.responses[201]);
	assert.ok(spec.paths['/api/customers/{id}/disable'].post);
	assert.equal(spec.paths['/api/followups/{id}/disable'], undefined);
	assert.ok(spec.paths['/api/followups'].post.responses[409]);
});

test('开发运行检查环境、动态分配端口，停止后重启沿用开发数据', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'preview-'));
	const { root } = application(temp.path);
	const data = join(temp.path, '开发库');
	const lines = [];
	const delivery = new Delivery(process.execPath, line => lines.push(line));
	await assert.rejects(new Delivery(join(temp.path, 'missing'), () => { }).run(root, data), /Node.js 24/);
	assert.equal((await delivery.plan(root, data)).sql.length, 2);
	assert.equal(existsSync(data), false);
	try {
		const first = await delivery.run(root, data);
		await createCustomer(first.url, 'C001');
		await delivery.stop();
		const second = await delivery.run(root, data);
		assert.deepEqual((await customers(second.url)).map(row => row.code), ['C001']);
		assert.ok(lines.some(line => line.includes(second.url)));
	} finally {
		await delivery.stop();
	}
});

test('部署进程与宿主独立，支持增量升级、失败恢复和含数据的双向回滚', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'delivery-'));
	const { root, update, write, projectId, build } = application(temp.path);
	const target = { directory: join(temp.path, '发布目录'), port: await freePort() };
	const lines = [];
	const delivery = new Delivery(process.execPath, line => lines.push(line));
	// The host must exit before the first write, with no IPC channel or inherited stdio left open.
	const host = `
		const { Delivery } = require('../out/delivery.js');
		const delivery = new Delivery(process.execPath, () => {});
		delivery.deploy(process.argv[1], JSON.parse(process.argv[2])).then(status => console.log(JSON.stringify(status)));
	`;
	const { stdout } = await promisify(execFile)(process.execPath, ['-e', host, root, JSON.stringify(target)], {
		cwd: import.meta.dirname, timeout: 15000
	});
	const { url, version } = JSON.parse(stdout);
	try {
		assert.equal(version, 'a100');
		const first = state(target);
		const original = join(target.directory, 'releases', first.active);
		assert.equal(existsSync(join(original, '.env')), false);
		await createCustomer(url, 'C001');
		await assert.rejects(delivery.stopDeployment({ ...target, projectId: randomUUID() }), /其他工程/);
		write('build.mjs', 'throw new Error("模拟构建失败")');
		await assert.rejects(delivery.deploy(root, target), /模拟构建失败/);
		assert.equal((await customers(url))[0].code, 'C001');
		write('build.mjs', build);
		write('project-id.txt', randomUUID());
		await assert.rejects(delivery.deploy(root, target), /其他工程/);
		write('project-id.txt', projectId);

		const app = customerApp();
		app.tables[0].fields.push({ id: 'source', label: '客户来源', type: 'text', required: false, unique: false });
		update(app, 'a200', 'throw new Error("模拟启动失败")');
		assert.match((await delivery.preflight(root, target)).sql[0], /ALTER TABLE.*source/);
		await assert.rejects(delivery.deploy(root, target), /启动失败/);
		assert.deepEqual(state(target), { ...first, history: state(target).history });
		assert.equal(state(target).history[0].result, 'recovered');
		assert.ok(lines.some(line => line.includes('已恢复原应用和原数据库')));
		const [prior] = await customers(url);
		assert.equal(prior.code, 'C001');
		assert.ok(!Object.hasOwn(prior, 'source'));

		update(app, 'a201');
		assert.equal((await delivery.deploy(root, target)).version, 'a201');
		assert.equal((await customers(url))[0].source, null);
		await createCustomer(url, 'C002', { source: '活动' });
		update(customerApp(), 'a300');
		await assert.rejects(delivery.deploy(root, target), /不能自动删除/);
		assert.equal((await customers(url)).length, 2);
		assert.equal((await delivery.rollback(target)).version, 'a100');
		assert.deepEqual(await customers(url), [prior]);
		assert.equal((await delivery.rollback(target)).version, 'a201');
		assert.equal((await customers(url)).find(row => row.code === 'C002').source, '活动');
	} finally {
		await delivery.stopDeployment(target);
	}
});

test('预检拒绝非空目录和占用端口，首次启动失败后可重试', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'preflight-'));
	const { root, update } = application(temp.path);
	const delivery = new Delivery(process.execPath, () => { });
	const target = { directory: join(temp.path, 'release'), port: await freePort() };
	await assert.rejects(delivery.preflight(root, { ...target, directory: temp.path }), /空目录/);
	{
		await using occupied = createServer();
		occupied.listen(target.port, '127.0.0.1');
		await once(occupied, 'listening');
		await assert.rejects(delivery.deploy(root, target), /端口.*不可用/);
		assert.ok(occupied.listening);
	}
	update(customerApp(), 'a101', 'export const invalid = 1');
	await assert.rejects(delivery.deploy(root, target), /启动失败/);
	assert.equal(state(target).active, undefined);
	update(customerApp(), 'a102');
	const { url } = await delivery.deploy(root, target);
	try {
		assert.deepEqual(await customers(url), []);
		await assert.rejects(delivery.rollback(target), /尚无/);
	} finally {
		await delivery.stopDeployment(target);
	}
});

test('服务突然退出后可重新发布，旧控制文件不会阻止恢复数据', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'restart-'));
	const { root, update } = application(temp.path);
	const delivery = new Delivery(process.execPath, () => { });
	const target = { directory: join(temp.path, 'release'), port: await freePort() };
	update(customerApp(), 'b100', 'export function validate({record}) { if (record.code === "EXIT") process.exit(33); }');
	const { url } = await delivery.deploy(root, target);
	try {
		await createCustomer(url, 'C001');
		await assert.rejects(createCustomer(url, 'EXIT'), /fetch failed/);
		update(customerApp(), 'b101');
		assert.equal((await delivery.deploy(root, target)).version, 'b101');
		assert.deepEqual((await customers(url)).map(row => row.code), ['C001']);
		assert.equal((await delivery.rollback(target)).version, 'b100');
		assert.deepEqual((await customers(url)).map(row => row.code), ['C001']);
	} finally {
		await delivery.stopDeployment(target);
	}
});

test('部署资源丢失时阻止升级，但核对工程与实例身份后仍可停机', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'stop-'));
	const { root, projectId } = application(temp.path);
	const delivery = new Delivery(process.execPath, () => { });
	const target = { directory: join(temp.path, 'release'), port: await freePort(), projectId };
	const { url } = await delivery.deploy(root, target);
	const current = join(target.directory, 'releases', state(target).active);
	const identity = join(current, 'project-id.txt');
	try {
		renameSync(join(current, 'Dockerfile'), join(current, 'Dockerfile.bak'));
		await assert.rejects(delivery.preflight(root, target), /缺少应用文件.*Dockerfile/);
		writeFileSync(identity, randomUUID());
		await assert.rejects(delivery.stopDeployment(target), /工程标识不匹配/);
		assert.deepEqual(await customers(url), []);
	} finally {
		writeFileSync(identity, projectId);
		await delivery.stopDeployment(target);
	}
	await using probe = createServer();
	probe.listen(target.port, '127.0.0.1');
	await once(probe, 'listening');
});
