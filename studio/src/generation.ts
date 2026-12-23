/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { ZipFile } from 'yazl';
import { pageCount } from './application';
import { portable, type Design } from './forms';
import { openApi } from './openApi';
import { identifier, parseValue } from './pageModel';

const execute = promisify(execFile);
const manifest = '.wiggly-files.json';
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

/** Hash bytes and generated UTF-8 text identically in build and deployment manifests. */
export const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

export const customFile = 'custom/validate.mjs';
export const businessFile = 'custom/business.mts';

/** Include the same runtime modules in generated sources, source browsing and deployed releases. */
export const runtimeModules = ['server.mjs', 'database.mjs', 'access.mjs', 'projection.mjs', 'publication.mjs', 'sync.mjs'] as const;

/** Shared allowlist for the source editor, build templates and deployment review. */
export const projectModules = {
	validation: { path: customFile, template: 'runtime/validate.mjs', title: '校验模块' },
	business: { path: businessFile, template: 'runtime/business.mts', title: '业务函数' }
} as const;

export interface Source {
	directory: string;
	version: string;
	files: Record<string, string>;
}

/**
 * Check the same executable and minimal environment before a paid request and before building.
 * The model can take minutes to respond, so the build must still verify the runtime it will use.
 */
export async function buildEnvironment(node: string) {
	const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
	try {
		const result = await execute(node, ['--version'], { env, timeout: 5000 });
		const major = Number(result.stdout.trim().slice(1).split('.')[0]);
		if (!Number.isInteger(major) || major < 24) { throw new Error(result.stdout.trim()); }
	} catch (error) {
		throw new Error('生成和运行需要 Node.js 24 或更高版本，请检查 PATH · ' + error.message);
	}
	return env;
}

/** Build only the application's bundled templates. Syntax checks never import user-written modules. */
export async function buildSource(assets: string, node: string, directory: string, projectId: string, design: Design,
	custom?: string, business?: string): Promise<Source> {
	const { app, forms } = portable(design);
	if (!pageCount(app)) { throw new Error('请先添加页面'); }
	const read = (file: string) => readFile(join(assets, file), 'utf8');
	const files: Record<string, string> = {
		'application.json': json(app),
		'openapi.json': json(openApi(app)),
		'project-id.txt': parseValue(identifier, projectId) + '\n',
		'public/forms.json': json(forms),
		'public/index.html': await read('runtime/index.html'),
		'public/app.js': await read('webview-dist/app.js'),
		'public/app.css': await read('webview-dist/app.css'),
		'frontend/build.mjs': await read('runtime/frontend.mjs'),
		[customFile]: custom ?? await read(projectModules.validation.template),
		[businessFile]: business ?? await read(projectModules.business.template),
		'.env.example': 'HOST=127.0.0.1\nPORT=3000\nDATA_DIR=./data\nWIGGLY_PAYMENT_TOKEN=\n',
		'.dockerignore': '.env\ndata/\n.git/\n*.log\nfrontend/\n',
		'package.json': json({
			name: 'wiggly-application', private: true, type: 'module', engines: { node: '>=24' },
			scripts: {
				build: 'node build.mjs',
				'check:validation': 'node check-validation.mjs',
				plan: 'node --env-file-if-exists=.env server.mjs --plan',
				start: 'node --env-file-if-exists=.env server.mjs'
			}
		})
	};
	for (const name of ['README.md', 'Dockerfile', 'compose.yaml', 'build.mjs', ...runtimeModules, 'check-validation.mjs']) {
		files[name] = await read('runtime/' + name);
	}
	const sources: Record<string, string> = JSON.parse(await read('webview-dist/client-sources.json'));
	for (const [name, text] of Object.entries(sources)) {
		if (name !== 'package.json' && name !== 'runtime/projection.mjs' && !/^(?:webview-ui\/)?src\/[\w./-]+$/.test(name) || name.includes('..')) {
			throw new Error('前端源码路径无效 · ' + name);
		}
		files['frontend/' + name] = text;
	}
	for (const [name, text] of Object.entries(files)) {
		const file = join(directory, name);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, text, { flag: 'wx' });
	}
	const env = await buildEnvironment(node);
	await execute(node, ['build.mjs'], { cwd: directory, env, timeout: 30000 });
	files['schema.sql'] = await readFile(join(directory, 'schema.sql'), 'utf8');
	const version = hash(json(files)).slice(0, 16);
	files['version.txt'] = version + '\n';
	await writeFile(join(directory, 'version.txt'), files['version.txt'], { flag: 'wx' });
	return { directory, version, files };
}

/** Zip exactly the files produced by the build, even when the output directory also holds local changes. */
export async function sourceArchive(source: Source): Promise<Buffer> {
	const archive = new ZipFile();
	const result = buffer(archive.outputStream);
	for (const name of Object.keys(source.files).sort()) {
		archive.addBuffer(Buffer.from(source.files[name]), name, { mtime: new Date(2000, 0, 1) });
	}
	archive.end();
	return result;
}

