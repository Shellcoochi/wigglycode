/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/** Designer views use the same build output. Credentials and network requests stay in the extension host. */
export function loadWebview(webview: vscode.Webview, extension: vscode.Uri, view: 'studio' | 'home' | 'index' | 'components-view', applicationCss?: string): void {
	const entry = view === 'home' ? 'studio' : view;
	const media = vscode.Uri.joinPath(extension, 'webview-dist');
	webview.options = { enableScripts: true, localResourceRoots: [media] };
	const script = webview.asWebviewUri(vscode.Uri.joinPath(media, entry + '.js'));
	const style = webview.asWebviewUri(vscode.Uri.joinPath(media, entry + '.css'));
	const nonce = crypto.randomUUID();
	webview.html = `<!DOCTYPE html>
<html lang="zh-CN" data-view="${view}">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	${applicationCss ? `<meta name="application-stylesheet" content="data:text/css;base64,${applicationCss}">` : ''}
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<link href="${style}" rel="stylesheet">
	<title>WigglyCode</title>
</head>
<body>
	<div id="root"></div>
	<script nonce="${nonce}" type="module" src="${script}"></script>
</body>
</html>`;
}

/** The palette forwards template identifiers only. The active editor determines the insertion location. */
export class LowCodeComponentsViewProvider implements vscode.WebviewViewProvider {
	constructor(private readonly extension: vscode.Uri) { }

	resolveWebviewView(view: vscode.WebviewView): void {
		const listener = view.webview.onDidReceiveMessage(message => {
			if (message.command === 'insertComponent' && typeof message.snippetId === 'string') {
				void vscode.commands.executeCommand('wigglycode.lowcode.insertComponent', message.snippetId);
			}
		});
		view.onDidDispose(() => listener.dispose());
		loadWebview(view.webview, this.extension, 'components-view');
	}
}
