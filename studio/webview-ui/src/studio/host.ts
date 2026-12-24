/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { contentDigest } from '../../../src/contentDigest';
import { downloadJson } from '../download';
import { emptyApp, type Application } from '../../../src/application';
import { exportDesign, materialize, parseDesignArchive } from '../../../src/forms';
import type { DesktopBridge, HostMessage, Status, StudioMessage } from '../../../src/protocol';
export type { DocumentState, Draft } from '../../../src/protocol';

declare global {
	interface Window {
		readonly wiggly?: DesktopBridge;
	}
}

type Receive = (data: HostMessage) => void;
interface Host {
	desktop: boolean;
	home: boolean;
	listen: (receive: Receive) => () => void;
	postMessage: (message: StudioMessage) => void;
}

/** A packaged desktop window provides a narrow, isolated bridge. No Node API is exposed to the page. */
function desktopHost(api: DesktopBridge): Host {
	return {
		desktop: true,
		home: new URLSearchParams(location.search).get('view') === 'home',
		postMessage: api.postMessage,
		listen: api.listen
	};
}

/** A single local document, with explicit user-selected imports and portable file downloads. */
function fileHost(): Host {
	let receive: Receive;
	let version = 0;
	let archive = exportDesign(materialize(emptyApp()), []);
	let dirty = false;
	// Portable v2 packages have no project ID. Associate exported content with its workspace locally.
	let storageKey: string | undefined = 'web:' + location.pathname;
	function announce(opened = false) {
		const { design } = parseDesignArchive(archive);
		version++;
		dirty = false;
		receive({ command: 'document', payload: { app: design.app, version, storageKey, accepted: true, opened } });
		receive({ command: 'layouts', payload: { forms: design.forms, version } });
	}
	function status(kind: Status['kind'], message: string) {
		receive({ command: 'status', payload: { kind, message } });
	}
	function replaceDocument(next: typeof archive, key: string | undefined) {
		if (dirty && !window.confirm('当前修改还未导出。放弃修改并切换应用？')) { return; }
		archive = next;
		storageKey = key;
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
				const next = exportDesign(design, pages);
				// Non-secure HTTP contexts cannot identify a package. Keep import available without
				// attaching another project's preferences to an unidentifiable file.
				if (!crypto.subtle) {
					replaceDocument(next, undefined);
					status('error', '当前网址不支持识别设计包，工作区仅本次有效。请使用 HTTPS 或 localhost。');
					return;
				}
				const digest = await contentDigest(JSON.stringify(next));
				let key = 'import:' + digest;
				try { key = localStorage.getItem('wiggly:export:' + digest) ?? key; }
				catch { status('error', '本地工作区不可用，无法恢复该设计包的布局。'); }
				replaceDocument(next, key);
			} catch (error) { status('error', '无法打开设计包 · ' + error.message); }
		};
		input.click();
	}
	function download(app: Application) {
		const { design, pages } = parseDesignArchive(archive);
		const next = exportDesign(materialize(app, design.forms, design.app), pages);
		downloadJson(app.name + '.wiggly.json', next);
		// Capture the origin before another document can be opened. The archive itself stays portable.
		const origin = storageKey;
		if (origin && crypto.subtle) {
			contentDigest(JSON.stringify(next)).then(digest => {
				localStorage.setItem('wiggly:export:' + digest, origin);
			}).catch(() => status('error', '设计包已请求下载，未能关联本机工作区。'));
		}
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
					case 'ready': {
						const initial = document.querySelector<HTMLTemplateElement>('template#initial-design');
						if (initial) {
							const { design, pages } = parseDesignArchive(JSON.parse(initial.content.textContent!));
							archive = exportDesign(design, pages);
							storageKey = 'embedded:' + JSON.stringify([location.pathname, design.app.name]);
						}
						announce(!!initial);
						break;
					}
					case 'draft': dirty = !!payload!.app; break;
					case 'new': replaceDocument(exportDesign(materialize(emptyApp()), []), crypto.subtle ? 'draft:' + crypto.randomUUID() : undefined); break;
					case 'importDesign': importFile(); break;
					case 'save': download(payload!.app as Application); break;
				}
			} catch (error) { status('error', error.message); }
		}
	};
}

export const host = window.wiggly ? desktopHost(window.wiggly) : fileHost();