async function describe(path: string) {
	try {
		const entry = await lstat(path);
		if (entry.isSymbolicLink()) { throw new Error('不能生成到链接目录 · ' + path); }
		return entry;
	} catch (error) {
		if (error.code !== 'ENOENT') { throw error; }
		return undefined;
	}
}

/** Only these project modules may enter a release or a sample run. Never follow links into unrelated files. */
export async function modulePaths(root: string) {
	const directory = join(root, 'custom');
	const parent = await describe(directory);
	if (parent && !parent.isDirectory()) { throw new Error('custom 必须是工程目录'); }
	async function pathFor(name: typeof customFile | typeof businessFile) {
		const path = join(root, name);
		const info = await describe(path);
		if (!info) { return undefined; }
		if (!info.isFile() || info.nlink !== 1) { throw new Error('代码模块必须是普通文件且不能使用链接 · ' + name); }
		return path;
	}
	return { validation: await pathFor(customFile), business: await pathFor(businessFile) };
}

/** Keep missing files distinct from saved templates. Creating either during confirmation invalidates the build. */
async function readModules(root: string) {
	const paths = await modulePaths(root);
	return {
		validation: paths.validation && await readFile(paths.validation, 'utf8'),
		business: paths.business && await readFile(paths.business, 'utf8')
	};
}

/** A proposal and its confirmation must refer to exactly the same user code. */
async function checkModules(root: string, expected: Awaited<ReturnType<typeof readModules>>) {
	const current = await readModules(root);
	if (current.validation !== expected.validation) { throw new Error('校验模块已更改，请重新构建'); }
	if (current.business !== expected.business) { throw new Error('业务函数已更改，请重新构建'); }
}

/** Export, preflight and deployment consume the same immutable build, separate from the user's editable tree. */
export async function withBuiltSource<T>(assets: string, node: string, root: string, projectId: string, design: Design,
	use: (source: Source, checkHook: () => Promise<void>) => Promise<T>): Promise<T> {
	const modules = await readModules(root);
	const stage = await mkdtemp(join(tmpdir(), 'wiggly-build-'));
	try {
		const source = await buildSource(assets, node, stage, projectId, design, modules.validation, modules.business);
		return await use(source, () => checkModules(root, modules));
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

export async function exportSource(assets: string, node: string, root: string, projectId: string, design: Design) {
	return withBuiltSource(assets, node, root, projectId, design, async (source, checkHook) => {
		const archive = await sourceArchive(source);
		await checkHook();
		return { version: source.version, archive };
	});
}

/** Do not remove untracked files such as local databases, .env or newly created source files. */
async function inspect(directory: string) {
	const metadata = join(directory, manifest);
	if (!await describe(metadata)) { throw new Error('生成目录没有构建清单，请先移走原目录 · ' + directory); }
	const expected: Record<string, string> = JSON.parse(await readFile(metadata, 'utf8'));
	const actual: Record<string, string> = {};
	for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
		const file = join(entry.parentPath, entry.name);
		const name = relative(directory, file).split(sep).join('/');
		if (entry.isDirectory() || name === manifest) { continue; }
		if (!entry.isFile() || !Object.hasOwn(expected, name)) {
			throw new Error('请先移走生成目录中的自建文件 · ' + name);
		}
		actual[name] = hash(await readFile(file, 'utf8'));
	}
	const changed = Object.keys(expected).filter(name => expected[name] !== actual[name]);
	return { changed, fingerprint: hash(json(Object.entries(actual).sort())) };
}

export interface Difference {
	current: string;
	next: string;
	files: string[];
}

/** Stage in a sibling directory so failed builds and declined overwrites keep the last good output. */
export async function generate(assets: string, node: string, root: string, projectId: string, design: Design,
	confirm: (diff: Difference) => Promise<boolean>, check?: () => void): Promise<Source> {
	const base = join(root, '.wiggly');
	const directory = join(base, 'generated');
	await describe(base);
	await mkdir(base, { recursive: true });
	const stage = await mkdtemp(join(base, 'build-'));
	try {
		const modules = await readModules(root);
		const source = await buildSource(assets, node, stage, projectId, design, modules.validation, modules.business);
		const hashes = Object.fromEntries(Object.entries(source.files).map(([name, text]) => [name, hash(text)]));
		await writeFile(join(stage, manifest), json(hashes));
		const exists = await describe(directory);
		if (exists) {
			const { changed, fingerprint } = await inspect(directory);
			if (changed.length) {
				if (!await confirm({ current: directory, next: stage, files: changed })) {
					throw new Error('已保留原生成文件');
				}
				if (fingerprint !== (await inspect(directory)).fingerprint) { throw new Error('确认期间文件已变更，请重新生成'); }
			}
		}
		// A native confirmation dialog may stay open while another editor modifies the project.
		await checkModules(root, modules);
		check?.();
		const previous = join(base, 'previous-' + randomUUID());
		if (exists) { await rename(directory, previous); }
		try {
			await rename(stage, directory);
		} catch (error) {
			if (exists) { await rename(previous, directory); }
			throw error;
		}
		if (exists) { await rm(previous, { recursive: true }); }
		return { ...source, directory };
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}
