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
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');

const srcDir = path.join(root, 'webview-ui', 'src');
const outDir = path.join(root, 'webview-dist');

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
				const relative = path.relative(root, path.resolve(file)).split(path.sep).join('/');
				if (relative.includes('node_modules/')) {
					const name = relative.split('node_modules/').pop()!;
					packages.add(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'));
					return;
				}
				if (sources.has(relative)) { return; }
				// Only the browser-safe policy module may cross the runtime source boundary.
				if (relative !== 'runtime/projection.mjs' && !/^(webview-ui\/)?src\//.test(relative)) { throw new Error('非前端源文件 · ' + relative); }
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


// Build the client and the designer independently from the sandboxed preload.
// Only app.tsx's dependency graph is part of an exported application.
const client = await build({
	absWorkingDir: root,
	entryPoints: [path.join(srcDir, 'studio.tsx'), path.join(srcDir, 'app.tsx')],
	outdir: outDir, bundle: true, minify: true, target: 'es2024', format: 'esm',
	jsx: 'automatic', alias: { '@': srcDir }, metafile: true,
	plugins: [clientSources, tailwindPlugin], loader: { '.svg': 'dataurl' }
});
const desktop = await build({
	absWorkingDir: root,
	entryPoints: { main: 'src/desktop.ts', preload: 'src/preload.ts' },
	outdir: 'dist', outExtension: { '.js': '.cjs' },
	bundle: true, metafile: true, external: ['electron', 'node-pty'], platform: 'node', target: 'node24'
});

// npm's Darwin prebuild ships spawn-helper without its executable bit.
if (process.platform === 'darwin') {
	await fs.chmod(path.join(root, 'node_modules/node-pty/prebuilds', 'darwin-' + process.arch, 'spawn-helper'), 0o755);
}

// Account for the actual package graph including SVG assets. An undeclared dependency
// resolved outside this package would make a checkout-only build impossible.
const libraries = new Set(['node_modules/node-pty']);
for (const input of [...Object.keys(client.metafile.inputs), ...Object.keys(desktop.metafile.inputs)]) {
	const relative = path.relative(root, path.resolve(root, input)).split(path.sep).join('/');
	if (relative.startsWith('../')) { throw new Error('构建引用了工程外的文件 · ' + relative); }
	const item = relative.match(/^(.+\/)?node_modules\/((?:@[^/]+\/)?[^/]+)/);
	if (item) { libraries.add(item[0]); }
}
const notices = [await fs.readFile(path.join(root, 'LICENSE.txt'), 'utf8')];
for (const folder of [...libraries].sort()) {
	const directory = path.join(root, folder);
	const pkg = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
	// The two React DnD helpers publish from the same repository without separate license files.
	if (pkg.name === '@react-dnd/invariant' || pkg.name === '@react-dnd/shallowequal') {
		notices.push(pkg.name + ' ' + pkg.version + ' · ' + pkg.license + ' · ' + pkg.author + ' · See react-dnd');
		continue;
	}
	if (pkg.name === 'react-remove-scroll-bar') {
		// Its npm tarball omits https://github.com/theKashey/react-remove-scroll-bar/blob/master/LICENSE
		const mit = notices[0].slice(notices[0].indexOf('Permission is hereby granted'));
		notices.push(pkg.name + ' ' + pkg.version + '\nMIT License\nCopyright (c) 2025 ' + pkg.author + '\n\n' + mit);
		continue;
	}
	const license = (await fs.readdir(directory)).find(file => /^licen[cs]e(\.(md|txt))?$/i.test(file));
	if (!license) { throw new Error('未找到依赖许可 · ' + folder); }
	notices.push(pkg.name + ' ' + pkg.version + '\n' + await fs.readFile(path.join(directory, license), 'utf8'));
}
await fs.writeFile(path.join(root, 'dist/notices.txt'), notices.join('\n\n'));
