/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join } from 'node:path';
import { createPatch } from 'diff';
import { z } from 'zod';
import { businessFile, customFile, hash, projectModules } from './generation';
import { parseValue } from './pageModel';

const designFile = '.lowcode/application.json';
const generated = '.wiggly/generated/';
const sourceRequest = z.discriminatedUnion('action', [
	z.object({ action: z.literal('open'), file: z.enum(['design', 'validation', 'business', 'git']) }).strict(),
	z.object({ action: z.literal('generated'), path: z.string().optional() }).strict(),
	z.object({ action: z.literal('save'), file: z.enum(['validation', 'business']), revision: z.string().nullable(), text: z.string() }).strict()
]);

export type CodeCommand = z.infer<typeof sourceRequest>;
export type CodeResult = { path: string; text: string } & (
	| { file: 'design' | 'git' }
	| { file: keyof typeof projectModules; revision: string | null }
	| { file: 'generated'; files: string[] }
);

/** Callers supply only fixed project names or validated build entries. Reject links at every level. */
function read(root: string, name: string): string | undefined {
	let path = root;
	const parts = name.split('/');
	for (const [index, part] of parts.entries()) {
		path = join(path, part);
		const entry = lstatSync(path, { throwIfNoEntry: false });
		if (!entry) { return undefined; }
		if (index < parts.length - 1 ? !entry.isDirectory() : !entry.isFile() || entry.nlink !== 1) {
			throw new Error('工程文件不能经过链接或特殊文件 · ' + name);
		}
	}
	return readFileSync(path, 'utf8');
}

function revision(text: string | undefined) {
	return text === undefined ? null : hash(text);
}

/**
 * Read raw blobs from HEAD and the index. Avoid git status/diff on the worktree:
 * repositories can configure executable filters, text conversion and file monitors.
 * No user-controlled Git flags, external transports or lazy object fetching.
 */
async function gitObjects(root: string, files: string[]) {
	const objects = files.flatMap(name => ['HEAD:' + name, ':' + name]);
	const output = await new Promise<Buffer>((resolve, reject) => {
		const git = execFile('git', [
			'--no-pager', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks',
			'--git-dir=.git', '--work-tree=.', '-c', 'core.fsmonitor=false', 'cat-file', '--batch'
		], {
			cwd: root, encoding: 'buffer', timeout: 5000, maxBuffer: 16 * 1024 * 1024,
			env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: devNull,
				GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' }
		}, (error, bytes) => {
			if (error) { reject(new Error(error.code === 'ENOENT' ? '未找到本机 Git' : '读取 Git 版本失败 · ' + error.message)); }
			else { resolve(bytes); }
		});
		git.stdin!.on('error', reject);
		git.stdin!.end(objects.join('\n') + '\n');
	});

	// The length in a batch header counts bytes, not UTF-16 code units. Missing blobs have no body.
	let offset = 0;
	return objects.map(object => {
		const end = output.indexOf(10, offset);
		const header = output.toString('utf8', offset, end);
		offset = end + 1;
		if (header === object + ' missing') { return undefined; }
		const match = /^[a-f0-9]+ blob (\d+)$/.exec(header);
		if (!match) { throw new Error('Git 记录不是普通文件 · ' + object); }
		const next = offset + Number(match[1]);
		const content = output.toString('utf8', offset, next);
		offset = next + 1;
		return content;
	});
}

/** Show staged and local changes separately, including files not yet present in the index. */
async function changes(root: string) {
	if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()) {
		return '当前工程目录没有独立的 Git 仓库。可在终端中管理版本。';
	}
	const files = [designFile, customFile, businessFile];
	const versions = await gitObjects(root, files);
	const patches: string[] = [];
	function add(label: string, path: string, before?: string, after?: string) {
		if (before === after) { return; }
		const action = before === undefined ? '新增' : after === undefined ? '删除' : '修改';
		const patch = createPatch(path, before ?? '', after ?? '', undefined, undefined, { timeout: 250 });
		patches.push(label + ' · ' + action + ' · ' + path + '\n' + (patch ?? '差异过大，请在终端中查看。'));
	}
	files.forEach((path, index) => {
		const staged = versions[index * 2 + 1];
		add('已暂存', path, versions[index * 2], staged);
		add('工作区', path, staged, read(root, path));
	});
	return patches.join('\n') || '应用设计、校验模块和业务函数均无改动。';
}

/** Only named project modules are writable. Generated source is a read-only build snapshot. */
export class SourceEditor {
	constructor(private readonly root: string, private readonly assets: string) { }

	public async handle(command: CodeCommand): Promise<CodeResult> {
		const request = parseValue(sourceRequest, command);
		switch (request.action) {
			case 'save':
				return this.save(request.file, request.text, request.revision);
			case 'generated':
				return this.generatedFile(request.path);
			case 'open':
				if (request.file === 'git') {
					return { file: 'git', path: '应用设计、校验模块和业务函数 · 已保存的文件', text: await changes(this.root) };
				}
				if (request.file === 'design') {
					const text = read(this.root, designFile);
					if (text === undefined) { throw new Error('未找到应用设计文件'); }
					return { file: 'design', path: designFile, text };
				}
				const { path, template } = projectModules[request.file];
				const text = read(this.root, path);
				return { file: request.file, path, revision: revision(text),
					text: text ?? readFileSync(join(this.assets, template), 'utf8') };
		}
	}

	/** A manifest is untrusted input. Only source paths emitted by the build may be requested. */
	private generatedFile(selected?: string): CodeResult {
		const manifest = read(this.root, generated + '.wiggly-files.json');
		if (manifest === undefined) { throw new Error('请先在「发布」中选择「生成源码」'); }
		const entries = parseValue(z.record(z.string()), JSON.parse(manifest));
		const backend = ['server.mjs', 'database.mjs', 'access.mjs', 'publication.mjs', 'sync.mjs', 'schema.sql', 'openapi.json', 'build.mjs', customFile, businessFile];
		const frontend = /^frontend\/(?:webview-ui\/)?src\/(?:[\w-]+\/)*[\w.-]+\.(?:tsx?|css)$/;
		const files = [...backend.filter(name => Object.hasOwn(entries, name)), ...Object.keys(entries).filter(name => frontend.test(name)).sort()];
		const path = selected ?? files[0];
		if (!files.includes(path)) { throw new Error('请选择构建清单中的源码文件'); }
		const text = read(this.root, generated + path);
		if (text === undefined) { throw new Error('生成文件已移除，请重新生成 · ' + path); }
		return { file: 'generated', path, files, text };
	}

	/** Recheck the original revision at publication. An unsaved template never replaces a new local module. */
	private save(file: keyof typeof projectModules, text: string, expected: string | null): CodeResult {
		const module = projectModules[file];
		const path = join(this.root, module.path);
		const current = read(this.root, module.path);
		if (revision(current) !== expected) { throw new Error(module.title + '已在外部修改，请保留草稿并重新打开文件'); }
		mkdirSync(dirname(path), { recursive: true });
		const pending = path + '.' + randomUUID();
		writeFileSync(pending, text, { mode: 0o600, flag: 'wx' });
		try {
			if (current === undefined) { linkSync(pending, path); }
			else { renameSync(pending, path); }
		} finally {
			rmSync(pending, { force: true });
		}
		return { file, path: module.path, revision: revision(text), text };
	}
}
