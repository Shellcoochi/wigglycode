/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { emptyApp, type Application } from '../../../src/application';
import { exportDesign, materialize, parseDesignArchive } from '../../../src/forms';
import type { DeploymentView } from '../../../src/deploymentStatus';
import type { PageSchema } from '../../../src/pageModel';
import type { Status } from './controls';
import type { Layouts } from './PageWorkspace';
import type { Proposal } from './AI';

export interface DocumentState { app: Application; version: number }
export interface Draft { app: Application; base: Application }

type HostMessage = { command: 'layouts'; payload: Layouts }
	| { command: 'importPage'; payload: PageSchema }
	| { command: 'document'; payload: DocumentState & { accepted?: boolean; draft?: Draft; opened?: boolean } }
	| { command: 'status'; payload: Status }
	| { command: 'deployment'; payload: DeploymentView | null }
	| { command: 'proposal'; payload: Proposal };

type Receive = (data: HostMessage) => void;
interface Host {
	desktop: boolean;
	home: boolean;
	listen: (receive: Receive) => () => void;
	postMessage: (message: { command: string; payload?: Record<string, unknown> }) => void;
}

/** Only a desktop host can access workspace files, credentials or deployment commands. */
function desktopHost(): Host {
	const api = acquireVsCodeApi();
	return {
		desktop: true,
		home: document.documentElement.dataset.view === 'home',
		postMessage: message => api.postMessage(message),
		listen(receive) {
			const listener = (event: MessageEvent<HostMessage>) => receive(event.data);
			window.addEventListener('message', listener);
			return () => window.removeEventListener('message', listener);
		}
	};
}

/** A single local document, with explicit user-selected imports and portable file downloads. */
function fileHost(): Host {
	let receive: Receive;
	let version = 0;
	let archive = exportDesign(materialize(emptyApp()), []);
	let dirty = false;
	function announce(opened = false) {
		const { design } = parseDesignArchive(archive);
		version++;
		dirty = false;
		receive({ command: 'document', payload: { app: design.app, version, accepted: true, opened } });
		receive({ command: 'layouts', payload: { forms: design.forms, version } });
	}
	function status(kind: Status['kind'], message: string) {
		receive({ command: 'status', payload: { kind, message } });
	}
	function replaceDocument(next: typeof archive) {
		if (dirty && !window.confirm('当前修改还未导出。放弃修改并切换应用？')) { return; }
		archive = next;
		announce(true);
		status('ok', '已打开「' + archive.app.name + '」');
	}
	function importFile() {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.json';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) { return; }
			try {
				const { design, pages } = parseDesignArchive(JSON.parse(await file.text()));
				replaceDocument(exportDesign(design, pages));
			} catch (error) { status('error', '无法打开设计包 · ' + error.message); }
		};
		input.click();
	}
	function download(app: Application) {
		const { design, pages } = parseDesignArchive(archive);
		const next = exportDesign(materialize(app, design.forms, design.app), pages);
		const link = document.createElement('a');
		link.download = app.name + '.wiggly.json';
		link.href = URL.createObjectURL(new Blob([JSON.stringify(next, null, 2)], { type: 'application/json' }));
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
		archive = next;
		announce();
		status('ok', '已请求下载设计包，请在浏览器下载列表中确认。');
	}
	return {
		desktop: false,
		home: false,
		listen(listener) {
			receive = listener;
			const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); } };
			window.addEventListener('beforeunload', warn);
			return () => window.removeEventListener('beforeunload', warn);
		},
		postMessage({ command, payload }) {
			try {
				switch (command) {
					case 'ready': announce(); break;
					case 'draft': dirty = !!payload!.app; break;
					case 'new': replaceDocument(exportDesign(materialize(emptyApp()), [])); break;
					case 'importDesign': importFile(); break;
					case 'save': download(payload!.app as Application); break;
				}
			} catch (error) { status('error', error.message); }
		}
	};
}

export const host = typeof acquireVsCodeApi === 'function' ? desktopHost() : fileHost();
