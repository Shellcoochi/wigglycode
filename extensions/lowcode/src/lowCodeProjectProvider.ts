/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { z } from 'zod';
import type { Application } from './application';
import { identifier, parseValue, validatePage, type PageSchema } from './pageModel';

/** The manifest owns ordering and stable file IDs. All page content, including names, lives in the page documents. */
const manifestSchema = z.object({
	id: identifier, name: z.string().min(1), version: z.literal('1.0.0'),
	pages: z.array(identifier).refine(ids => new Set(ids).size === ids.length, '页面 ID 重复')
}).strict();
const emptyLegacyProject = z.object({ name: z.string().min(1), version: z.literal('0.0.1'), pages: z.tuple([]) }).strict();
type ProjectFile = z.infer<typeof manifestSchema>;

/** Allocate a project identity exactly once when the user creates its design directory. */
export function createProject(name: string, pages: string[] = []): ProjectFile {
	return { id: crypto.randomUUID(), name, version: '1.0.0', pages };
}

/** Match the buffer's line endings so a local edit can be distinguished from an external replacement. */
export function serialize(value: ProjectFile | PageSchema | Application, eol = vscode.EndOfLine.LF): string {
	const text = JSON.stringify(value, null, 2) + '\n';
	return eol === vscode.EndOfLine.CRLF ? text.replaceAll('\n', '\r\n') : text;
}

/** A new file starts with an empty canvas. No sample data is loaded on read errors. */
export function newPage(name: string): PageSchema {
	const now = new Date().toISOString();
	return {
		meta: { id: crypto.randomUUID(), name, version: '1.0.0', createdAt: now, updatedAt: now },
		variables: [], dataSources: [],
		components: [{ id: 'root', componentName: 'Container', title: '页面', isContainer: true, props: { direction: 'col' }, children: [] }]
	};
}

/** Use the editor buffer, including unsaved text, for both the tree and the canvas. */
export function readPage(document: vscode.TextDocument): PageSchema {
	try {
		const page = validatePage(JSON.parse(document.getText()));
		if (!document.uri.path.endsWith(`/${page.meta.id}.page.json`)) {
			throw new Error(vscode.l10n.t("文件名与 meta.id 不一致。"));
		}
		return page;
	} catch (error) {
		throw new Error(`${vscode.workspace.asRelativePath(document.uri)} · ${error.message}`);
	}
}

/** The version check and edit creation must run synchronously before dispatch to the workbench. */
export async function replaceDocument(document: vscode.TextDocument, version: number, content: string): Promise<void> {
	if (document.isClosed || document.version !== version) {
		throw new Error(vscode.l10n.t("文档已改变，未覆盖新内容。请重新操作。"));
	}
	const edit = new vscode.WorkspaceEdit();
	edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), content);
	if (!await vscode.workspace.applyEdit(edit)) {
		throw new Error(vscode.l10n.t("无法应用更改，请检查当前文件状态。"));
	}
}

export class PageItem extends vscode.TreeItem {
	constructor(readonly uri: vscode.Uri, readonly name: string, problem?: string) {
		super(name);
		this.resourceUri = uri;
		this.description = problem;
		this.tooltip = problem ?? uri.fsPath;
		this.iconPath = new vscode.ThemeIcon(problem ? 'warning' : 'layout');
		this.contextValue = 'wigglycode.page';
		this.command = { command: problem ? 'wigglycode.lowcode.openSource' : 'wigglycode.lowcode.openDesigner', title: name, arguments: [this] };
	}
}

