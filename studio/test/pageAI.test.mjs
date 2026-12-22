/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { InvalidModelResponse } from '../out/modelRequest.js';
import { ModelSettings } from '../out/modelSettings.js';
import { proposePage } from '../out/pageAI.js';
import { applyPageOperations } from '../out/pageModel.js';

const endpoint = 'http://127.0.0.1:8080/v1/chat/completions';
const operation = { type: 'update', id: 'name', patch: { props: { placeholder: '客户名称' } } };
const page = {
	meta: { id: 'customers', name: '客户', version: '1.0.0' },
	components: [{
		id: 'root', componentName: 'Container', isContainer: true,
		children: [{
			id: 'name', title: '姓名', componentName: 'TextInput',
			props: { placeholder: '请输入姓名', value: 'private-customer' },
			bindings: { value: { type: 'static', value: 'private-binding' } }
		}]
	}],
	dataSources: [{
		id: 'customerAPI', name: '客户接口', type: 'api',
		config: { headers: { Authorization: 'private-auth' }, data: 'private-row' }
	}],
	variables: [{ id: 'customer', name: 'customer', type: 'string', defaultValue: 'private-default' }]
};

/** Use opaque handles for the OS keystore. Persist, rotate and delete the actual settings file. */
async function session(t, document = page) {
	const directory = await mkdtemp(join(tmpdir(), 'wiggly-model-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const sealed = new Map();
	const storage = {
		async isAsyncEncryptionAvailable() { return true; },
		getSelectedStorageBackend() { return 'gnome_libsecret'; },
		async encryptStringAsync(text) {
			const id = crypto.randomUUID();
			sealed.set(id, text);
			return Buffer.from(id);
		},
		async decryptStringAsync(buffer) {
			const result = sealed.get(buffer.toString());
			assert.ok(result);
			return { result, shouldReEncrypt: false };
		}
	};
	const ai = new ModelSettings(directory, storage);
	const controller = new AbortController();
	return {
		ai, controller, directory, storage,
		configure: (endpoint, model, apiKey) => ai.configure({ action: 'save', endpoint, model, apiKey }),
		generate: () => proposePage(document, '修改姓名提示', ai.createSession(controller.signal))
	};
}

function completion(content) {
	return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
}

test('密钥不出现在用户目录、设计内容和 IPC 返回值中，重启后可测试、轮换和删除', async t => {
	const { configure, generate, ai, directory, storage } = await session(t);
	const first = crypto.randomUUID();
	const second = crypto.randomUUID();
	await assert.rejects(generate(), /配置/);
	assert.deepEqual(await ai.configure({ action: 'get' }), { endpoint: '', model: '' });
	const result = await configure(endpoint, 'test-model', first);
	assert.equal(result.endpoint, endpoint);
	assert.ok(!JSON.stringify(result).includes(first));
	const [name] = await readdir(directory);
	const path = join(directory, name);
	const initial = await readFile(path);
	assert.ok(!initial.includes(first));
	if (process.platform !== 'win32') { assert.equal((await stat(path)).mode & 0o777, 0o600); }

	const reopened = new ModelSettings(directory, storage);
	assert.deepEqual(await reopened.configure({ action: 'get' }), { endpoint, model: 'test-model' });
	assert.equal((await configure(endpoint, 'test-model', second)).error, undefined);
	const replacement = await readFile(path);
	assert.notDeepEqual(replacement, initial);
	assert.ok(!replacement.includes(second));
	assert.deepEqual(await readdir(directory), [name]);

	const fetch = t.mock.method(globalThis, 'fetch', async () => completion('{"operations":[]}'));
	const probe = await reopened.configure({ action: 'test' });
	assert.match(probe.message, /测试成功/);
	assert.ok(!JSON.stringify(probe).includes(second));
	const [url, request] = fetch.mock.calls[0].arguments;
	assert.equal(url, endpoint);
	assert.equal(request.headers.Authorization, 'Bearer ' + second);
	assert.equal(request.redirect, 'error');
	assert.match(request.body, /连接测试/);
	assert.doesNotMatch(request.body, /private-|请输入姓名/);
	assert.ok(!request.body.includes(second));
	await reopened.configure({ action: 'delete' });
	assert.deepEqual(await readdir(directory), []);
	await assert.rejects(generate(), /配置/);
});

test('无效接口、缺少密钥或密钥库不可用时保留原配置，不写入明文', async t => {
	const { configure, ai, directory, storage } = await session(t);
	const key = crypto.randomUUID();
	const remote = 'https://example.com/v1/chat/completions';
	assert.equal((await configure(remote, 'test-model', key)).error, undefined);
	for (const url of ['http://example.com', 'https://name:password@example.org', 'invalid', 'https://example.org/#fragment']) {
		assert.ok((await configure(url, 'test-model', key)).error);
	}
	assert.ok((await configure(endpoint, '', key)).error);
	assert.ok((await configure(endpoint, 'test-model', '')).error);
	const path = join(directory, 'model.enc');
	const previous = await readFile(path);
	storage.isAsyncEncryptionAvailable = async () => false;
	assert.match((await configure(endpoint, 'test-model', key)).error, /密钥库/);
	storage.isAsyncEncryptionAvailable = async () => true;
	storage.encryptStringAsync = async () => { throw new Error(key); };
	assert.match((await configure(endpoint, 'test-model', key)).error, /无法保存/);
	assert.deepEqual(await readFile(path), previous);
	assert.deepEqual(await ai.configure({ action: 'get' }), { endpoint: remote, model: 'test-model' });
	await writeFile(path, key);
	const failure = await ai.configure({ action: 'get' });
	assert.match(failure.error, /解密/);
	assert.ok(!JSON.stringify(failure).includes(key));
});

test('模型仅接收设计标签和组件层次，生成过程不读取输入值或修改页面', async t => {
	const { configure, generate } = await session(t);
	const key = crypto.randomUUID();
	await configure(endpoint, 'test-model', key);
	const before = structuredClone(page);
	const fetch = t.mock.method(globalThis, 'fetch', async () => completion(JSON.stringify({ operations: [operation] })));
	assert.deepEqual(await generate(), [operation]);
	const { body } = fetch.mock.calls[0].arguments[1];
	assert.doesNotMatch(body, /private-/);
	assert.ok(!body.includes(key));
	const request = JSON.parse(body);
	assert.equal(request.model, 'test-model');
	const prompt = JSON.parse(request.messages[1].content);
	assert.equal(prompt.instruction, '修改姓名提示');
	assert.deepEqual(prompt.components[0].children[0], {
		id: 'name', title: '姓名', componentName: 'TextInput', props: { placeholder: '请输入姓名' }
	});
	assert.deepEqual(page, before);
});

test('预览前拒绝模型写入绑定、外部资源、脚本和组件不支持的属性', async t => {
	const { configure, generate } = await session(t);
	await configure(endpoint, 'test-model', crypto.randomUUID());
	const fetch = t.mock.method(globalThis, 'fetch');
	const image = { id: 'photo', componentName: 'Image' };
	const src = 'https://example.org/photo.png';
	const insertContainer = node => ({
		type: 'insert', parentId: 'root',
		node: { id: 'box', componentName: 'Container', isContainer: true, children: [node] }
	});
	for (const operations of [
		[insertContainer({ ...image, props: { src } })],
		[insertContainer({ ...image, bindings: { src: { type: 'static', value: src } } })],
		[insertContainer(image), { type: 'update', id: 'photo', patch: { props: { srcSet: src } } }],
		[{ ...operation, patch: { bindings: {} } }],
		[{ ...operation, patch: { props: { onClick: 'run()' } } }],
		[{ ...operation, patch: { props: { children: '输入框不能包含子节点' } } }],
		[{ ...operation, patch: { style: { backgroundImage: `url(${src})` } } }],
		[{ ...operation, patch: { style: { backgroundColor: `url(${src})` } } }],
		[{ ...operation, patch: { style: { width: `url(${src})` } } }],
		[{ type: 'execute', command: 'run()' }]
	]) {
		fetch.mock.mockImplementation(async () => completion(JSON.stringify({ operations })));
		await assert.rejects(generate(), /AI|禁止|discriminator/);
	}
	// Allowed property names still pass through the shared renderer constraints before preview.
	const heading = { id: 'heading', componentName: 'Text', props: { as: 'script' } };
	fetch.mock.mockImplementation(async () => completion(JSON.stringify({ operations: [insertContainer(heading)] })));
	await assert.rejects(async () => applyPageOperations(page, await generate()), /标签/);
});

test('模型可更新同批插入的节点，手工配置的外部图、样式和绑定保持原值', async t => {
	const image = {
		id: 'logo', componentName: 'Image', props: { src: 'https://example.org/logo.png' },
		bindings: { alt: { type: 'static', value: '公司' } }, style: { borderRadius: '10px' }
	};
	const original = {
		meta: { id: 'customers', name: '客户', version: '1.0.0' }, variables: [], dataSources: [],
		components: [{ id: 'root', componentName: 'Container', isContainer: true, children: [image] }]
	};
	const operations = [
		{ type: 'update', id: 'logo', patch: { title: '公司标识' } },
		{ type: 'insert', parentId: 'root', node: {
			id: 'box', componentName: 'Container', isContainer: true, props: { direction: 'col' },
			children: [{ id: 'heading', componentName: 'Text', props: { as: 'h2' } }]
		} },
		{ type: 'update', id: 'heading', patch: {
			props: { children: '客户资料' }, style: { width: '100%', height: 36, backgroundColor: '#ffffff' }
		} }
	];
	const { configure, generate } = await session(t, original);
	await configure(endpoint, 'test-model', crypto.randomUUID());
	t.mock.method(globalThis, 'fetch', async () => completion(JSON.stringify({ operations })));
	const proposal = applyPageOperations(original, await generate());
	const [logo, box] = proposal.components[0].children;
	assert.deepEqual(logo, { ...image, title: '公司标识' });
	assert.deepEqual(box.children[0].props, { as: 'h2', children: '客户资料' });
	assert.deepEqual(box.children[0].style, operations[2].patch.style);
	assert.equal(original.components[0].children.length, 1);
});

test('认证失败、回显密钥、传输异常或错误 JSON 均不能泄露密钥或写入日志', async t => {
	const { configure, generate } = await session(t);
	const key = crypto.randomUUID();
	const logs = ['log', 'warn', 'error'].map(method => t.mock.method(console, method, () => { }));
	await configure(endpoint, 'test-model', key);
	const fetch = t.mock.method(globalThis, 'fetch');
	for (const [reply, reason] of [
		[() => new Response(key, { status: 401 }), /拒绝访问/],
		[() => { throw new Error(key); }, /无法连接/],
		[() => new Response(key), /JSON/],
		[() => completion(key), /JSON/],
		[() => completion(JSON.stringify({ operations: [operation], code: key })), /operations/],
		[() => completion(JSON.stringify({ operations: [{ ...operation, patch: { title: key } }] })), /丢弃/]
	]) {
		fetch.mock.mockImplementation(async () => reply());
		await assert.rejects(generate(), error => reason.test(error.message) && !error.message.includes(key));
	}
	assert.ok(logs.every(log => log.mock.callCount() === 0));
});

test('取消连接测试中止 HTTP，已取消的编辑不发起新请求', async t => {
	const { configure, ai, generate, controller } = await session(t);
	await configure(endpoint, 'test-model', crypto.randomUUID());
	const fetch = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
		await ai.configure({ action: 'cancel' });
		signal.throwIfAborted();
	});
	assert.match((await ai.configure({ action: 'test' })).error, /取消/);
	controller.abort();
	await assert.rejects(generate(), { name: 'AbortError' });
	assert.equal(fetch.mock.callCount(), 1);
});

