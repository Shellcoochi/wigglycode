/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, emptyApp } from '../out/application.js';
import { proposeApplication } from '../out/applicationAI.js';
import { checkApplication } from '../out/checkApplication.js';
import { materialize } from '../out/forms.js';

const field = { id: 'source', label: '客户来源', type: 'text', required: false, unique: false };
const update = [{ type: 'addField', tableId: 'customers', field, filter: true }];
const ignore = () => { };

test('AI retries an invalid binding from the original project and verifies a separate runtime', async () => {
	const app = customerApp();
	const missing = [{ type: 'setPage', page: { ...app.pages[0], columns: ['source'] } }];
	const attempts = [];
	const result = await proposeApplication(app, async failure => {
		attempts.push(failure);
		return failure ? update : missing;
	}, candidate => checkApplication(join(import.meta.dirname, '..'), process.execPath, 'project', materialize(candidate), new AbortController().signal), ignore, ignore);
	assert.equal(attempts.length, 2);
	assert.match(attempts[1], /columns.*source/);
	assert.deepEqual(app, customerApp());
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
	}, async () => { throw new Error('服务启动失败'); }, ignore, ignore), /两次修复.*服务启动失败/);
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
