/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { type LowCodeDesignerPanel } from './lowCodeDesignerPanel';
import { readPage } from './lowCodeProjectProvider';
import type { DesignerNode } from './pageModel';

/** Sidebars always read the active document, including unsaved canvas and text edits. */
export class LowCodeWorkbenchViewProvider implements vscode.TreeDataProvider<DesignerNode | vscode.TreeItem> {
	readonly onDidChangeTreeData: vscode.Event<void>;

	constructor(private readonly kind: 'variables' | 'datasources' | 'outline', private readonly editors: LowCodeDesignerPanel) {
		this.onDidChangeTreeData = editors.onDidChange;
	}

	getTreeItem(element: DesignerNode | vscode.TreeItem): vscode.TreeItem {
		if (element instanceof vscode.TreeItem) {
			return element;
		}
		const item = new vscode.TreeItem(element.title || element.componentName,
			element.children?.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
		item.description = element.componentName;
		item.id = element.id;
		return item;
	}

	getChildren(element?: DesignerNode | vscode.TreeItem): (DesignerNode | vscode.TreeItem)[] {
		if (element) {
			return element instanceof vscode.TreeItem ? [] : element.children ?? [];
		}
		const editor = this.editors.active;
		if (!editor) {
			return [];
		}
		try {
			const page = readPage(editor.document);
			if (this.kind === 'outline') {
				return page.components;
			}
			return page[this.kind === 'variables' ? 'variables' : 'dataSources'].map(entry => new vscode.TreeItem(`${entry.name} · ${entry.type}`));
		} catch (error) {
			return [new vscode.TreeItem(error.message)];
		}
	}
}
