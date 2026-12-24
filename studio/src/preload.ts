/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge, HostMessage, TerminalEvent } from './protocol';

/** Drop the native IPC event before invoking a renderer callback. The canvas has no bridge. */
const bridge: DesktopBridge = {
	postMessage: message => ipcRenderer.send('studio', message),
	listen(receive) {
		const listener = (_event: Electron.IpcRendererEvent, data: HostMessage) => receive(data);
		ipcRenderer.on('update', listener);
		return () => { ipcRenderer.removeListener('update', listener); };
	},
	configureModel: command => ipcRenderer.invoke('model', command),
	proposePage: (page, instruction) => ipcRenderer.invoke('pageProposal', page, instruction),
	cancelPageProposal: () => ipcRenderer.send('cancelPageProposal'),
	savePage: (page, version) => ipcRenderer.invoke('savePage', page, version),
	setEditorDirty: dirty => ipcRenderer.send('editorDirty', dirty),
	code: command => ipcRenderer.invoke('code', command),
	revealProject: () => ipcRenderer.invoke('revealProject'),
	terminal: command => ipcRenderer.invoke('terminal', command),
	onTerminal(receive) {
		const listener = (_event: Electron.IpcRendererEvent, data: TerminalEvent) => receive(data);
		ipcRenderer.on('terminalData', listener);
		return () => { ipcRenderer.removeListener('terminalData', listener); };
	},
	openTerminal: () => ipcRenderer.invoke('openTerminal'),
	selectDirectory: () => ipcRenderer.invoke('selectDirectory'),
	respondTarget: target => ipcRenderer.send('target', target)
};

if (process.isMainFrame) {
	contextBridge.exposeInMainWorld('wiggly', bridge);
}
