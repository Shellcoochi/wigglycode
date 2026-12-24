/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const staging = await mkdtemp(join(tmpdir(), 'wiggly-package-'));
const dir = join(staging, 'application');
const tools = join(staging, 'tools');

/**
 * Package a positive list of build outputs. No workspace, model settings, source checkout,
 * third-party build tools or developer data belong in the application bundle.
 */
try {
	await mkdir(dir);
	await mkdir(tools);
	const { name, version, main, productName, license } = manifest;
	await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version, main, productName, license }));
	await cp(join(root, 'runtime'), join(dir, 'runtime'), { recursive: true });
	// Native PTY bindings are resolved relative to the main bundle, outside the sandboxed renderer.
	const pty = join(root, 'node_modules/node-pty');
	const native = process.platform === 'linux' ? 'build/Release' : 'prebuilds/' + process.platform + '-' + process.arch;
	for (const file of ['lib', 'package.json', 'LICENSE', native]) {
		await cp(join(pty, file), join(dir, 'node_modules/node-pty', file), { recursive: true });
	}
	const renderer = ['studio.html', 'app.css', 'app.js', 'client-sources.json'];
	for (const file of ['dist/main.cjs', 'dist/preload.cjs', 'dist/notices.txt', ...renderer.map(name => 'webview-dist/' + name)]) {
		await mkdir(dirname(join(dir, file)), { recursive: true });
		await copyFile(join(root, file), join(dir, file));
	}

	// Finder launches the desktop without a shell's version manager. Use the build's official
	// Node distribution for checks, SQLite and release tooling, independent of the system PATH.
	const windows = process.platform === 'win32';
	const nodeLicense = process.env.NODE_LICENSE_FILE ?? resolve(dirname(process.execPath), windows ? '.' : '..', 'LICENSE');
	await copyFile(nodeLicense, join(tools, 'LICENSE-node.txt'));
	await copyFile(process.execPath, join(tools, windows ? 'node.exe' : 'node'));

	const [target] = await packager({
		dir, out: join(root, 'release'), overwrite: true, prune: false, asar: false,
		name: productName, appBundleId: 'com.wigglycode.studio', icon: join(root, 'assets', 'wiggly'),
		electronVersion: manifest.devDependencies.electron, electronZipDir: process.env.ELECTRON_ZIP_DIR,
		extraResource: [tools], osxSign: false
	});
	if (process.platform === 'darwin') {
		// Development builds are locally signed and are not notarized distribution packages.
		const bundle = join(target, productName + '.app');
		execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle]);
		execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
	}
	console.log(target);
} finally {
	await rm(staging, { recursive: true, force: true });
}
