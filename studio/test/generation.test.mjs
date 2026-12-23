/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fromBuffer } from 'yauzl';
import { customerApp } from '../out/application.js';
import { Delivery } from '../out/delivery.js';
import { exportDesign, materialize, parseDesign, portable } from '../out/forms.js';
import { buildEnvironment, businessFile, customFile, exportSource, generate, sourceArchive, withBuiltSource } from '../out/generation.js';

const extension = join(import.meta.dirname, '..');
const read = file => readFileSync(file, 'utf8');
const business = read(join(extension, 'runtime/business.mts')) + `
const check: Check = value => value === 'INVALID' ? '请修改示例值' : undefined;
rules.push({ tableId: 'customers', fieldId: 'code', check });
rules.push({ tableId: 'followups', fieldId: 'content', check });
`;
const validator = `export function validate({ tableId, record }) {
	if (tableId === 'followups' && !record.content.trim()) {
		return '跟进内容不能全为空格';
	}
}
`;

test('生成前检查本机 Node.js，构建子进程仅接收必要的环境变量', async () => {
	const env = await buildEnvironment(process.execPath);
	assert.deepEqual(env, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
	await assert.rejects(buildEnvironment(join(extension, 'missing-node')), /需要 Node.js 24.*PATH/);
});

/** A manual form arrangement and local data source exercise both export boundaries. */
function project(root) {
	const id = randomUUID();
	const design = materialize(customerApp());
	const customers = design.forms.customers;
	const nodes = customers.components[0].children;
	nodes.unshift(nodes.splice(1, 1)[0]);
	nodes[0].style = { padding: 16 };
	customers.dataSources.push({
		id: 'local', type: 'api', name: '原型接口',
		config: { url: 'https://example.invalid', headers: { Authorization: 'PRIVATE_KEY_001' }, data: [{ code: 'PRIVATE_ROW_001' }] }
	});
	mkdirSync(join(root, 'custom'));
	writeFileSync(join(root, customFile), validator);
	const build = (input = design, confirm = assert.fail) => generate(extension, process.execPath, root, id, input, confirm);
	return { id, design, build };
}

/** Unpack the ZIP, without referencing the source directory or the extension's runtime files. */
async function unpack(archive, destination) {
	const zip = await promisify(fromBuffer)(archive, { lazyEntries: true });
	const open = promisify(zip.openReadStream.bind(zip));
	const names = [];
	try {
		for (let index = 0; index < zip.entryCount; index++) {
			const pending = once(zip, 'entry');
			zip.readEntry();
			const [entry] = await pending;
			const path = join(destination, entry.fileName);
			const contents = await text(await open(entry));
			assert.doesNotMatch(contents, /PRIVATE_KEY_001|PRIVATE_ROW_001/, entry.fileName);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, contents, { flag: 'wx' });
			names.push(entry.fileName);
		}
	} finally {
		zip.close();
	}
	return names;
}

test('重复生成和源码压缩包逐字节一致，设计包可重开且不携带连接或样本', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'generate-'));
	const { design, build } = project(temp.path);
	writeFileSync(join(temp.path, businessFile), business);
	const clean = portable(design);
	assert.deepEqual(clean.forms.customers.dataSources[0].config, {});
	assert.match(JSON.stringify(design), /PRIVATE_KEY_001/);
	const saved = JSON.stringify(exportDesign(clean, []));
	assert.doesNotMatch(saved, /PRIVATE_KEY_001|PRIVATE_ROW_001/);
	assert.doesNotMatch(saved, /请修改示例值/);
	const first = await build();
	const second = await build(parseDesign(JSON.parse(saved)));
	assert.equal(first.version, second.version);
	assert.deepEqual(first.files, second.files);
	assert.deepEqual(await sourceArchive(first), await sourceArchive(second));
	assert.equal(read(join(temp.path, customFile)), validator);
	assert.equal(read(join(temp.path, businessFile)), business);
	assert.equal(second.files[businessFile], business);
	assert.deepEqual(JSON.parse(first.files['public/forms.json']), clean.forms);
});

