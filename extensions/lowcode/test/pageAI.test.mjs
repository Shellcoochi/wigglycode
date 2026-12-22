/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import * as vscode from './pageAI.vscode.mjs';

// Test the emitted extension module, substituting only the editor's built-in API.
const hooks = registerHooks({
	resolve(name, context, next) {
		return name === 'vscode'
			? { url: new URL('./pageAI.vscode.mjs', import.meta.url).href, format: 'module', shortCircuit: true }
			: next(name, context);
	}
});
const require = createRequire(import.meta.url);
const { PageAI } = require('../out/pageAI.js');
const { applyPageOperations } = require('../out/pageModel.js');
hooks.deregister();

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

/** Drive the same quick picks, password prompts and cancellable progress used by the command. */
function session(document = page) {
	const secrets = new Map();
	const messages = [];
	const inputs = [];
	const answers = [];
	const listeners = new Set();
	const token = {
		isCancellationRequested: false,
		onCancellationRequested(listener) {
			listeners.add(listener);
			return { dispose: () => listeners.delete(listener) };
		},
		cancel() {
			this.isCancellationRequested = true;
			for (const listener of listeners) {
				listener();
			}
		}
	};
	Object.assign(vscode.window, {
		showQuickPick(items) {
			const choice = answers.shift();
			const item = items.find(item => (item.action ?? item.label) === choice);
			assert.ok(item, `Missing choice ${choice}`);
			return item;
		},
		showInputBox(options) {
			inputs.push(options);
			const answer = answers.shift();
			if (answer !== undefined) {
				assert.equal(options.validateInput(answer), undefined);
			}
			return answer;
		},
		showWarningMessage: () => answers.shift(),
		showInformationMessage: message => messages.push(message),
		withProgress: (options, run) => {
			assert.equal(options.cancellable, true);
			return run({}, token);
		}
	});
	const ai = new PageAI({ secrets: {
		get: name => secrets.get(name),
		store: (name, value) => secrets.set(name, value),
		delete: name => secrets.delete(name)
	} });
	return {
		ai, token, listeners, secrets, messages, inputs,
		configure: (...values) => {
			answers.push(...values);
			return ai.configure();
		},
		generate: () => ai.generate(document, '修改姓名提示', token)
	};
}

function completion(content) {
	return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
}

test('配置、取消变更、替换密钥、连接测试及删除均只通过机密存储', async t => {
	const { configure, generate, secrets, inputs, messages } = session();
	const first = crypto.randomUUID();
	const second = crypto.randomUUID();
	await assert.rejects(generate(), /配置/);
	await configure('api', endpoint, 'test-model', first);
	assert.equal(inputs[2].password, true);
	assert.ok(inputs[0].validateInput('http://example.com/v1/chat/completions'));
	assert.ok(inputs[0].validateInput('https://name:password@example.com'));
	assert.equal(inputs[0].validateInput('https://example.com/v1/chat/completions'), undefined);
	const saved = [...secrets.values()];
	await configure('api', 'https://new.example.org', 'other-model', undefined);
	assert.deepEqual([...secrets.values()], saved);
	await configure('replace', second);
	assert.equal(secrets.size, 1);
	assert.ok(![...secrets.values()][0].includes(first));
	const fetch = t.mock.method(globalThis, 'fetch', async () => completion('{"operations":[]}'));
	await configure('test');
	const [url, request] = fetch.mock.calls[0].arguments;
	assert.equal(url, endpoint);
	assert.equal(request.headers.Authorization, `Bearer ${second}`);
	assert.equal(request.redirect, 'error');
	assert.match(request.body, /连接测试/);
	assert.doesNotMatch(request.body, /private-|请输入姓名/);
	assert.match(messages.at(-1), /测试成功/);
	await configure('delete', undefined);
	assert.equal(secrets.size, 1);
	await configure('delete', '删除');
	assert.equal(secrets.size, 0);
	await assert.rejects(generate(), /配置/);
	for (const key of [first, second]) {
		assert.ok(!JSON.stringify({ inputs, messages, body: request.body }).includes(key));
	}
});

