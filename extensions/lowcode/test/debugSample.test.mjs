/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, getEventListeners } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { debugSample } from '../out/debugSample.js';

const banner = 'Debugger listening on ws://127.0.0.1:39242/f3b62a69-1184-429e-b3c4-caad8cab13fc';

/** No real executable, debugger, inspector port or sample file is used. */
function session(t) {
	const controller = new AbortController();
	const report = t.mock.fn();
	const child = Object.assign(new EventEmitter(), {
		pid: 100, exitCode: null, signalCode: null, stderr: new PassThrough(), kill: t.mock.fn()
	});
	const spawn = t.mock.method(childProcess, 'spawn', () => child);
	const run = () => debugSample('项目', 'check-validation.mjs', ['input.json', 'custom/validate.mjs'], controller.signal, report);
	function close(code) {
		child.stderr.end();
		child.emit('close', code);
	}
	return { controller, child, report, spawn, run, close };
}

test('调试仅绑定随机回环端口，连接说明不转发 WebSocket 标识和业务日志', async t => {
	const { controller, child, report, spawn, run, close } = session(t);
	const done = run();
	assert.deepEqual(spawn.mock.calls[0].arguments, [
		'node', ['--inspect-brk=127.0.0.1:0', 'check-validation.mjs', 'input.json', 'custom/validate.mjs'],
		{ cwd: '项目', windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } }
	]);
	child.stderr.write(banner.slice(0, 10));
	child.stderr.write(banner.slice(10) + '\r\n');
	child.stderr.write('不应显示的业务日志\n' + banner + '\n');
	assert.equal(report.mock.callCount(), 1);
	const [message, details] = report.mock.calls[0].arguments;
	assert.match(details, /chrome:\/\/inspect.*127\.0\.0\.1:39242/);
	assert.doesNotMatch(message + details, /ws:|f3b62a69|业务日志/);
	close(0);
	await done;
	assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
	controller.abort();
	assert.equal(child.kill.mock.callCount(), 0);
});

test('取消只结束本次子进程并等到关闭才允许清理输入，已取消的请求不会启动', async t => {
	const { controller, child, report, spawn, run, close } = session(t);
	let finished = false;
	const done = run().finally(() => { finished = true; });
	controller.abort();
	assert.deepEqual(child.kill.mock.calls[0].arguments, ['SIGKILL']);
	child.stderr.write(banner + '\n');
	assert.equal(report.mock.callCount(), 0);
	await Promise.resolve();
	assert.equal(finished, false);
	close(null);
	await assert.rejects(done, { name: 'AbortError' });
	assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
	await assert.rejects(run(), { name: 'AbortError' });
	assert.equal(spawn.mock.callCount(), 1);
});

for (const endpoint of ['0.0.0.0:39242', '127.0.0.1:65536']) {
	test('调试器拒绝异常监听地址 ' + endpoint, async t => {
		const { child, report, run, close } = session(t);
		const done = run();
		child.stderr.write(banner.replace('127.0.0.1:39242', endpoint) + '\n');
		assert.equal(report.mock.callCount(), 0);
		assert.equal(child.kill.mock.callCount(), 1);
		close(null);
		await assert.rejects(done, /未能建立本机调试会话/);
	});
}

test('调试提示无法显示时关闭已启动的子进程并隐藏内部诊断', async t => {
	const { child, report, run, close } = session(t);
	report.mock.mockImplementation(() => { throw new Error(banner); });
	const done = run();
	child.stderr.write(banner + '\n');
	assert.equal(child.kill.mock.callCount(), 1);
	close(null);
	await assert.rejects(done, { message: '无法显示调试连接信息' });
});

test('进程启动失败不回显原始错误和内部路径', async t => {
	const { child, run, close } = session(t);
	const done = run();
	child.emit('error', new Error(banner));
	close(-2);
	await assert.rejects(done, { message: '无法启动 Node.js 调试进程' });
});

test('校验模块执行异常时调试会话不会显示通过', async t => {
	const { child, run, close } = session(t);
	const done = run();
	child.stderr.write(banner + '\n');
	close(2);
	await assert.rejects(done, /校验模块执行异常/);
});