test('单独导出不改写生成目录，离线解压、构建并执行包内的手写校验', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'source-export-'));
	const { id, design, build } = project(temp.path);
	writeFileSync(join(temp.path, businessFile), business);
	const zip = () => exportSource(extension, process.execPath, temp.path, id, design);
	const direct = await zip();
	assert.equal(existsSync(join(temp.path, '.wiggly')), false);
	const generated = await build();
	assert.equal(direct.version, generated.version);
	const changed = join(generated.directory, 'public/index.html');
	const local = join(generated.directory, '.env');
	writeFileSync(changed, '手改首页');
	writeFileSync(local, 'KEY=PRIVATE_KEY_001');
	const { archive } = await zip();
	assert.deepEqual(archive, direct.archive);
	assert.equal(read(changed), '手改首页');
	assert.equal(read(local), 'KEY=PRIVATE_KEY_001');

	const output = join(temp.path, '独立源码');
	const names = await unpack(archive, output);
	assert.ok(names.includes('check-validation.mjs'));
	assert.equal(read(join(output, 'projection.mjs')), read(join(extension, 'runtime/projection.mjs')));
	assert.match(read(join(output, 'Dockerfile')), /^COPY .*\bprojection\.mjs\b/m);
	assert.ok(!names.includes('.env'));
	assert.equal(read(join(output, customFile)), validator);
	assert.equal(read(join(output, businessFile)), business);
	assert.equal(read(join(output, 'public/index.html')), generated.files['public/index.html']);
	await promisify(execFile)(process.execPath, ['build.mjs'], {
		cwd: output, env: { SystemRoot: process.env.SystemRoot }, timeout: 10000
	});
	const { write, list } = await import(pathToFileURL(join(output, 'database.mjs')).href);
	const { loadValidation } = await import(pathToFileURL(join(output, 'server.mjs')).href);
	using db = new DatabaseSync(':memory:');
	db.exec(read(join(output, 'schema.sql')));
	const app = JSON.parse(read(join(output, 'application.json')));
	const validate = await loadValidation(app);
	const [customers, followups] = app.tables;
	await assert.rejects(loadValidation({ tables: [customers] }), /字段不存在.*followups.content/);
	assert.throws(() => write(db, app, customers, 'create', undefined, { code: 'INVALID', name: '客户' }, validate),
		{ status: 422, message: '请修改示例值' });
	assert.deepEqual(list(db, customers, new URLSearchParams()), []);
	const customer = write(db, app, customers, 'create', undefined, { code: 'C001', name: '测试客户' }, validate);
	const follow = content => write(db, app, followups, 'create', undefined, { customerId: customer.id, content }, validate);
	assert.throws(() => follow('INVALID'), { status: 422, message: '请修改示例值' });
	assert.throws(() => follow('   '), { status: 422, message: '跟进内容不能全为空格' });
	assert.deepEqual(list(db, followups, new URLSearchParams()), []);
	const record = follow('已联系');
	write(db, app, customers, 'disable', customer.id, { active: false }, validate);
	assert.throws(() => follow('再次联系'), { status: 409 });
	assert.deepEqual(list(db, followups, new URLSearchParams()), [record]);
});

test('重复生成前核对业务函数快照，业务函数参与版本计算，构建不执行手写代码', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'source-business-'));
	const { id, design, build } = project(temp.path);
	const first = await build();
	const path = join(temp.path, businessFile);
	await assert.rejects(withBuiltSource(extension, process.execPath, temp.path, id, design, async (_, check) => {
		writeFileSync(path, business);
		await check();
	}), /业务函数已更改/);
	await promisify(execFile)(process.execPath, [
		join(extension, 'node_modules/typescript/bin/tsc'), '--ignoreConfig', '--noEmit', '--target', 'es2024',
		'--module', 'nodenext', '--strict', '--erasableSyntaxOnly', '--skipLibCheck', path
	], { cwd: temp.path, timeout: 20000 });
	writeFileSync(path, business + '\nthrow new Error("仅运行时加载");');
	const second = await build();
	assert.notEqual(first.version, second.version);
	writeFileSync(path, 'export const rules = [;');
	await assert.rejects(build(), /SyntaxError/);
	assert.equal(read(join(first.directory, businessFile)), second.files[businessFile]);
});

test('拒绝覆盖、确认期间继续编辑、无效手写代码和自建文件均保留原输出', async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'protect-'));
	const { design, build } = project(temp.path);
	const source = await build();
	const file = 'public/index.html';
	const destination = join(source.directory, file);
	writeFileSync(destination, '手改首页');
	await assert.rejects(build(design, async diff => {
		assert.deepEqual(diff.files, [file]);
		assert.equal(read(join(diff.current, file)), '手改首页');
		assert.equal(read(join(diff.next, file)), source.files[file]);
		return false;
	}), /已保留原生成文件/);
	assert.equal(read(destination), '手改首页');
	await assert.rejects(build(design, async () => {
		writeFileSync(destination, '确认期间保存');
		return true;
	}), /确认期间文件已变更/);
	assert.equal(read(destination), '确认期间保存');
	await build(design, async () => true);
	assert.equal(read(destination), source.files[file]);
	writeFileSync(join(temp.path, customFile), 'export function validate(');
	await assert.rejects(build(), /SyntaxError/);
	assert.equal(read(join(source.directory, customFile)), validator);
	writeFileSync(join(temp.path, customFile), validator);
	const local = join(source.directory, '.env');
	writeFileSync(local, 'API_KEY=PRIVATE_KEY_001');
	await assert.rejects(build(), /自建文件.*\.env/);
	assert.equal(read(local), 'API_KEY=PRIVATE_KEY_001');
	const names = await unpack(await sourceArchive(source), join(temp.path, 'archive'));
	assert.ok(!names.includes('.env'));
	assert.deepEqual(names, Object.keys(source.files).sort());
});