test('模型仅接收设计标签和组件层次，生成过程不读取输入值或修改页面', async t => {
	const { configure, generate, listeners } = session();
	const key = crypto.randomUUID();
	await configure('api', endpoint, 'test-model', key);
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
	assert.equal(listeners.size, 0);
	assert.deepEqual(page, before);
});

test('预览前拒绝模型写入绑定、外部资源、脚本和组件不支持的属性', async t => {
	const { configure, generate } = session();
	await configure('api', endpoint, 'test-model', crypto.randomUUID());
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
	const { configure, generate } = session(original);
	await configure('api', endpoint, 'test-model', crypto.randomUUID());
	t.mock.method(globalThis, 'fetch', async () => completion(JSON.stringify({ operations })));
	const proposal = applyPageOperations(original, await generate());
	const [logo, box] = proposal.components[0].children;
	assert.deepEqual(logo, { ...image, title: '公司标识' });
	assert.deepEqual(box.children[0].props, { as: 'h2', children: '客户资料' });
	assert.deepEqual(box.children[0].style, operations[2].patch.style);
	assert.equal(original.components[0].children.length, 1);
});

test('认证失败、回显密钥、传输异常或错误 JSON 均不能泄露密钥或写入日志', async t => {
	const { configure, generate, listeners } = session();
	const key = crypto.randomUUID();
	const logs = ['log', 'warn', 'error'].map(method => t.mock.method(console, method, () => { }));
	await configure('api', endpoint, 'test-model', key);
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
		assert.equal(listeners.size, 0);
	}
	assert.ok(logs.every(log => log.mock.callCount() === 0));
});

test('取消连接测试中止 HTTP 请求并移除监听，已取消的编辑不发起新请求', async t => {
	const { configure, generate, token, listeners, messages } = session();
	await configure('api', endpoint, 'test-model', crypto.randomUUID());
	const fetch = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
		token.cancel();
		signal.throwIfAborted();
	});
	await assert.rejects(configure('test'), vscode.CancellationError);
	await assert.rejects(generate(), vscode.CancellationError);
	assert.equal(fetch.mock.callCount(), 1);
	assert.equal(listeners.size, 0);
	assert.doesNotMatch(messages.join(''), /测试成功/);
});

test('宿主模型按提供方和 ID 精确选择，流式文本仅解析为操作，不调用工具', async () => {
	const { configure, generate, token } = session();
	const model = {
		id: 'v1', vendor: 'test-provider', name: '编辑器模型',
		async sendRequest(messages, options, receivedToken) {
			assert.equal(receivedToken, token);
			assert.deepEqual(options, {});
			assert.doesNotMatch(messages[0].content, /private-/);
			return { text: ['{"operations":[', JSON.stringify(operation), ']}'] };
		}
	};
	vscode.lm.selectChatModels = async selector => {
		if (selector) {
			assert.deepEqual(selector, { vendor: model.vendor, id: model.id });
		}
		return [model];
	};
	await configure('editor', model.name);
	assert.deepEqual(await generate(), [operation]);
	vscode.lm.selectChatModels = async () => [];
	await assert.rejects(generate(), /重新选择/);
});

test('修复期间更换接口不会把工程或上轮结果转发到新地址', async t => {
	const { configure, ai, token } = session();
	await configure('api', endpoint, 'test-model', crypto.randomUUID());
	const request = ai.createSession(token);
	const fetch = t.mock.method(globalThis, 'fetch', async () => completion('{"operations":[]}'));
	const prompt = { system: '返回操作', user: '测试设计' };
	await request(prompt);
	await configure('api', 'https://new.example.org', 'other-model', crypto.randomUUID());
	await assert.rejects(request(prompt), /模型配置已更改/);
	assert.equal(fetch.mock.callCount(), 1);
});

test('只有模型操作格式错误可以进入修复，接入异常和密钥回显不能重试', async t => {
	const { InvalidModelResponse } = require('../out/modelRequest.js');
	const { configure, ai, token } = session();
	const key = crypto.randomUUID();
	await configure('api', endpoint, 'test-model', key);
	const request = ai.createSession(token);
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
