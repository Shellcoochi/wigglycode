/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp, defaultPage } from '../out/application.js';
import { ApplicationCheckError } from '../out/applicationCheckError.js';
import { checkApplication } from '../out/checkApplication.js';
import { CheckRuntime } from '../out/checkRuntime.js';
import { materialize } from '../out/forms.js';

const extension = join(import.meta.dirname, '..');
const verify = (design, signal = new AbortController().signal) =>
	checkApplication(extension, process.execPath, 'verification', design, signal);
const field = (id, type, extra) => ({ id, label: id, type, required: false, unique: false, ...extra });
const table = (id, fields, activeFieldId) => ({ id, name: id, fields, activeFieldId, x: 0, y: 0 });
const designFor = (tables, rules = []) => materialize({ version: 1, name: '物流', tables, rules, pages: tables.map(defaultPage) });

test('同一份生成接口在内存中验证新增、编辑、筛选、冲突及停用规则，连续运行不复用数据库', async t => {
	t.mock.method(globalThis, 'fetch', () => assert.fail('业务检查不得发起网络请求'));
	const design = materialize(customerApp());
	const before = structuredClone(design);
	const first = await verify(design);
	assert.match(first.join('\n'), /2 张表的新增和详情/);
	assert.match(first.join('\n'), /编辑 2 张表，筛选 2 个字段，重复写入拦截 1 张表/);
	assert.match(first.join('\n'), /无效关联 1 个，停用 1 张表，拒绝新增并保留历史 1 组/);
	assert.deepEqual(await verify(design), first);
	assert.deepEqual(design, before);
});

test('反向声明的依赖、可空回边、可选唯一值和非停用布尔条件均能验证', async () => {
	const moves = table('moves', [
		field('item', 'reference', { reference: 'items', required: true, unique: true }),
		field('quantity', 'number'), field('time', 'datetime')
	]);
	const items = table('items', [
		field('sku', 'text', { unique: true }), field('active', 'boolean'), field('ready', 'boolean'),
		field('latest', 'reference', { reference: 'moves' }), field('next', 'reference', { reference: 'items' })
	], 'active');
	const rules = ['active', 'ready'].map(id => ({
		id, tableId: 'moves', referenceId: 'item', activeFieldId: id, message: '不可出库 ' + id, enabled: true
	}));
	const design = designFor([moves, items], rules);
	design.app.pages[0].filters.push('quantity', 'time', 'id', 'createdAt');
	const result = (await verify(design)).join('\n');
	assert.doesNotMatch(result, /未覆盖/);
	assert.match(result, /编辑 2 张表，筛选 9 个字段，重复写入拦截 2 张表/);
	assert.match(result, /无效关联 3 个，停用 1 张表，拒绝新增并保留历史 2 组/);
});

test('必填循环只返回成环的外键链，修复为单向必填后可创建首条记录', async () => {
	const required = reference => field('link', 'reference', { reference, required: true });
	const tables = [
		table('notes', [required('alpha')]),
		table('alpha', [required('beta')]), table('beta', [required('alpha')]),
	];
	await assert.rejects(verify(designFor(tables)), error => {
		assert.ok(error instanceof ApplicationCheckError);
		assert.match(error.message, /alpha.link → beta.link → alpha.*可空/);
		assert.doesNotMatch(error.message, /notes/);
		return true;
	});
	tables[2].fields[0].required = false;
	const result = (await verify(designFor(tables))).join('\n');
	assert.match(result, /3 张表的新增和详情/);
	assert.match(result, /未覆盖换绑.*notes.*必填关联/);
});

test('错误的 409 不算规则生效，修复诊断不包含服务原文', async t => {
	// Keep the real handler and in-memory database. Substitute only the rejection reason.
	const request = CheckRuntime.prototype.request;
	t.mock.method(CheckRuntime.prototype, 'request', async function (path, method, fields) {
		const response = await request.call(this, path, method, fields);
		if (path === '/api/followups' && response.status === 409) {
			return { body: { error: 'PRIVATE_RESPONSE' }, status: 409 };
		}
		return response;
	});
	await assert.rejects(verify(materialize(customerApp())), error => {
		assert.ok(error instanceof ApplicationCheckError);
		assert.match(error.message, /customers.active.*followups.*拒绝新增/);
		assert.doesNotMatch(error.message, /PRIVATE_RESPONSE|http:|wiggly-check-/);
		return true;
	});
});

test('环境故障只报告失败阶段，不进入模型修复', async () => {
	await assert.rejects(checkApplication(join(extension, 'PRIVATE_PATH'), process.execPath,
		'verification', materialize(customerApp()), new AbortController().signal), error => {
		assert.ok(!(error instanceof ApplicationCheckError));
		assert.equal(error.message, '生成与构建未通过');
		return true;
	});
});

test('服务端错误保留定位步骤和状态，不向模型提交本地诊断', async t => {
	const request = CheckRuntime.prototype.request;
	t.mock.method(CheckRuntime.prototype, 'request', async function (path, method, fields) {
		if (method === 'POST') { return { body: { error: 'PRIVATE_RESPONSE' }, status: 500 }; }
		return request.call(this, path, method, fields);
	});
	await assert.rejects(verify(materialize(customerApp())), error => {
		assert.ok(!(error instanceof ApplicationCheckError));
		assert.equal(error.message, 'customers 新增 · HTTP 500，预期 201');
		return true;
	});
});

test('请求执行时取消，先等待隔离进程退出再返回', async t => {
	const abort = new AbortController();
	const request = CheckRuntime.prototype.request;
	let child;
	t.mock.method(CheckRuntime.prototype, 'request', function (path, method, fields) {
		const pending = request.call(this, path, method, fields);
		if (method === 'POST') {
			child = this.child;
			abort.abort();
		}
		return pending;
	});
	await assert.rejects(verify(materialize(customerApp()), abort.signal), { name: 'AbortError' });
	assert.ok(child);
	assert.equal(child.connected, false);
	assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test('校验子进程无法启动时退出等待，不创建 SQLite 文件或服务', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'checker-'));
	const runtime = new CheckRuntime(join(temp.path, 'missing-node'), temp.path, new AbortController().signal);
	await assert.rejects(runtime.request('/api/schema', 'GET'));
	await runtime.close();
	assert.deepEqual(readdirSync(temp.path), []);
});
