/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runSample } from '../out/validationRunner.js';

const extension = join(import.meta.dirname, '..');
const input = JSON.stringify({ tableId: 'events', operation: 'create', record: { title: '   ' } });

test('调试直接引用工程模块，样例只在调试期间存在，启动失败也会清理', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'validation-debug-'));
	let filename;
	const result = await runSample(extension, dir.path, input, async (script, args) => {
		assert.equal(script, join(extension, 'runtime/check-validation.mjs'));
		assert.equal(args[1], join(dir.path, 'custom/validate.mjs'));
		filename = args[0];
		assert.equal(readFileSync(filename, 'utf8'), input);
	});
	assert.equal(result.kind, 'ok');
	assert.equal(existsSync(filename), false);
	await assert.rejects(runSample(extension, dir.path, input, async (_, args) => {
		filename = args[0];
		throw new Error('调试器不可用');
	}), /调试器不可用/);
	assert.equal(existsSync(filename), false);
});

test('设计器校验显示业务拒绝、代码异常和无效输入，再次执行读取最新保存的模块', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'validation-run-'));
	const hook = join(dir.path, 'custom/validate.mjs');
	mkdirSync(join(dir.path, 'custom'));
	writeFileSync(hook, 'export function validate({record}) { if (!record.title.trim()) return "标题为空"; }');
	const run = (text = input) => runSample(extension, dir.path, text);
	assert.deepEqual(await run(), { kind: 'error', message: '业务拒绝 · 标题为空' });
	assert.match((await run('{}')).details, /tableId/);
	writeFileSync(hook, 'export function validate() { throw new Error("校验代码错误"); }');
	assert.match((await run()).details, /校验代码错误/);
	writeFileSync(hook, 'export function validate() {}');
	assert.equal((await run()).kind, 'ok');
	assert.equal(existsSync(join(dir.path, '.wiggly')), false);
});