/** Project tree for the first workspace folder, matching the original initialization command. */
export class LowCodeProjectProvider implements vscode.TreeDataProvider<PageItem>, vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changed.event;
	private readonly disposables: vscode.Disposable[] = [this.changed];

	constructor() {
		const watcher = vscode.workspace.createFileSystemWatcher('**/.lowcode/{project.json,pages/*.page.json}');
		const refresh = () => this.changed.fire();
		this.disposables.push(watcher, watcher.onDidCreate(refresh), watcher.onDidChange(refresh), watcher.onDidDelete(refresh),
			vscode.workspace.onDidChangeTextDocument(event => {
				if (event.reason && event.document.uri.path.endsWith('.page.json')) {
					refresh();
				}
			}),
			vscode.workspace.onDidChangeWorkspaceFolders(refresh));
	}

	dispose(): void {
		this.disposables.forEach(item => item.dispose());
	}

	getTreeItem(item: PageItem): PageItem {
		return item;
	}

	get folder(): vscode.WorkspaceFolder {
		const folder = vscode.workspace.workspaceFolders?.[0];
		if (!folder) {
			throw new Error(vscode.l10n.t("请先打开一个工作区文件夹。"));
		}
		return folder;
	}

	private get file(): vscode.Uri {
		return vscode.Uri.joinPath(this.folder.uri, '.lowcode', 'project.json');
	}

	pageUri(id: string): vscode.Uri {
		return vscode.Uri.joinPath(this.folder.uri, '.lowcode', 'pages', id + '.page.json');
	}

	async exists(): Promise<boolean> {
		try {
			await vscode.workspace.fs.stat(this.file);
			return true;
		} catch (error) {
			if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') {
				return false;
			}
			throw error;
		}
	}

	/** Legacy initialization wrote only an empty list. Upgrade that specific shape on the first page creation. */
	async load() {
		const document = await vscode.workspace.openTextDocument(this.file);
		try {
			const value = JSON.parse(document.getText());
			const legacy = emptyLegacyProject.safeParse(value);
			const project: ProjectFile = legacy.success
				? { ...legacy.data, version: '1.0.0', id: crypto.randomUUID() }
				: parseValue(manifestSchema, value);
			// A legacy manifest gets a new identity on every load until the first explicit save.
			return { document, version: document.version, project, needsManifestSave: legacy.success || document.isDirty };
		} catch (error) {
			throw new Error(`.lowcode/project.json · ${error.message}`);
		}
	}

	private items(project: ProjectFile): Promise<PageItem[]> {
		return Promise.all(project.pages.map(async id => {
			const uri = this.pageUri(id);
			try {
				return new PageItem(uri, readPage(await vscode.workspace.openTextDocument(uri)).meta.name);
			} catch (error) {
				return new PageItem(uri, id, error.message);
			}
		}));
	}

	async getChildren(): Promise<PageItem[]> {
		if (!vscode.workspace.workspaceFolders?.length || !await this.exists()) {
			return [];
		}
		return this.items((await this.load()).project);
	}

	/** Create without overwrite even when a second window initializes the same folder concurrently. */
	async initialize(): Promise<void> {
		if (await this.exists()) {
			await this.load();
			void vscode.window.showInformationMessage(vscode.l10n.t("项目已经初始化，原有清单保持不变。"));
			return;
		}
		await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.folder.uri, '.lowcode', 'pages'));
		const edit = new vscode.WorkspaceEdit();
		const project = createProject(this.folder.name);
		edit.createFile(this.file, { overwrite: false, contents: new TextEncoder().encode(serialize(project)) });
		if (!await vscode.workspace.applyEdit(edit)) {
			throw new Error(vscode.l10n.t("无法创建工程清单。"));
		}
		this.changed.fire();
	}

	async choose(): Promise<PageItem | undefined> {
		if (!await this.exists()) {
			throw new Error(vscode.l10n.t("请先初始化 WigglyCode 项目。"));
		}
		const items = await this.getChildren();
		if (items.length === 0) {
			throw new Error(vscode.l10n.t("项目还没有页面，请先新建页面。"));
		}
		if (items.length === 1) {
			return items[0];
		}
		const pick = await vscode.window.showQuickPick(items.map(item => ({ label: item.name, item })), { title: vscode.l10n.t("打开页面") });
		return pick?.item;
	}

	private async askName(project: ProjectFile, current?: PageItem) {
		const others = (await this.items(project)).filter(item => item.uri.toString() !== current?.uri.toString());
		const result = await vscode.window.showInputBox({
			title: current ? vscode.l10n.t("重命名页面") : vscode.l10n.t("新建页面"),
			prompt: vscode.l10n.t("页面名称"), value: current?.name,
			validateInput: value => !value.trim() || others.some(item => item.name === value.trim())
				? vscode.l10n.t("请填写非空且不重复的页面名称。") : undefined
		});
		return result?.trim();
	}

	async create(): Promise<PageItem | undefined> {
		if (!await this.exists()) {
			await this.initialize();
		}
		const { project, document, version } = await this.load();
		const name = await this.askName(project);
		if (!name) {
			return;
		}
		if (document.isDirty || document.version !== version || document.isClosed) {
			throw new Error(vscode.l10n.t("工程清单已变化，请先保存并重新新建页面。"));
		}
		const page = newPage(name);
		const uri = this.pageUri(page.meta.id);
		const edit = new vscode.WorkspaceEdit();
		// Group creation and manifest update into one user-visible workspace edit.
		edit.createFile(uri, { overwrite: false, contents: new TextEncoder().encode(serialize(page)) });
		project.pages.push(page.meta.id);
		edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), serialize(project));
		if (!await vscode.workspace.applyEdit(edit) || !await document.save()) {
			throw new Error(vscode.l10n.t("页面清单保存失败，请检查 .lowcode/project.json。"));
		}
		this.changed.fire();
		return new PageItem(uri, name);
	}

	async rename(item: PageItem): Promise<void> {
		const document = await vscode.workspace.openTextDocument(item.uri);
		const version = document.version;
		const wasDirty = document.isDirty;
		const page = readPage(document);
		const name = await this.askName((await this.load()).project, item);
		if (!name || name === page.meta.name) {
			return;
		}
		page.meta.name = name;
		page.meta.updatedAt = new Date().toISOString();
		await replaceDocument(document, version, serialize(page, document.eol));
		// Preserve the user's decision to leave earlier changes unsaved.
		if (!wasDirty && !await document.save()) {
			throw new Error(vscode.l10n.t("重命名未保存。"));
		}
		this.changed.fire();
	}
}
