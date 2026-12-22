/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import * as vscode from 'vscode';
import { emptyApp, validateApplication, type Application } from './application';
import { materialize, type Design, type Forms } from './forms';
import { LowCodeProjectProvider, readPage, serialize } from './lowCodeProjectProvider';
import type { PageSchema } from './pageModel';
import type { planImport } from './projectImport';

export function readApplication(document: vscode.TextDocument): Application {
	try {
		return validateApplication(JSON.parse(document.getText()));
	} catch (error) {
		throw new Error('.lowcode/application.json · ' + error.message);
	}
}

/** The studio and M1 tree always operate on the same project in the first local workspace folder. */
export function applicationUri(projects: LowCodeProjectProvider): vscode.Uri {
	const root = projects.folder.uri;
	if (root.scheme !== 'file') { throw new Error('全栈应用需要本机工作区文件夹'); }
	return vscode.Uri.joinPath(root, '.lowcode', 'application.json');
}

export async function initializeApplication(projects: LowCodeProjectProvider): Promise<vscode.Uri> {
	const uri = applicationUri(projects);
	if (!await projects.exists()) { await projects.initialize(); }
	await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(projects.folder.uri, '.lowcode', 'pages'));
	const edit = new vscode.WorkspaceEdit();
	edit.createFile(uri, { ignoreIfExists: true, contents: new TextEncoder().encode(serialize(emptyApp())) });
	if (!await vscode.workspace.applyEdit(edit)) { throw new Error('无法创建应用设计文件'); }
	return uri;
}

/** Capture versions before a model request. An intervening edit to any affected page invalidates the proposal. */
export async function snapshot(projects: LowCodeProjectProvider, document: vscode.TextDocument, version: number, scope: 'forms' | 'project' = 'forms') {
	const before = readApplication(document);
	const versions = new Map([[document, version]]);
	const manifest = await projects.load();
	versions.set(manifest.document, manifest.version);
	const documents = new Map<string, vscode.TextDocument>();
	const forms: Forms = Object.create(null);
	const pages: PageSchema[] = [];
	// Keep removed table layouts in the page tree. Re-adding a table must not overwrite a user's layout.
	for (const id of manifest.project.pages) {
		const form = id.startsWith('form_');
		if (!form && scope !== 'project') { continue; }
		const page = await vscode.workspace.openTextDocument(projects.pageUri(id));
		versions.set(page, page.version);
		documents.set(id, page);
		const value = readPage(page);
		pages.push(value);
		if (form) { forms[id.slice('form_'.length)] = value; }
	}
	const check = () => {
		for (const [doc, revision] of versions) {
			if (doc.isClosed || doc.version !== revision) {
				throw new Error('设计已变更，请重新操作 · ' + vscode.workspace.asRelativePath(doc.uri));
			}
		}
	};
	check();

	/** Prepare all content before dispatching one undoable workspace edit. */
	async function save({ app, forms }: Design, incoming?: ReturnType<typeof planImport>): Promise<void> {
		check();
		const edit = new vscode.WorkspaceEdit();
		const changed = new Map<vscode.TextDocument, string>();
		function replace(doc: vscode.TextDocument, text: string) {
			if (incoming && doc.isDirty) { throw new Error('请先保存当前更改再导入 · ' + vscode.workspace.asRelativePath(doc.uri)); }
			if (doc.getText() !== text) {
				edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
				changed.set(doc, text);
			} else if (doc.isDirty) {
				changed.set(doc, text);
			}
		}
		const project = structuredClone(manifest.project);
		const folder = vscode.Uri.joinPath(projects.folder.uri, '.lowcode', 'pages');
		const names = new Set((await vscode.workspace.fs.readDirectory(folder)).map(([name]) => name.toLowerCase()));
		check();
		if (incoming) { project.pages = incoming.order; }
		for (const page of incoming ? incoming.changes : Object.values(forms)) {
			const id = page.meta.id;
			const previous = documents.get(id);
			if (previous) {
				replace(previous, serialize(page, previous.eol));
			} else {
				const name = id.toLowerCase() + '.page.json';
				if (names.has(name)) { throw new Error('页面标识被占用 · ' + id); }
				names.add(name);
				edit.createFile(projects.pageUri(id), { overwrite: false, contents: new TextEncoder().encode(serialize(page)) });
				if (!incoming) { project.pages.push(id); }
			}
		}
		replace(manifest.document, serialize(project, manifest.document.eol));
		replace(document, serialize(app, document.eol));
		if (edit.size && !await vscode.workspace.applyEdit(edit)) {
			throw new Error('应用保存失败，请检查页面文件冲突');
		}
		for (const [doc, expected] of changed) {
			if (doc.getText() !== expected) { throw new Error('文档在保存期间已改变 · ' + doc.fileName); }
			if (doc.isDirty && !await doc.save()) { throw new Error('未能保存 · ' + doc.fileName); }
		}
	}
	return {
		projectId: manifest.project.id, needsManifestSave: manifest.needsManifestSave, pages,
		prepare: (input: unknown) => materialize(input, forms, before), check, save
	};
}