/** Build and start using the exported scripts only, with an empty home directory and offline npm. */
async function standalone(directory) {
	const signal = join(directory, 'status.json');
	const env = {
		PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: directory,
		PORT: '0', WIGGLY_CONTROL_FILE: signal, npm_config_offline: 'true', npm_config_update_notifier: 'false'
	};
	const npm = process.env.npm_execpath ? process.execPath : 'npm';
	const args = process.env.npm_execpath ? [process.env.npm_execpath] : [];
	await promisify(execFile)(npm, [...args, 'run', 'build'], { cwd: directory, env, timeout: 20000 });
	assert.equal(existsSync(join(directory, 'node_modules')), false);
	const child = spawn(npm, [...args, '--silent', 'start'], { cwd: directory, env });
	const exit = once(child, 'exit');
	let errors = '';
	child.stderr.on('data', chunk => errors += chunk);
	const [ready] = await Promise.race([once(child.stdout, 'data'), exit]);
	assert.ok(Buffer.isBuffer(ready), errors);
	const { url, version } = JSON.parse(ready);
	return {
		url, version,
		async [Symbol.asyncDispose]() {
			writeFileSync(signal, 'stop');
			assert.deepEqual(await exit, [0, null], errors);
		}
	};
}

async function api(url, resource, status, data) {
	const response = await fetch(url + '/api/' + resource, data && {
		method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
	});
	const body = await response.json();
	assert.equal(response.status, status, JSON.stringify(body));
	return body;
}

async function verifyCustomRule(url, customerId) {
	const failure = await api(url, 'followups', 422, { customerId, content: '   ' });
	assert.equal(failure.error, '跟进内容不能全为空格');
	assert.deepEqual(await api(url, 'followups', 200), []);
}

async function freePort() {
	await using server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return server.address().port;
}

test('独立 ZIP 可离线构建运行，部署同版后新增来源字段保留历史数据、布局、表达式和手写校验', { timeout: 30000 }, async () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'export-'));
	const { id, design, build } = project(temp.path);
	const first = await build();
	const output = join(temp.path, '独立源码');
	const names = await unpack(await sourceArchive(first), output);
	for (const file of ['frontend/webview-ui/src/app.tsx', 'openapi.json', 'schema.sql', 'compose.yaml', 'Dockerfile', '.env.example', 'README.md']) {
		assert.ok(names.includes(file), file);
	}
	const customer = { code: 'C001', name: '春风商贸' };
	{
		await using service = await standalone(output);
		assert.equal(service.version, first.version);
		assert.equal((await fetch(service.url)).status, 200);
		const row = await api(service.url, 'customers', 201, customer);
		await verifyCustomRule(service.url, row.id);
		await api(service.url, 'followups', 201, { customerId: row.id, content: '首次联系' });
		await api(service.url, 'customers/' + row.id + '/disable', 200, {});
		await api(service.url, 'followups', 409, { customerId: row.id, content: '停用后不应保存' });
		assert.equal((await api(service.url, 'followups', 200)).length, 1);
	}
	const target = { directory: join(temp.path, '正式发布'), port: await freePort(), projectId: id };
	const delivery = new Delivery(process.execPath, () => { });
	const deployed = await delivery.deploy(first.directory, target);
	try {
		assert.equal(deployed.version, first.version);
		assert.deepEqual(await api(deployed.url, 'customers', 200), []);
		const original = await api(deployed.url, 'customers', 201, customer);
		const app = structuredClone(design.app);
		app.tables[0].fields.push({ id: 'source', label: '客户来源', type: 'text', required: false, unique: false });
		for (const property of ['fields', 'columns', 'filters']) {
			app.pages[0][property].push('source');
		}
		const next = await build(materialize(app, design.forms, design.app));
		assert.notEqual(next.version, first.version);
		assert.equal(read(join(temp.path, customFile)), validator);
		const plan = await delivery.preflight(next.directory, target);
		assert.deepEqual(plan, { sql: ['ALTER TABLE "customers" ADD COLUMN "source" TEXT;'], blocked: [] });
		const upgraded = await delivery.deploy(next.directory, target);
		assert.equal(upgraded.version, next.version);
		assert.deepEqual(await api(upgraded.url, 'customers', 200), [{ ...original, source: null }]);
		const forms = await (await fetch(upgraded.url + '/forms.json')).json();
		const nodes = forms.customers.components[0].children;
		assert.deepEqual(nodes[0], design.forms.customers.components[0].children[0]);
		assert.ok(nodes.some(node => node.id === 'field_source'));
		const schema = await api(upgraded.url, 'schema', 200);
		assert.equal(schema.pages[0].display, '{{code}} · {{name}}');
		assert.ok(schema.pages[0].filters.includes('source'));
		await verifyCustomRule(upgraded.url, original.id);
		const added = await api(upgraded.url, 'customers', 201, { code: 'C002', name: '蓝湾', source: '展会' });
		assert.deepEqual(await api(upgraded.url, 'customers?source=展会', 200), [added]);
	} finally {
		await delivery.stopDeployment(target);
	}
});
