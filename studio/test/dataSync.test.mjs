/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { referencesFor, renameField, validateApplication } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { openApi } from '../out/openApi.js';
import { dataHub } from '../out/starters.js';
import { projectSource, readSource, sourceExample } from '../out/syncFiles.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';
import { workspace } from './workspaceFixture.mjs';

const tablePath = '/api/customers';
const sync = tablePath + '/sync';
const csv = '编号,名称,电话,忽略\r\n001,"客户,甲",010,私密\r\n002,"乙""部\n分公司",020,私密';

/** Run against the exact design a user would receive after importing a saved workbench file. */
function setup(database, validate) {
	const original = dataHub();
	const [office] = original.access.organizations;
	original.access.organizations.push({ ...office, id: 'branch', name: '分部' });
	const design = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(original), []))));
	const api = endpoint(database, design, validate);
	const { access, tables: [table] } = design.app;
	const member = (name, role = 0, org = office.id) => issueMember(database, access, name, org, access.roles[role].id);
	const writer = member('总店');
	const [store, online] = table.sources;
	const file = (source, text) => ({
		requestId: crypto.randomUUID(), sourceId: source.id, rows: projectSource(table, source, readSource(source.format, text))
	});
	return { api, table, store, online, file, writer, member };
}

test('两种来源按业务键合并，网络重试不重复写入，重送相同值标记为未变', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, file, store, online, writer } = setup(db);
	const batch = file(store, csv);
	assert.deepEqual(batch.rows[0], { 编号: '001', 名称: '客户,甲', 电话: '010' });
	assert.equal(batch.rows[1].名称, '乙"部\n分公司');
	const first = await api(sync, 200, writer, 'POST', batch);
	assert.equal(first.inserted, 2);
	assert.deepEqual(await api(sync, 200, writer, 'POST', batch), first);
	await api(sync, 409, writer, 'POST', { ...batch, rows: batch.rows.slice(1) });
	const changed = file(online, '[{"customerNo":"001","company":"新名称","mobile":"0188"}]');
	assert.equal((await api(sync, 200, writer, 'POST', changed)).updated, 1);
	assert.equal((await api(sync, 200, writer, 'POST', { ...changed, requestId: 'again' })).unchanged, 1);
	const rows = await api(tablePath, 200, writer);
	assert.equal(rows.length, 2);
	assert.equal(rows.find(item => item.code === '001').name, '新名称');
	assert.equal((await api(sync, 200, writer)).length, 3);
	assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM _wiggly_sync_runs').all()), /新名称|0188|私密/);
});

test('批次中途拒绝时数据和归属一起回滚，失败记录隔离，修正后可追溯重跑', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, file, store, writer, member } = setup(db, ({ record }) => record.phone === '020' ? '无效区号' : undefined);
	const rejected = await api(sync, 200, writer, 'POST', file(store, csv));
	assert.deepEqual(rejected.failure, { row: 2, message: '无效区号' });
	assert.equal(rejected.inserted, 0);
	assert.deepEqual(await api(tablePath, 200, writer), []);
	assert.equal(db.prepare('SELECT count(*) AS total FROM _wiggly_ownership').get().total, 0);
	const corrected = { ...file(store, csv.replace('020', '030')), retryOf: rejected.id };
	const peer = member('同事');
	assert.deepEqual(await api(sync, 200, peer), []);
	await api(sync, 409, peer, 'POST', corrected);
	const done = await api(sync, 200, writer, 'POST', corrected);
	assert.equal(done.retryOf, rejected.id);
	assert.equal(done.inserted, 2);
	const hidden = member('分部专员', 0, 'branch');
	const collision = await api(sync, 200, hidden, 'POST', file(store, csv.replace('客户,甲', '被替换')));
	assert.equal(collision.failure.row, 1);
	assert.deepEqual(await api(tablePath, 200, hidden), []);
	assert.equal((await api(tablePath + '/1', 200, writer)).name, '客户,甲');
	const viewer = member('查询人员', 1);
	assert.doesNotMatch(JSON.stringify(await api('/api/schema', 200, viewer)), /sources|门店名单|phone/);
	await api(sync, 403, viewer);
	await api(sync, 403, viewer, 'POST', corrected);
	await api(sync, 401);
});

