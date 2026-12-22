/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/**
 * Run the same checker as runSample, paused before it imports the project's validation module.
 * Send only the transient loopback port to the active dialog. Neither the inspector's WebSocket
 * identifier nor any output from the user's hook belongs in application logs or status history.
 */
export async function debugSample(root: string, program: string, args: string[], signal: AbortSignal,
	report: (message: string, details: string) => void): Promise<void> {
	signal.throwIfAborted();
	const child = spawn('node', ['--inspect-brk=127.0.0.1:0', program, ...args], {
		cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
	});
	const lines = createInterface({ input: child.stderr });
	const stop = () => {
		// The inspector may be paused inside a user hook that overrides normal termination.
		if (child.pid && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); }
	};
	signal.addEventListener('abort', stop, { once: true });
	try {
		const code = await new Promise<number | null>((resolve, reject) => {
			let ready = false;
			let failure: Error | undefined;
			child.once('error', () => { failure = new Error('无法启动 Node.js 调试进程'); });
			// Wait for close even on cancellation so runSample may safely remove the temporary input.
			child.once('close', exitCode => {
				if (signal.aborted) { reject(signal.reason); }
				else if (failure) { reject(failure); }
				else if (!ready) { reject(new Error('未能建立本机调试会话')); }
				else { resolve(exitCode); }
			});
			lines.once('line', line => {
				lines.close();
				child.stderr.resume();
				if (signal.aborted) { return; }
				const port = /^Debugger listening on ws:\/\/127\.0\.0\.1:(?<port>[1-9]\d{0,4})\/[0-9a-f-]+$/.exec(line)?.groups?.port;
				if (!port || Number(port) > 65535) { stop(); return; }
				try {
					report('连接本机调试器', [
						'在 Chrome 打开 chrome://inspect，点击 Configure，添加 127.0.0.1:' + port + '。',
						'找到 check-validation.mjs，点击 inspect。在 Sources 中继续执行或单步调试。',
						'如需在校验逻辑中暂停，可在 validate 函数内加入 debugger 语句。调试结束后关闭 DevTools。'
					].join('\n'));
					ready = true;
				} catch {
					failure = new Error('无法显示调试连接信息');
					stop();
				}
			});
		});
		if (code === 1) { throw new Error('校验未通过，请查看调试控制台'); }
		if (code === 2) { throw new Error('校验模块执行异常，请查看调试控制台'); }
		if (code === 3) { throw new Error('校验样例格式错误，请查看调试控制台'); }
		if (code !== 0) { throw new Error('调试进程异常结束'); }
	} finally {
		signal.removeEventListener('abort', stop);
		lines.close();
	}
}
