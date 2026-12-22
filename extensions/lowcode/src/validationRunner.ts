/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildEnvironment, customFile } from './generation';

const execute = promisify(execFile);
type DebugSample = (program: string, args: string[]) => Promise<void>;

/**
 * Replay just the user's hook. Keep the input outside the project and out of command lines,
 * and wait for the debug session to end before removing its input.
 */
export async function runSample(extension: string, root: string, input: string, debug?: DebugSample) {
	const env = await buildEnvironment('node');
	const temp = await mkdtemp(join(tmpdir(), 'wiggly-validation-'));
	try {
		const filename = join(temp, 'input.json');
		await writeFile(filename, input, { mode: 0o600 });
		const script = join(extension, 'runtime', 'check-validation.mjs');
		const args = [filename, join(root, customFile)];
		if (debug) {
			await debug(script, args);
			return { kind: 'ok' as const, message: '调试已结束，结果见调试控制台' };
		}
		try {
			const { stdout } = await execute('node', [script, ...args], { cwd: root, env, timeout: 10000 });
			return { kind: 'ok' as const, message: '校验通过', details: stdout.trim() };
		} catch (error) {
			// The checker distinguishes a business rejection from a broken module or malformed input.
			if (error.code === 1) { return { kind: 'error' as const, message: error.stdout.trim() }; }
			if (error.code === 2 || error.code === 3) {
				return { kind: 'error' as const, message: error.code === 2 ? '校验模块执行异常' : '校验样例格式错误', details: error.stderr.trim() };
			}
			if (error.killed) { throw new Error('校验执行超时，请检查模块是否包含耗时操作'); }
			throw error;
		}
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
