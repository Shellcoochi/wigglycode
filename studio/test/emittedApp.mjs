/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

/** Use the emitted runtime with real requests routed in memory, including the login and logout flow. */
export function openApp(t, api) {
	const { window } = new JSDOM('<div id="root"></div>', { runScripts: 'outside-only', url: 'https://offline.invalid/' });
	t.after(() => window.close());
	window.scrollTo = () => {};
	window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	window.fetch = async (path, { method = 'GET', headers, body }) => {
		const token = headers.get('authorization')?.replace(/^Bearer /, '');
		const status = method === 'POST' && (/^\/api\/[^/]+$/.test(path) || path.endsWith('/orders')) ? 201 : 200;
		return Response.json(await api(path, status, token, method, body && JSON.parse(body)), { status });
	};
	window.eval(readFileSync(new URL('../webview-dist/app.js', import.meta.url), 'utf8'));
	return window.document;
}
