/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { applyPageOperations, type PageOperation, type PageSchema } from '../../src/pageModel';

/** These commands operate on the text document and must observe all preceding canvas edits. */
export type DocumentCommand = 'save' | 'undo' | 'redo';

export type DocumentMessage =
	| { command: 'document'; payload: { page: PageSchema; version: number } }
	| { command: 'invalid'; payload: { message: string } }
	| { command: 'accepted'; payload: { version: number } }
	| { command: DocumentCommand };

type WebviewMessage =
	| { command: 'edit'; payload: { page: PageSchema; version: number } }
	| { command: DocumentCommand };

/**
 * One instance per custom editor. The text document owns history and versions.
 * Update the visible tree immediately, but only send a new snapshot after the
 * host has acknowledged the previous write and supplied its resulting version.
 */
export class PageDocument {
	private version = 0;
	private page: PageSchema | undefined;
	private submitted: PageSchema | undefined;
	private readonly commands: DocumentCommand[] = [];

	constructor(
		private readonly post: (message: WebviewMessage) => void,
		private readonly display: (state: PageSchema | string) => void,
	) { }

	/** Apply a single user gesture to the latest local tree, including unacknowledged changes. */
	edit(operations: readonly PageOperation[]): void {
		if (!this.page) {
			return;
		}
		this.page = applyPageOperations(this.page, operations);
		this.display(this.page);
		if (!this.submitted) {
			this.submit(this.page);
		}
	}

	private submit(page: PageSchema): void {
		this.submitted = page;
		this.post({ command: 'edit', payload: { page, version: this.version } });
	}

	/** A replacement document (undo, text edit or conflict) supersedes the entire local draft. */
	receive(message: DocumentMessage): void {
		switch (message.command) {
			case 'document':
			case 'invalid':
				this.commands.length = 0;
				this.submitted = undefined;
				if (message.command === 'document') {
					this.version = message.payload.version;
					this.page = message.payload.page;
					this.display(this.page);
				} else {
					this.page = undefined;
					this.display(message.payload.message);
				}
				break;
			case 'accepted':
				if (!this.submitted || !this.page || message.payload.version < this.version) {
					return;
				}
				this.version = message.payload.version;
				if (this.submitted !== this.page) {
					this.submit(this.page);
					return;
				}
				this.submitted = undefined;
				for (const command of this.commands.splice(0)) {
					this.post({ command });
				}
				break;
			case 'undo':
			case 'redo':
			case 'save':
				if (this.submitted) {
					this.commands.push(message.command);
				} else {
					this.post({ command: message.command });
				}
				break;
		}
	}
}
