/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

/** 将物料与 React 一起打到临时目录，以独立入口验证页面不依赖 Webview。 */
async function buildCustomerPage(directory) {
	const outfile = join(directory, 'customer-page.cjs');
	await build({
		entryPoints: [join(import.meta.dirname, 'customer-page.mjs')],
		alias: { '@': join(import.meta.dirname, '../webview-ui/src') },
		jsx: 'automatic',
		platform: 'node',
		format: 'cjs',
		bundle: true,
		outfile
	});
	const page = await import(pathToFileURL(outfile));
	return page.default.renderCustomers;
}

/** 让数据库裁决编号冲突。只有插入成功才重定向，随后页面重新查询数据库。 */
function createCustomerServer(database, renderCustomers) {
	const insert = database.prepare('INSERT INTO customers (code, name) VALUES (?, ?) ON CONFLICT(code) DO NOTHING');
	const list = database.prepare('SELECT code, name FROM customers ORDER BY code');
	return createServer(async (request, response) => {
		if (request.url !== '/customers') {
			response.writeHead(404).end();
			return;
		}
		if (request.method === 'GET') {
			response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(renderCustomers(list.all()));
			return;
		}
		if (request.method !== 'POST') {
			response.writeHead(405, { Allow: 'GET, POST' }).end();
			return;
		}
		const form = new URLSearchParams(await text(request));
		const code = form.get('code')?.trim();
		const name = form.get('name')?.trim();
		if (!code || !name) {
			response.writeHead(400).end();
			return;
		}
		if (insert.run(code, name).changes === 0) {
			response.writeHead(409).end();
			return;
		}
		response.writeHead(303, { Location: '/customers' }).end();
	});
}

/** 离开作用域后先关闭监听，再关闭数据库，确保重开测试使用全新的连接。 */
async function submitAndQuery(filename, renderCustomers) {
	using database = new DatabaseSync(filename);
	database.exec('CREATE TABLE customers (code TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT');
	await using server = createCustomerServer(database, renderCustomers);
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const url = `http://127.0.0.1:${server.address().port}/customers`;
	const submit = name => fetch(url, { method: 'POST', body: new URLSearchParams({ code: 'C001', name }) });
	const page = await submit('春风商贸');
	assert.equal(page.redirected, true);
	assert.equal(page.status, 200);
	const html = await page.text();
	assert.match(html, /<input [^>]*name="code"/);
	assert.match(html, /<input [^>]*name="name"/);
	assert.match(html, /<button [^>]*type="submit"[^>]*>新增客户<\/button>/);
	assert.match(html, /<li>C001 · 春风商贸<\/li>/);
	assert.equal((await submit('同编号客户')).status, 409);
}

test('新增客户后查询，拒绝重复编号并比较数据库重开行为', async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'wiggly-customers-'));
	const renderCustomers = await buildCustomerPage(directory.path);
	await submitAndQuery(':memory:', renderCustomers);
	using memory = new DatabaseSync(':memory:');
	assert.equal(memory.prepare("SELECT name FROM sqlite_schema WHERE name = 'customers'").get(), undefined);

	const filename = join(directory.path, 'customers.sqlite');
	await submitAndQuery(filename, renderCustomers);
	using database = new DatabaseSync(filename);
	database.exec('ALTER TABLE customers ADD COLUMN source TEXT');
	const customers = database.prepare('SELECT code, name, source FROM customers').all();
	assert.deepEqual(customers.map(row => ({ ...row })), [{ code: 'C001', name: '春风商贸', source: null }]);
});
