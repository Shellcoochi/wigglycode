/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { expenseApproval } from '../out/starters.js';
import { runSample } from '../out/validationRunner.js';
import { workspace } from './workspaceFixture.mjs';

const extension = join(import.meta.dirname, '..');
const input = JSON.stringify({ tableId: 'events', operation: 'create', record: { title: '   ' } });

test('调试直接引用工程模块，样例只在调试期间存在，启动失败也会清理', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'validation-debug-'));
	mkdirSync(join(dir.path, 'custom'));
	writeFileSync(join(dir.path, 'custom/validate.mjs'), 'export function validate() {}');
	writeFileSync(join(dir.path, 'custom/business.mts'), 'export const rules = [];');
	let filename;
	const result = await runSample(extension, dir.path, input, async (script, args) => {
		assert.equal(script, join(extension, 'runtime/check-validation.mjs'));
		assert.equal(args[1], join(dir.path, 'custom/validate.mjs'));
		assert.equal(args[2], join(dir.path, 'custom/business.mts'));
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

test('独立运行已保存的业务函数，按流程操作检查前后值及处理人，不创建校验文件', async () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'validation-rules-'));
	mkdirSync(join(dir.path, 'custom'));
	const file = join(dir.path, 'custom/business.mts');
	const template = readFileSync(join(extension, 'runtime/business.mts'), 'utf8');
	writeFileSync(file, template + `
const limit: Check = (value, change) => {
	if (change.operation === 'transition' && change.transition.id === 'approve' && change.member.role === '主管'
		&& value !== change.previous.people) { return '审批时不允许更改人数'; }
	return undefined;
};
rules.push({ tableId: 'bookings', fieldId: 'people', check: limit });
`);
	const sample = {
		tableId: 'bookings', operation: 'transition', previous: { people: 10 }, record: { people: 20 },
		transition: { id: 'approve', name: '通过', roleId: 'manager', from: '已提交', to: '已通过' },
		member: { name: '模拟', role: '主管', organization: '总部' }
	};
	const replay = input => runSample(extension, dir.path, JSON.stringify(input));
	assert.deepEqual(await replay(sample), { kind: 'error', message: '业务拒绝 · 审批时不允许更改人数' });
	assert.equal((await replay({ ...sample, record: sample.previous })).kind, 'ok');
	assert.match((await replay({ ...sample, record: {} })).details, /样例缺少字段/);
	assert.match((await replay({ ...sample, member: undefined })).details, /member/);
	assert.match((await replay({ ...sample, transition: undefined })).details, /transition/);
	assert.equal(existsSync(join(dir.path, 'custom/validate.mjs')), false);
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

test('规则面板按审批节点生成流转样例，切换动作互不覆盖，重置仅清除当前动作的修改', async t => {
	const app = expenseApproval();
	const { click, choose, find, edit, draft } = await workspace(t, app);
	await click('规则');
	const operation = find('[aria-label="写入操作"]');
	const input = find('details textarea');
	const read = () => JSON.parse(input.value);
	await choose(operation, 'transition:approve');
	const approval = read();
	assert.deepEqual(approval.transition, app.tables[0].workflow.transitions[1]);
	assert.equal(approval.member.role, '负责人');
	assert.equal(approval.previous.status, '待审批');
	assert.equal(approval.record.status, '已通过');
	await edit(input, '{}');
	await choose(operation, 'transition:return');
	assert.equal(read().record.status, '草稿');
	await choose(operation, 'transition:approve');
	assert.equal(input.value, '{}');
	await click('重置样例');
	assert.deepEqual(read(), approval);
	assert.equal(draft(), undefined);
});
