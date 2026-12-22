/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

interface ProbeResponse {
	status: number;
	body: unknown;
}

/**
 * Use the same Node executable as the build, so SQLite need not be bundled into Electron.
 * The checker runs one request at a time over a private IPC channel. No request or error
 * from the generated application is written to the host's output streams.
 */
export class CheckRuntime {
	private readonly child: ChildProcess;
	private readonly closed: Promise<void>;
	private readonly stopped = new AbortController();

	constructor(node: string, directory: string, private readonly signal: AbortSignal) {
		signal.throwIfAborted();
		this.child = spawn(node, ['check-application.mjs'], {
			cwd: directory, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
			env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
		});
		this.closed = new Promise(resolve => {
			// The worker has no stdio pipes. Wait for process exit, independently of who closes IPC.
			this.child.once('exit', () => {
				this.stopped.abort();
				resolve();
			});
			this.child.once('error', () => {
				this.stopped.abort();
				if (!this.child.pid) { resolve(); }
			});
		});
	}

	/** A failed request invalidates this entire run. Never pair a late reply with the next probe. */
	async request(url: string, method: string, record?: Record<string, string | number | boolean | null>): Promise<ProbeResponse> {
		const signal = AbortSignal.any([this.signal, this.stopped.signal, AbortSignal.timeout(5000)]);
		signal.throwIfAborted();
		const reply = once(this.child, 'message', { signal });
		this.child.send({ url, method, record }, error => {
			if (error) { this.stopped.abort(); }
		});
		try {
			const [result] = await reply;
			return result;
		} catch (error) {
			if (this.child.pid && this.child.exitCode === null && this.child.signalCode === null) { this.child.kill('SIGKILL'); }
			throw error;
		}
	}

	/** Do not release the temporary directory until Node has closed its SQLite handle and IPC channel. */
	async close(): Promise<void> {
		if (this.child.connected) { this.child.disconnect(); }
		await this.closed;
	}
}
