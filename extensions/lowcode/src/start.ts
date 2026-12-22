/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { emptyApp } from './application';
import { materialize } from './forms';
import { loadWebview } from './lowCodeComponentsView';
import { createProject, serialize } from './lowCodeProjectProvider';

const view = 'wigglycode.lowcode.home';

/** Create only inside a folder selected for this action. A concurrent project creation wins. */
export async function writeStarter(folder: string, input: unknown) {
	const { app, forms } = materialize(input);
	const directory = join(folder, '.lowcode');
	const pages = Object.values(forms);
	const manifest = createProject(app.name, pages.map(page => page.meta.id));
	await mkdir(directory);
	await mkdir(join(directory, 'pages'));
	for (const page of pages) {
		await writeFile(join(directory, 'pages', page.meta.id + '.page.json'), serialize(page), { flag: 'wx' });
	}
	await writeFile(join(directory, 'project.json'), serialize(manifest), { flag: 'wx' });
	// Application presence is the startup signal. Publish it only when all layouts are ready.
	await writeFile(join(directory, 'application.json'), serialize(app), { flag: 'wx' });
}

async function chooseFolder(starter?: unknown) {
	const [folder] = await vscode.window.showOpenDialog({
		title: starter ? '选择新应用的保存目录' : '选择 WigglyCode 工程目录',
		canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
		openLabel: starter ? '在该目录创建应用' : '打开应用'
	}) ?? [];
	if (!folder) { return; }
	if (folder.scheme !== 'file') { throw new Error('请选择本机文件夹'); }
	const directory = join(folder.fsPath, '.lowcode');
	if (starter) {
		if (existsSync(directory)) { throw new Error('该目录已有设计工程，请选择其他目录或直接打开应用'); }
		await writeStarter(folder.fsPath, starter);
	} else if (!existsSync(join(directory, 'application.json'))) {
		throw new Error('未找到应用设计，请选择已有工程的根目录');
	}
	await vscode.commands.executeCommand('vscode.openFolder', folder, { forceReuseWindow: true });
}

/** Opening or browsing templates needs no folder, disk writes or background service. */
export function startPage(context: vscode.ExtensionContext) {
	let current: vscode.WebviewPanel | undefined;
	return () => {
		if (current) { current.reveal(); return; }
		const panel = current = vscode.window.createWebviewPanel(view, 'WigglyCode', vscode.ViewColumn.Active, { retainContextWhenHidden: true });
		const listener = panel.webview.onDidReceiveMessage(async ({ command, payload }) => {
			try {
				if (command === 'ready') {
					await panel.webview.postMessage({ command: 'document', payload: { app: emptyApp(), version: 1 } });
				} else if (command === 'createProject') {
					await chooseFolder(payload.app);
				} else if (command === 'openProject') {
					await chooseFolder();
				} else if (command === 'closeHome') {
					panel.dispose();
				}
			} catch (error) {
				void vscode.window.showErrorMessage(error.message);
			}
		});
		panel.onDidDispose(() => { current = undefined; listener.dispose(); });
		loadWebview(panel.webview, context.extensionUri, 'home', readFileSync(join(context.extensionPath, 'webview-dist', 'app.css'), 'base64'));
	};
}
