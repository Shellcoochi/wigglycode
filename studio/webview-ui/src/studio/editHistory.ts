/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Application } from '../../../src/application';
import type { DocumentState } from './host';

const undoLimit = 50;

/** The saved revision remains the recovery baseline even after it falls out of the undo window. */
export interface Workspace extends DocumentState {
	history: readonly Application[];
	index: number;
}

/** A restored draft starts one step ahead of its saved revision. */
export function workspace({ app, version }: DocumentState, draft?: Application): Workspace {
	return { app, version, history: draft ? [app, draft] : [app], index: draft ? 1 : 0 };
}

/** Edits create immutable snapshots. Only the original revision is the saved baseline. */
export function currentDraft(state: Workspace): Application | null {
	const current = state.history[state.index];
	return current === state.app ? null : current;
}

/** Discard the redo branch first, keeping at most 50 predecessors plus the new revision. */
export function appendRevision<T>(history: readonly T[], index: number, next: T): T[] {
	const end = index + 1;
	const revisions = history.slice(Math.max(0, end - undoLimit), end);
	revisions.push(next);
	return revisions;
}

export function recordEdit(state: Workspace, next: Application): Workspace {
	const history = appendRevision(state.history, state.index, next);
	return { ...state, history, index: history.length - 1 };
}

/** Only a clean document may delegate to the desktop's saved-project undo stack. */
export function stepHistory(state: Workspace, command: 'undo' | 'redo'): Workspace | 'host' {
	const index = state.index + (command === 'undo' ? -1 : 1);
	if (index >= 0 && index < state.history.length) { return { ...state, index }; }
	return currentDraft(state) ? state : 'host';
}
