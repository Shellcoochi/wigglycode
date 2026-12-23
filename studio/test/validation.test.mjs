/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { customerApp } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { generate } from '../out/generation.js';
import { detail, migrate, RequestError, validationChain, write } from '../runtime/database.mjs';

const extension = join(import.meta.dirname, '..');
const checker = join(extension, 'runtime/check-validation.mjs');
const input = '本地样例.json';
const hook = '校验 #1.mjs';

function run(cwd, script, args, status) {
	const result = spawnSync(process.execPath, [script, ...args], {
		cwd, encoding: 'utf8', timeout: 5000, env: { SystemRoot: process.env.SystemRoot }
	});
	assert.equal(result.status, status, result.stderr + result.stdout);
	return (status < 2 ? result.stdout : result.stderr).trim();
}

test('生成的校验脚本默认调用源码包内的模块，编辑器可直接调试当前原文件', async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-validation-'));
	const root = directory.path;
	const sourceHook = join(root, 'custom/validate.mjs');
	mkdirSync(join(root, 'custom'));
	writeFileSync(sourceHook, 'export function validate({ record }) { if (!record.content.trim()) return "跟进内容不能全为空格"; }');
	const change = { tableId: 'followups', operation: 'create', record: { content: 'LOCAL_ONLY_SAMPLE', customerId: 1, owner: null } };
	writeFileSync(join(root, input), JSON.stringify(change));
	const output = await generate(extension, process.execPath, root, 'debug', materialize(customerApp()), assert.fail);
	const script = join(output.directory, 'check-validation.mjs');
	assert.ok(output.files['check-validation.mjs']);
	assert.ok(!Object.hasOwn(output.files, input));
	assert.ok(!Object.values(output.files).some(text => text.includes('LOCAL_ONLY_SAMPLE')));

	// The project file changes after generation. Neither entry point imports the other module by mistake.
	writeFileSync(sourceHook, 'export function validate() { return "正在调试工程原文件"; }');
	assert.equal(run(root, script, [input], 0), '校验通过');
	assert.equal(run(root, script, [input, sourceHook], 1), '业务拒绝 · 正在调试工程原文件');
	change.record.content = '  ';
	writeFileSync(join(root, input), JSON.stringify(change));
	assert.equal(run(root, script, [input], 1), '业务拒绝 · 跟进内容不能全为空格');
	assert.equal(existsSync(join(output.directory, 'data')), false);
});

test('离线回放真实写入钩子收到的不可变快照，包括默认值、更新前记录和停用', () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-snapshots-'));
	const root = directory.path;
	using db = new DatabaseSync(':memory:');
	const app = customerApp();
	const table = app.tables[0];
	migrate(db, app);
	const snapshots = [];
	function capture(change) {
		snapshots.push(change);
	}
	const row = write(db, app, table, 'create', undefined, { code: 'C1', name: '示例' }, capture);
	write(db, app, table, 'update', row.id, { phone: '010' }, capture);
	write(db, app, table, 'disable', row.id, { active: false }, capture);
	assert.equal(snapshots.length, 3);
	writeFileSync(join(root, hook), [
		'export function validate(change) {',
		'  for (const row of [change.record, change.previous]) {',
		'    if (row && (!Object.isFrozen(row) || Object.getPrototypeOf(row) !== null)) throw new Error("快照类型不符");',
		'  }',
		'  return JSON.stringify(change);',
		'}'
	].join('\n'));
	for (const change of snapshots) {
		writeFileSync(join(root, input), JSON.stringify(change));
		assert.equal(run(root, checker, [input, hook], 1), '业务拒绝 · ' + JSON.stringify(change));
	}
	assert.throws(() => write(db, app, table, 'update', row.id, { phone: '020' }, () => '禁止编辑'),
		error => error instanceof RequestError && error.status === 422 && error.message === '禁止编辑');
	assert.equal(detail(db, table, row.id).phone, '010');
});

test('校验代码抛错、误用异步函数、返回类型不符及导出缺失均与业务拒绝区分', () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-validator-'));
	const root = directory.path;
	writeFileSync(join(root, input), JSON.stringify({ tableId: 'items', operation: 'create', record: { quantity: 0, active: false } }));
	for (const [code, expected] of [
		['export function validate() { throw new Error("校验逻辑故障"); }', /校验逻辑故障/],
		['export async function validate() { throw new Error("异步异常"); }', /必须同步返回/],
		['export function validate() { return false; }', /必须同步返回/],
		['export const missing = true;', /导出 validate 函数/]
	]) {
		writeFileSync(join(root, hook), code);
		const error = run(root, checker, [input, hook], 2);
		assert.match(error, /^校验异常/);
		assert.match(error, expected);
	}
});

test('字段规则只检查绑定表，声明顺序决定首个错误，异步返回与无效绑定不会放行', () => {
	const target = { tableId: 'customers', fieldId: 'code' };
	const input = { tableId: 'customers', record: { code: 'AA' }, operation: 'create' };
	const app = customerApp();
	const hook = () => '校验模块拒绝';
	const reject = { ...target, check: value => value === 'AA' ? '字段规则拒绝' : undefined };
	const validate = validationChain(hook, [reject, { ...target, check: () => '第二个错误' }], app);
	assert.equal(validate(input), '字段规则拒绝');
	assert.equal(validate({ ...input, tableId: 'followups' }), '校验模块拒绝');
	assert.throws(() => validationChain(hook, [target], app), /check 函数/);
	assert.throws(() => validationChain(hook, undefined, app), /导出 rules/);
	const asyncRule = { ...target, check: async () => undefined };
	assert.throws(() => validationChain(hook, [asyncRule], app)(input), /必须同步返回/);
});

test('样例不完整或格式错误时不执行手写模块', () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-invalid-sample-'));
	const root = directory.path;
	writeFileSync(join(root, hook), 'throw new Error("不应加载此模块");');
	assert.match(run(root, checker, [], 3), /^用法/);
	const valid = { tableId: 'items', operation: 'create', record: { quantity: 1 } };
	for (const operation of ['update', 'disable']) {
		writeFileSync(join(root, input), JSON.stringify({ ...valid, operation }));
		assert.match(run(root, checker, [input, hook], 3), /必须提供原记录 previous/);
	}
	for (const invalid of [
		'{', { ...valid, tableId: '' }, { ...valid, operation: 'remove' }, { ...valid, record: [] },
		{ ...valid, record: { list: [] } }, { ...valid, previous: {} }, { ...valid, operation: 'update', previous: false }
	]) {
		writeFileSync(join(root, input), typeof invalid === 'string' ? invalid : JSON.stringify(invalid));
		assert.match(run(root, checker, [input, hook], 3), /^样例错误/);
	}
});
