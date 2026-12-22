/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { loadWebview } from './lowCodeComponentsView';
import { readPage, replaceDocument, serialize } from './lowCodeProjectProvider';
import { type PageSchema, validatePage } from './pageModel';

interface PendingPage {
	version: number;
	page: PageSchema;
}

/** One session per text document. */
class PageSession {
	private pendingWrite?: string;
	private loaded = false;
	private panActive = false;
	private readonly listeners: vscode.Disposable[] = [];
	private readonly queued: { command: string; payload?: object }[] = [];

	constructor(
		readonly document: vscode.TextDocument,
		readonly panel: vscode.WebviewPanel,
		private readonly changed: () => void,
	) {
		this.listeners.push(
			panel.webview.onDidReceiveMessage(message => this.receive(message).catch(error => {
				this.sync();
				reportError(error);
			})),
			vscode.workspace.onDidChangeTextDocument(event => {
				if (event.document !== document || !event.contentChanges.length) {
					return;
				}
				if (this.pendingWrite !== undefined && this.pendingWrite === document.getText()) {
					void panel.webview.postMessage({ command: 'accepted', payload: { version: document.version } });
				} else {
					this.sync();
				}
				this.changed();
			}),
			panel.onDidChangeViewState(() => {
				this.changed();
			})
		);
	}

	dispose(): void {
		this.listeners.forEach(listener => listener.dispose());
	}

	get pan(): boolean {
		return this.panActive;
	}

	/** Commands are queued for this panel only. A late Webview must never inherit another page's inserts. */
	post(command: string, payload?: object): void {
		if (!this.loaded) {
			this.queued.push({ command, payload });
			return;
		}
		void this.panel.webview.postMessage({ command, payload });
	}

	private sync(): void {
		try {
			this.post('document', { page: readPage(this.document), version: this.document.version });
		} catch (error) {
			this.post('invalid', { message: error.message });
		}
	}

	private async receive(message: { command: string; payload: PendingPage & { panActive: boolean } }): Promise<void> {
		switch (message.command) {
			case 'ready':
				this.loaded = true;
				this.sync();
				for (const queued of this.queued.splice(0)) {
					this.post(queued.command, queued.payload);
				}
				break;
			case 'viewportState':
				this.panActive = message.payload.panActive;
				this.changed();
				break;
			case 'edit': {
				const { page, version } = message.payload;
				const current = readPage(this.document);
				// The canvas can only edit its component tree, never project metadata or credentials.
				const next = validatePage({ ...current, components: page.components, meta: { ...current.meta, updatedAt: page.meta.updatedAt } });
				const content = this.pendingWrite = serialize(next, this.document.eol);
				try {
					await replaceDocument(this.document, version, content);
				} finally {
					if (this.pendingWrite === content) {
						this.pendingWrite = undefined;
					}
				}
				break;
			}
			case 'undo':
			case 'redo':
				if (this.panel.active) {
					await vscode.commands.executeCommand(message.command);
				}
				break;
			case 'save':
				if (!await this.document.save()) {
					throw new Error(vscode.l10n.t("页面保存失败。"));
				}
				break;
		}
	}

}

export function reportError(error: Error): void {
	if (!(error instanceof vscode.CancellationError)) {
		void vscode.window.showErrorMessage(error.message);
	}
}

/** Let the workbench own save, dirty state, undo, redo and reopening of each .page.json resource. */
export class LowCodeDesignerPanel implements vscode.CustomTextEditorProvider, vscode.Disposable {
	static readonly viewType = 'wigglycode.lowcode.designer';
	private readonly sessions = new Set<PageSession>();
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;

	constructor(private readonly extension: vscode.Uri) { }

	get active(): PageSession | undefined {
		return [...this.sessions].find(session => session.panel.active);
	}

	private refresh(): void {
		this.changed.fire();
		void vscode.commands.executeCommand('setContext', 'wigglycode.lowcode.panToolActive', this.active?.pan ?? false);
	}

	resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
		const session = new PageSession(document, panel, () => this.refresh());
		this.sessions.add(session);
		panel.onDidDispose(() => {
			session.dispose();
			this.sessions.delete(session);
			this.refresh();
		});
		loadWebview(panel.webview, this.extension, 'index');
		this.refresh();
	}

	async open(uri: vscode.Uri): Promise<void> {
		await vscode.commands.executeCommand('vscode.openWith', uri, LowCodeDesignerPanel.viewType, { preview: false });
	}

	dispose(): void {
		this.changed.dispose();
		this.sessions.forEach(session => session.dispose());
		this.sessions.clear();
	}
}
