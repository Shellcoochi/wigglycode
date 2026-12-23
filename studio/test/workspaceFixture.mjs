/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { materialize } from '../out/forms.js';
import { setupEditor } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
export const stylesheet = readFileSync(join(root, 'webview-dist/app.css'));
export const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act } from 'react';
			window.renderStudio = () => act(async () => { require('./webview-ui/src/studio.tsx'); });
			window.simulate = action => act(async () => action());
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

/** Open a real Studio document. Observe the saved draft instead of reading private component state. */
export async function workspace(t, app) {
	let receive;
	let draft;
	const editor = setupEditor(t, {
		listen(listener) { receive = listener; return () => {}; },
		postMessage(message) {
			if (message.command === 'ready') {
				receive({ command: 'document', payload: { app, version: 1 } });
				receive({ command: 'layouts', payload: { forms: materialize(app).forms, version: 1 } });
			}
			if (message.command === 'draft') { draft = message.payload.app; }
		}
	}, bundle, stylesheet);
	await editor.window.renderStudio();
	const canvas = () => editor.find('iframe').contentDocument;
	const hit = query => editor.window.simulate(() => canvas().querySelector(query).click());
	return { ...editor, canvas, hit, draft: () => draft };
}
