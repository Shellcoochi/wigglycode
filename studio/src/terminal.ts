/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { userInfo } from 'node:os';
import { spawn, type IPty } from 'node-pty';
import type { TerminalCommand, TerminalEvent } from './protocol';

/** One project owns its PTYs. Neither the shell executable nor the working directory comes from a webview. */
export class ProjectTerminals {
	private readonly sessions = new Map<number, IPty>();
	constructor(private readonly root: string, private readonly emit: (event: TerminalEvent) => void) {}

	handle(command: TerminalCommand) {
		const { id } = command;
		if (!Number.isSafeInteger(id)) { throw new Error('无效的终端编号'); }
		const session = this.sessions.get(id);
		if (command.action === 'open' || command.action === 'resize') {
			const { cols, rows } = command;
			if (![cols, rows].every(n => Number.isInteger(n) && n > 0 && n <= 4096)) { throw new Error('无效的终端尺寸'); }
			if (command.action === 'resize') { session?.resize(cols, rows); return; }
			if (session) { throw new Error('终端已打开'); }
			const shell = process.platform === 'win32' ? 'powershell.exe' : userInfo().shell!;
			const pty = spawn(shell, [], { cwd: this.root, name: 'xterm-256color', cols, rows });
			this.sessions.set(id, pty);
			pty.onData(data => {
				if (this.sessions.get(id) === pty) { this.emit({ id, data }); }
			});
			pty.onExit(({ exitCode }) => {
				if (this.sessions.get(id) !== pty) { return; }
				this.sessions.delete(id);
				this.emit({ id, exitCode });
			});
		} else if (command.action === 'input' && typeof command.data === 'string') {
			session?.write(command.data);
		} else if (command.action === 'close' && session) {
			this.sessions.delete(id);
			session.kill();
		}
	}

	dispose() {
		for (const id of this.sessions.keys()) { this.handle({ action: 'close', id }); }
	}
}
