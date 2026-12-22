/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { LowCodeComponentsViewProvider } from './lowCodeComponentsView';
import { LowCodeDesignerPanel, reportError } from './lowCodeDesignerPanel';
import { LowCodeProjectProvider, type PageItem } from './lowCodeProjectProvider';
import { LowCodeWorkbenchViewProvider } from './lowCodeWorkbenchViews';
import { PageAI } from './pageAI';

/** Bind commands to the active custom editor. Opening a page never replaces another page's session. */
export function activate(context: vscode.ExtensionContext) {
	const projects = new LowCodeProjectProvider();
	const editors = new LowCodeDesignerPanel(context.extensionUri);
	const ai = new PageAI(context);
	const webviewOptions = { retainContextWhenHidden: true };
	context.subscriptions.push(projects, editors,
		vscode.window.registerTreeDataProvider('wigglycode.project', projects),
		vscode.window.registerCustomEditorProvider(LowCodeDesignerPanel.viewType, editors, { webviewOptions }),
		vscode.window.registerWebviewViewProvider('wigglycode.components', new LowCodeComponentsViewProvider(context.extensionUri), { webviewOptions })
	);
	for (const kind of ['variables', 'datasources', 'outline'] as const) {
		context.subscriptions.push(vscode.window.registerTreeDataProvider('wigglycode.' + kind, new LowCodeWorkbenchViewProvider(kind, editors)));
	}

	function register<Args extends unknown[]>(name: string, action: (...args: Args) => void | Promise<void>): void {
		context.subscriptions.push(vscode.commands.registerCommand('wigglycode.lowcode.' + name, async (...args: Args) => {
			try {
				await action(...args);
			} catch (error) {
				reportError(error);
			}
		}));
	}

	const open = async (item?: PageItem) => {
		if (item) {
			await editors.open(item.uri);
		}
	};
	register('initializeProject', () => projects.initialize());
	register('newPage', async () => open(await projects.create()));
	register('renamePage', async (item?: PageItem) => {
		const target = item ?? await projects.choose();
		if (target) {
			await projects.rename(target);
		}
	});
	register('openDesigner', async (item?: PageItem) => open(item ?? await projects.choose()));
	register('openSource', async (item?: PageItem) => {
		const uri = item?.uri ?? editors.active?.document.uri ?? (await projects.choose())?.uri;
		if (uri) {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'default', vscode.ViewColumn.Beside);
		}
	});
	register('configureAI', () => ai.configure());
	register('editWithAI', () => editors.active?.propose(ai));
	register('insertComponent', async (snippetId: string) => {
		if (!editors.active) {
			await open(await projects.choose());
		}
		editors.active?.post('insertComponent', { snippetId });
	});
	for (const name of ['designMode', 'previewMode', 'codeMode', 'selectTool', 'panTool', 'zoomOut', 'zoomIn', 'resetViewport', 'undo', 'redo', 'save', 'share']) {
		register(name, () => editors.active?.post(name));
	}
	return { projects, editors, ai };
}
