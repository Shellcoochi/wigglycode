/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { findPackageJSON } from 'node:module';
import type { Plugin } from 'esbuild';
import path from 'path';
import fs from 'fs/promises';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { run } from '../esbuild-webview-common.mts';

const srcDir = path.join(import.meta.dirname, 'webview-ui', 'src');
const outDir = path.join(import.meta.dirname, 'webview-dist');

const tailwindPlugin: Plugin = {
	name: 'lowcode-tailwind',
	setup(build) {
		build.onLoad({ filter: /\.css$/ }, async args => {
			const source = await fs.readFile(args.path, 'utf8');
			const result = await postcss([tailwindcss()]).process(source, {
				from: args.path,
				to: path.join(outDir, path.basename(args.path))
			});

			return {
				contents: result.css,
				loader: 'css'
			};
		});
	}
};

/** Walk the application's actual import graph, excluding editor-only code and third-party sources. */
const clientSources: Plugin = {
	name: 'lowcode-client-sources',
	setup(build) {
		build.onEnd(async result => {
			if (!result.metafile || result.errors.length) { return; }
			const { inputs } = result.metafile;
			const packages = new Set(['esbuild', 'postcss', 'tailwindcss', '@tailwindcss/postcss']);
			const sources = new Map<string, string>();
			function include(file: string) {
				const relative = path.relative(import.meta.dirname, path.resolve(file)).split(path.sep).join('/');
				if (relative.includes('node_modules/')) {
					const name = relative.split('node_modules/').pop()!;
					packages.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
					return;
				}
				if (sources.has(relative)) { return; }
				if (!/^(webview-ui\/)?src\//.test(relative)) { throw new Error('非前端源文件 · ' + relative); }
				sources.set(relative, file);
				for (const dep of inputs[file].imports) {
					if (!dep.external) { include(dep.path); }
				}
			}
			include(Object.keys(inputs).find(file => path.resolve(file) === path.join(srcDir, 'app.tsx'))!);
			const files: Record<string, string> = {};
			for (const [name, file] of [...sources].sort()) { files[name] = await fs.readFile(file, 'utf8'); }
			const dependencies: Record<string, string> = {};
			for (const name of [...packages].sort()) {
				const file = findPackageJSON(name, import.meta.url)!;
				dependencies[name] = JSON.parse(await fs.readFile(file, 'utf8')).version;
			}
			files['package.json'] = JSON.stringify({ private: true, type: 'module', scripts: { build: 'node build.mjs' }, dependencies }, null, 2) + '\n';
			await fs.writeFile(path.join(build.initialOptions.outdir!, 'client-sources.json'), JSON.stringify(files));
		});
	}
};


run({
	entryPoints: [
		path.join(srcDir, 'index.tsx'),
		path.join(srcDir, 'components-view.tsx'),
		path.join(srcDir, 'studio.tsx'),
		path.join(srcDir, 'app.tsx')
	],
	srcDir,
	outdir: outDir,
	additionalOptions: {
		jsx: 'automatic',
		alias: {
			'@': srcDir
		},
		metafile: true,
		plugins: [
			clientSources,
			tailwindPlugin
		],
		loader: {
			'.tsx': 'tsx',
			'.ts': 'ts',
			'.css': 'css',
			'.svg': 'dataurl'
		}
	}
}, process.argv);
