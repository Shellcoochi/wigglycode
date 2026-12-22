/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { applicationUri, initializeApplication } from './applicationProject';
import { Delivery } from './delivery';
import { activate as registerPages } from './extension';
import { startPage } from './start';
import { reportError } from './lowCodeDesignerPanel';
import { Studio } from './studio';

const viewType = 'wigglycode.lowcode.application';
let shutdown: (() => Promise<void>) | undefined;

/** Keep the return action next to the code editor while this design session is open. */
function attachDesignNavigation(panel: vscode.WebviewPanel): void {
	panel.title = vscode.l10n.t("应用设计");
	const back = vscode.window.createStatusBarItem('wigglycode.returnToDesign', vscode.StatusBarAlignment.Left, 100);
	back.name = vscode.l10n.t("WigglyCode 应用设计");
	back.command = 'wigglycode.lowcode.openApplication';
	back.text = vscode.l10n.t("$(circuit-board) 返回设计");
	const update = () => {
		if (panel.active) {
			back.hide();
		} else {
			back.show();
		}
	};
	const changes = panel.onDidChangeViewState(update);
	panel.onDidDispose(() => {
		changes.dispose();
		back.dispose();
	});
	update();
}

/** Only the desktop entry can spawn services. The browser extension still edits standalone pages. */
export function activate(context: vscode.ExtensionContext): void {
	const services = registerPages(context);
	const home = startPage(context);
	const output = vscode.window.createOutputChannel('WigglyCode');
	const runtime = new Delivery('node', message => output.appendLine(message));
	// The host disposes context subscriptions as soon as deactivate returns its promise.
	// Keep the output channel alive until the preview has written its final log entry.
	shutdown = async () => {
		try {
			await runtime.stop();
		} finally {
			output.dispose();
		}
	};
	context.subscriptions.push(
		vscode.commands.registerCommand('wigglycode.lowcode.showHome', home),
		vscode.commands.registerCommand('wigglycode.lowcode.openApplication', async () => {
			try {
				if (!vscode.workspace.workspaceFolders?.length) { home(); return; }
				if (!vscode.workspace.isTrusted) { throw new Error('请先信任当前工作区'); }
				const existing = applicationUri(services.projects);
				const uri = existsSync(existing.fsPath) ? existing : await initializeApplication(services.projects);
				await vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false });
			} catch (error) {
				reportError(error);
			}
		}),
		vscode.commands.registerCommand('wigglycode.lowcode.showCode', async () => {
			// Use the current group so the studio can keep its draft without splitting the canvas.
			const uri = applicationUri(services.projects);
			await vscode.commands.executeCommand('vscode.openWith', uri, 'default', { preview: false, viewColumn: vscode.ViewColumn.Active });
			await vscode.commands.executeCommand('revealInExplorer', uri);
			await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
		}),
		vscode.window.registerCustomEditorProvider(viewType, {
			resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
				if (applicationUri(services.projects).toString() !== document.uri.toString()) {
					throw new Error('请将应用所在的文件夹作为工作区的第一个目录打开');
				}
				attachDesignNavigation(panel);
				new Studio(context, services, runtime, output, document, panel);
			}
		}, { webviewOptions: { retainContextWhenHidden: true } })
	);

	// Restoring an existing design must never initialize an unrelated folder or start its services.
	if (vscode.env.appName.startsWith('Wiggly') && !vscode.workspace.workspaceFolders?.length
		&& !vscode.workspace.workspaceFile && !vscode.window.tabGroups.all.some(group => group.tabs.length)
		&& vscode.workspace.getConfiguration('wigglycode.lowcode').get<boolean>('openApplicationOnStartup')) {
		home();
	}
	if (vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.[0].uri.scheme === 'file'
		&& vscode.workspace.getConfiguration('wigglycode.lowcode').get<boolean>('openApplicationOnStartup')) {
		const uri = applicationUri(services.projects);
		if (existsSync(uri.fsPath)) {
			void vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false }).then(undefined, reportError);
		}
	}
}

export async function deactivate(): Promise<void> {
	await shutdown?.();
}
