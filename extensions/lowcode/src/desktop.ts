/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { applicationUri, initializeApplication } from './applicationProject';
import { Delivery } from './delivery';
import { activate as registerPages } from './extension';
import { reportError } from './lowCodeDesignerPanel';
import { Studio } from './studio';

const viewType = 'wigglycode.lowcode.application';
let shutdown: (() => Promise<void>) | undefined;

/** Only the desktop entry can spawn services. The browser extension still edits standalone pages. */
export function activate(context: vscode.ExtensionContext): void {
	const services = registerPages(context);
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
		vscode.commands.registerCommand('wigglycode.lowcode.openApplication', async () => {
			try {
				if (!vscode.workspace.isTrusted) { throw new Error('请先信任当前工作区'); }
				const uri = await initializeApplication(services.projects);
				await vscode.commands.executeCommand('vscode.openWith', uri, viewType, { preview: false });
			} catch (error) {
				reportError(error);
			}
		}),
		vscode.window.registerCustomEditorProvider(viewType, {
			resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
				if (applicationUri(services.projects).toString() !== document.uri.toString()) {
					throw new Error('请将应用所在的文件夹作为工作区的第一个目录打开');
				}
				new Studio(context, services, runtime, output, document, panel);
			}
		}, { webviewOptions: { retainContextWhenHidden: true } })
	);

	// A fresh profile can resolve a command-line JSON file before custom editors are registered.
	// Dedicated design workspaces can opt into this explicit, read-only opening path.
	if (vscode.workspace.workspaceFolders?.[0].uri.scheme === 'file'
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
