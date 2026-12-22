/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

/** Rebuild the editable React client into the same public assets used by the server. */
const src = path.join(import.meta.dirname, 'webview-ui/src');
await build({
	entryPoints: [path.join(src, 'app.tsx')],
	alias: { '@': src },
	outdir: path.join(import.meta.dirname, '../public'),
	bundle: true, minify: true, format: 'esm', target: 'es2024', jsx: 'automatic', loader: { '.svg': 'dataurl' },
	plugins: [{
		name: 'tailwind',
		setup(build) {
			build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
				const css = await postcss([tailwindcss()]).process(await readFile(path, 'utf8'), { from: path });
				return { contents: css.css, loader: 'css' };
			});
		}
	}]
});