test('映射校验保护系统字段、唯一键、必填约束、列名与字段重命名', async () => {
	using db = new DatabaseSync(':memory:');
	const { api, table, store, online, file, writer } = setup(db);
	const batch = file(store, csv);
	await api(sync, 403, writer, 'POST', { ...batch, sourceId: 'invalid' });
	const tampered = await api(sync, 200, writer, 'POST', { ...batch, rows: [{ ...batch.rows[0], active: false }] });
	assert.match(tampered.failure.message, /来源列/);
	const duplicate = await api(sync, 200, writer, 'POST', { ...batch, requestId: 'dup', rows: [batch.rows[0], batch.rows[0]] });
	assert.match(duplicate.failure.message, /重复/);
	assert.deepEqual(await api(tablePath, 200, writer), []);
	for (const source of [store, online]) {
		assert.equal(file(source, sourceExample(table, source)).rows.length, 1);
	}
	assert.throws(() => readSource('csv', '列,列\n1,2'), /重复/);
	assert.throws(() => readSource('csv', '列\n"未闭合'), /引号/);
	assert.throws(() => file(online, '[{"company":"公司"}]'), /缺少来源列/);
	assert.throws(() => file(store, csv.replace('002', '001')), /匹配键重复/);
	const dated = structuredClone(table);
	dated.fields.find(field => field.id === 'phone').type = 'datetime';
	assert.throws(() => projectSource(dated, store, readSource('csv', csv.replace('010', '2027-02-29T10:00'))), /第 1 条.*字段类型/);
	const app = dataHub();
	const renamed = validateApplication(renameField(app, 'customers', 'code', 'external'));
	assert.ok(referencesFor(renamed, 'customers', 'external').some(label => label.includes('数据同步')));
	assert.ok(renamed.tables[0].sources.every(source => source.key === 'external' && source.mappings[0].field === 'external'));
	assert.equal(openApi(renamed).paths[sync].post.requestBody.content['application/json'].schema.oneOf.length, 2);
	app.tables[0].sources[0].mappings.splice(1, 1);
	assert.throws(() => validateApplication(app), /映射必填字段/);
});

test('工作台配置文件列映射，预览中的两次同步按客户编号更新同一条记录', async t => {
	const { find, click, edit, draft, canvas, window } = await workspace(t, dataHub());
	await click('列表');
	await click('添加数据源');
	await edit(find('dialog input[placeholder]'), '新渠道');
	await edit(find('dialog input[aria-label="客户编号的来源列"]'), '渠道编号');
	await click('保存映射');
	assert.equal(draft().tables[0].sources[2].mappings[0].column, '渠道编号');
	await click('撤销');
	assert.equal(draft(), null);
	assert.equal(find('[title="移除新渠道"]'), null);
	await click('预览');
	const button = name => [...canvas().querySelectorAll('button')].find(item => item.textContent === name);
	const hit = name => window.simulate(() => button(name).click());
	await hit('数据同步');
	for (const id of ['branches', 'online']) {
		await window.simulate(() => {
			const picker = canvas().querySelector('dialog select');
			picker.value = id;
			picker.dispatchEvent(new window.Event('change', { bubbles: true }));
		});
		await hit('填入示例');
		await hit('核对数据');
		await hit('确认同步');
		assert.match(canvas().querySelector('dialog [role="status"]').textContent, id === 'branches' ? /新增 1/ : /更新 1/);
	}
});

test('生成应用中真实成员可粘贴 CSV，服务拒绝后保留内容并提交修正批次', async t => {
	using db = new DatabaseSync(':memory:');
	const { writer, api } = setup(db, ({ record }) => record.phone === '020' ? '无效区号' : undefined);
	const document = openApp(t, api);
	const find = selector => document.querySelector(selector);
	const button = name => [...document.querySelectorAll('button')].find(item => item.textContent === name);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	await wait(() => find('[name=token]'));
	find('[name=token]').value = writer;
	button('登录').click();
	await wait(() => button('数据同步'));
	button('数据同步').click();
	await wait(() => find('dialog textarea'));
	const paste = text => {
		const input = find('dialog textarea');
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, text);
		input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
	};
	paste(csv);
	await wait(() => !button('核对数据').disabled);
	button('核对数据').click();
	await wait(() => button('确认同步'));
	button('确认同步').click();
	await wait(() => find('dialog [role=alert]'));
	assert.equal(find('dialog textarea').value, csv.replaceAll('\r\n', '\n'));
	paste(csv.replace('020', '030'));
	await wait(() => !find('dialog [role=alert]'));
	button('核对数据').click();
	await wait(() => button('确认重跑'));
	button('确认重跑').click();
	await wait(() => find('dialog [role=status]'));
	assert.match(find('dialog [role=status]').textContent, /新增 2/);
	assert.equal((await api(sync, 200, writer))[0].retryOf, 1);
});
