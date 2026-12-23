/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { appendRevision } from './studio/editHistory';
import { applyPageOperations, type PageOperation, type PageSchema } from '../../src/pageModel';

export interface PageProposal {
	base: PageSchema;
	page: PageSchema;
	count: number;
}

/**
 * Form gestures and application edits use the same bounded undo window.
 * The filesystem sees only explicit saves.
 */
export class PageDocument {
	private history: PageSchema[];
	private index = 0;

	constructor(initial: PageSchema, private readonly display: (page: PageSchema) => void) {
		this.history = [initial];
	}

	get current() { return this.history[this.index]; }
	get canUndo() { return this.index > 0; }
	get canRedo() { return this.index < this.history.length - 1; }

	undo(): void {
		if (this.canUndo) { this.display(this.history[--this.index]); }
	}

	redo(): void {
		if (this.canRedo) { this.display(this.history[++this.index]); }
	}

	private commit(next: PageSchema): void {
		this.history = appendRevision(this.history, this.index, next);
		this.index = this.history.length - 1;
		this.display(next);
	}

	edit(operations: readonly PageOperation[]): void {
		this.commit(applyPageOperations(this.current, operations));
	}

	/** Hold AI changes outside the undo stack until the reviewed snapshot is accepted. */
	preview(base: PageSchema, operations: readonly PageOperation[]): PageProposal {
		if (base !== this.current) { throw new Error('表单已更改，请重新生成。'); }
		return { base, page: applyPageOperations(base, operations), count: operations.length };
	}

	apply(proposal: PageProposal): void {
		if (proposal.base !== this.current) { throw new Error('预览已过期，请重新生成。'); }
		this.commit(proposal.page);
	}
}
