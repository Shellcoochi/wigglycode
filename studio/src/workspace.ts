/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateApplication } from './application';
import { snapshot } from './applicationProject';
import type { Draft } from './protocol';

type Project = Awaited<ReturnType<typeof snapshot>>;

/**
 * The desktop keeps one immutable revision per accepted edit. Undo restores the design
 * and its page files together. Database contents and generated code are never rewound.
 */
export class Workspace {
	private readonly past: Project[] = [];
	private readonly future: Project[] = [];
	private readonly draftFile: string;
	/** Opaque workspace identity shared by draft and local editor preferences. */
	readonly storageKey: string;
	version = 1;

	constructor(readonly root: string, public project: Project, userData: string) {
		this.storageKey = createHash('sha256').update(JSON.stringify([root, project.projectId])).digest('hex');
		this.draftFile = join(userData, 'draft-' + this.storageKey + '.json');
	}

	readDraft(): Draft | undefined {
		if (!existsSync(this.draftFile)) { return; }
		const data = JSON.parse(readFileSync(this.draftFile, 'utf8'));
		return { app: validateApplication(data.app), base: validateApplication(data.base) };
	}

	/** IPC preserves edit order. Publish each complete draft with a single rename before leaving the window. */
	writeDraft(draft?: Draft) {
		if (!draft) { rmSync(this.draftFile, { force: true }); return; }
		const text = JSON.stringify({ app: validateApplication(draft.app), base: validateApplication(draft.base) });
		writeFileSync(this.draftFile + '.next', text, { mode: 0o600 });
		renameSync(this.draftFile + '.next', this.draftFile);
	}

	check(version: number | undefined) {
		if (version !== this.version) { throw new Error('设计已更新，请重新操作'); }
		this.project.check();
	}

	/** An external edit is a new baseline. Never replay undo entries over it. */
	async refresh() {
		try { this.project.check(); return false; }
		catch {
			const next = await snapshot(this.root);
			if (next.projectId !== this.project.projectId) { throw new Error('工程标识已变更，请重新打开应用'); }
			this.past.length = this.future.length = 0;
			this.project = next;
			this.version++;
			return true;
		}
	}

	async commit(write: (current: Project) => Promise<void>) {
		const previous = this.project;
		await write(previous);
		this.project = await snapshot(this.root);
		if (!isDeepStrictEqual(previous.app, this.project.app) || !isDeepStrictEqual(previous.pages, this.project.pages)) {
			this.past.push(previous);
			if (this.past.length > 50) { this.past.shift(); }
			this.future.length = 0;
		}
		this.version++;
		this.writeDraft();
	}

	async history(command: 'undo' | 'redo') {
		const [source, destination] = command === 'undo' ? [this.past, this.future] : [this.future, this.past];
		const revision = source.at(-1);
		if (!revision) { return false; }
		await this.project.restore(revision, revision.pages);
		const next = await snapshot(this.root);
		destination.push(this.project);
		source.pop();
		this.project = next;
		this.version++;
		this.writeDraft();
		return true;
	}
}