test('修复期间更换接口不会把工程或上轮结果转发到新地址', async t => {
	const { configure, ai, controller } = await session(t);
	await configure(endpoint, 'test-model', crypto.randomUUID());
	const request = ai.createSession(controller.signal);
	const fetch = t.mock.method(globalThis, 'fetch', async () => completion('{"operations":[]}'));
	const prompt = { system: '返回操作', user: '测试设计' };
	await request(prompt);
	await configure('https://new.example.org', 'other-model', crypto.randomUUID());
	await assert.rejects(request(prompt), /模型配置已更改/);
	assert.equal(fetch.mock.callCount(), 1);
});

test('只有模型操作格式错误可以进入修复，接入异常和密钥回显不能重试', async t => {
	const { configure, ai, controller } = await session(t);
	const key = crypto.randomUUID();
	await configure(endpoint, 'test-model', key);
	const request = ai.createSession(controller.signal);
	const fetch = t.mock.method(globalThis, 'fetch');
	for (const [response, retry] of [
		[completion('oops'), true],
		[completion('{"actions":[]}'), true],
		[new Response('oops'), false],
		[new Response(null, { status: 429 }), false],
		[completion(JSON.stringify({ operations: [{ type: 'name', name: key }] })), false]
	]) {
		fetch.mock.mockImplementation(async () => response);
		await assert.rejects(request({ system: '返回操作', user: '测试设计' }), error =>
			(error instanceof InvalidModelResponse) === retry && !error.message.includes(key));
	}
});
