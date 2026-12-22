/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, emptyApp } from '../out/application.js';
import { proposeApplication } from '../out/applicationAI.js';
import { ApplicationCheckError } from '../out/applicationCheckError.js';
import { InvalidModelResponse } from '../out/modelRequest.js';
import { checkApplication } from '../out/checkApplication.js';
import { materialize } from '../out/forms.js';

const field = { id: 'source', label: '客户来源', type: 'text', required: false, unique: false };
const update = [{ type: 'addField', tableId: 'customers', field, filter: true }];
const ignore = () => { };

test('AI retries an invalid binding from the original project and verifies a separate runtime', async () => {
	const app = customerApp();
	const missing = [{ type: 'setPage', page: { ...app.pages[0], columns: ['source'] } }];
	const attempts = [];
	const result = await proposeApplication(app, async (failure, previous) => {
		assert.deepEqual(previous, failure ? missing : undefined);
		attempts.push(failure);
		return failure ? update : missing;
	}, candidate => checkApplication(join(import.meta.dirname, '..'), process.execPath, 'project', materialize(candidate), new AbortController().signal), ignore, ignore);
	assert.equal(attempts.length, 2);
	assert.match(attempts[1], /columns.*source/);
	assert.deepEqual(app, customerApp());
	assert.match(result.checks[0], /已自动修复 1 次/);
	assert.match(result.checks.join(' '), /2 张表的新增和详情/);
	assert.deepEqual(result.app.pages[0].filters, ['active', 'source']);
	assert.equal(result.app.pages[0].display, app.pages[0].display);
});

test('the model cannot execute code, deploy, mutate an existing table or loop indefinitely', async () => {
	for (const type of ['deploy', 'run', 'writeFile', 'dropTable']) {
		assert.throws(() => applyApplicationOperations(customerApp(), [{ type }]));
	}
	let attempts = 0;
	await assert.rejects(proposeApplication(customerApp(), async () => {
		attempts++;
		return update;
	}, async () => { throw new ApplicationCheckError('customers.code 重复写入'); }, ignore, ignore), /两次修复.*接口检查.*customers.code/);
	assert.equal(attempts, 3);
});

test('cancelling while the provider is running rejects a late response before build', async () => {
	const signal = new AbortController();
	await assert.rejects(proposeApplication(customerApp(), async () => {
		signal.abort();
		return update;
	}, assert.fail, ignore, () => signal.signal.throwIfAborted()), { name: 'AbortError' });
});

test('another domain can be designed from an empty workspace without customer fields', () => {
	const { app } = applyApplicationOperations(emptyApp(), [
		{ type: 'name', name: '采购' },
		{ type: 'createTable', table: { id: 'items', name: '物料', fields: [
			{ ...field, id: 'sku', label: '货号', required: true, unique: true },
			{ ...field, id: 'available', type: 'boolean', label: '可采购' }
		], activeFieldId: 'available' } },
		{ type: 'createTable', table: { id: 'orders', name: '订单', fields: [
			{ ...field, id: 'item', type: 'reference', label: '物料', reference: 'items', required: true }
		] } },
		{ type: 'setRule', rule: { id: 'availableItem', tableId: 'orders', referenceId: 'item', activeFieldId: 'available', message: '已停售', enabled: true } }
	]);
	assert.deepEqual(Object.keys(materialize(app).forms), ['items', 'orders']);
});

test('只向修复请求提供本轮结构错误，解析异常不会夹带上轮操作', async () => {
	const attempts = [];
	let checks = 0;
	const result = await proposeApplication(customerApp(), async (failure, previous) => {
		attempts.push({ failure, previous });
		if (attempts.length === 2) { throw new InvalidModelResponse('需要 operations 数组'); }
		return update;
	}, async () => {
		if (++checks === 1) { throw new ApplicationCheckError('customers.source 筛选返回结果不符'); }
		return ['通过筛选验证'];
	}, ignore, ignore);
	assert.equal(attempts.length, 3);
	assert.match(attempts[1].failure, /customers.source/);
	assert.deepEqual(attempts[1].previous, update);
	assert.match(attempts[2].failure, /解析模型操作.*operations/);
	assert.equal(attempts[2].previous, undefined);
	assert.deepEqual(result.checks, ['已自动修复 2 次', '通过筛选验证']);
	assert.equal(result.app.tables[0].fields.filter(f => f.id === field.id).length, 1);
});

test('认证、限流和本地环境异常立即停止，不把本地错误发给模型', async () => {
	for (const failure of ['拒绝访问', '请求受限', '生成失败 /private/路径']) {
		const requests = [];
		const progress = [];
		await assert.rejects(proposeApplication(customerApp(), async (...args) => {
			requests.push(args);
			if (!failure.includes('路径')) { throw new Error(failure); }
			return update;
		}, async () => { throw new Error(failure); }, message => progress.push(message), ignore), { message: failure });
		assert.deepEqual(requests, [[undefined, undefined]]);
		assert.ok(!progress.join('').includes(failure));
	}
});

test('接口检查完成前设计发生变化，丢弃结果且不再发起请求', async () => {
	let changed = false;
	let calls = 0;
	await assert.rejects(proposeApplication(customerApp(), async () => {
		calls++;
		return update;
	}, async () => {
		changed = true;
		return ['通过'];
	}, ignore, () => {
		if (changed) { throw new Error('设计已变更'); }
	}), /设计已变更/);
	assert.equal(calls, 1);
});
