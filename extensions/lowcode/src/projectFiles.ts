/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { linkSync, lstatSync, readFileSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Application } from './application';
import { identifier, type PageSchema } from './pageModel';

/** Order and stable IDs belong to the project. Names and layouts belong to individual pages. */
export const manifestSchema = z.object({
	id: identifier, name: z.string().min(1), version: z.literal('1.0.0'),
	pages: z.array(identifier).refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length, '页面 ID 重复')
}).strict();

export type ProjectDocument = z.infer<typeof manifestSchema> | Application | PageSchema;

/** Keep existing line endings when the workbench edits a document shared with an external editor. */
export function serialize(value: ProjectDocument, previous?: string): string {
	const text = JSON.stringify(value, null, 2) + '\n';
	return previous?.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
}

/** Only read regular documents beneath real design directories, never links to unrelated files. */
function checkDirectories(directory: string): void {
	for (const path of [directory, join(directory, 'pages')]) {
		if (!lstatSync(path).isDirectory()) { throw new Error('设计目录不能是链接或文件 · ' + path); }
	}
}

/**
 * One immutable read set per open revision. Compare the bytes again before committing a
 * proposal, import or undo, even when another editor wrote a same-size file in place.
 */
export function projectFiles(root: string) {
	const directory = join(root, '.lowcode');
	checkDirectories(directory);
	const originals = new Map<string, string>();

	async function read<T>(file: string, parse: (value: unknown) => T): Promise<T> {
		const path = join(directory, file);
		if (!lstatSync(path).isFile()) { throw new Error('设计文档必须是普通文件 · ' + file); }
		const text = await readFile(path, 'utf8');
		originals.set(file, text);
		try {
			return parse(JSON.parse(text));
		} catch (error) {
			throw new Error('.lowcode/' + file + ' · ' + (error instanceof SyntaxError ? 'JSON 格式错误' : error.message));
		}
	}

	function check(): void {
		checkDirectories(directory);
		for (const [file, text] of originals) {
			const path = join(directory, file);
			if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || readFileSync(path, 'utf8') !== text) {
				throw new Error('设计已变更，请重新打开应用 · ' + file);
			}
		}
	}

	/**
	 * Stage all writes on the same filesystem before publishing any. A new page must not
	 * replace an unlisted file. Existing files get a backup link for rollback on I/O failure.
	 * Undefined marks a page created by a previous save that is now being undone.
	 */
	async function commit(documents: Map<string, ProjectDocument | undefined>): Promise<void> {
		check();
		const edits = new Map<string, string | undefined>();
		for (const [file, value] of documents) {
			const before = originals.get(file);
			const after = value && serialize(value, before);
			if (before !== after) { edits.set(file, after); }
		}
		if (!edits.size) { return; }
		const stage = await mkdtemp(join(directory, '.save-'));
		const rollback: (() => void)[] = [];
		let keepBackups = false;
		try {
			const changes = [];
			for (const [file, text] of edits) {
				const path = join(directory, file);
				const pending = join(stage, changes.length + '.new');
				if (text !== undefined) { await writeFile(pending, text, { flag: 'wx', mode: 0o600 }); }
				changes.push({ file, path, pending, backup: join(stage, changes.length + '.old'), remove: text === undefined });
			}
			// Do not yield to a second save between the last check and publication.
			check();
			const names = new Set(readdirSync(join(directory, 'pages')).map(name => 'pages/' + name.toLowerCase()));
			for (const { file, path, pending, backup, remove } of changes) {
				if (originals.has(file)) {
					linkSync(path, backup);
					if (remove) { unlinkSync(path); }
					else { renameSync(pending, path); }
					rollback.push(() => renameSync(backup, path));
				} else {
					if (names.has(file.toLowerCase())) { throw new Error('页面标识被占用 · ' + file); }
					linkSync(pending, path);
					rollback.push(() => unlinkSync(path));
				}
			}
		} catch (error) {
			try {
				for (const undo of rollback.reverse()) { undo(); }
			} catch (recoveryError) {
				keepBackups = true;
				throw new Error('保存失败，未能还原全部文件，备份位于 ' + stage + ' · ' + recoveryError.message, { cause: error });
			}
			throw error;
		} finally {
			if (!keepBackups) { await rm(stage, { recursive: true, force: true }); }
		}
	}
	return { read, check, commit };
}
