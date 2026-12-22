/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { Running } from './delivery';
import { identifier, parseValue } from './pageModel';

export interface RemoteTarget {
	alias: string;
	port: number;
	projectId: string;
}

type Action = 'preflight' | 'deploy' | 'rollback' | 'stop';
const plan = z.object({ sql: z.array(z.string()), blocked: z.array(z.string()) });
const version = z.string().regex(/^[0-9a-f]{16}$/);
const files = [
	'project-id.txt', 'version.txt', 'application.json', 'server.mjs', 'database.mjs', 'build.mjs',
	'custom/validate.mjs', 'public/index.html', 'public/app.js', 'public/app.css', 'public/forms.json',
	'package.json', 'schema.sql', 'Dockerfile', 'compose.yaml'
];

/** Require an explicit host alias. Do not accept a free-form destination, SSH options or a password. */
async function checkTarget(target: RemoteTarget): Promise<void> {
	parseValue(identifier, target.projectId);
	if (!Number.isInteger(target.port) || target.port < 1 || target.port > 65535) {
		throw new Error('请输入 1 至 65535 之间的端口');
	}
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(target.alias)) {
		throw new Error('请输入 SSH 配置中的主机别名');
	}
	const config = await readFile(join(homedir(), '.ssh', 'config'), 'utf8');
	const declared = config.split(/\r?\n/).some(line => {
		const names = /^\s*Host(?:\s+|\s*=\s*)([^#]+)/i.exec(line)?.[1];
		return names?.trim().split(/\s+/).includes(target.alias);
	});
	if (!declared) {
		throw new Error('请在 ~/.ssh/config 中显式声明 Host ' + target.alias);
	}
}

/** Send generated files only. A workspace cannot replace the remote Compose or build instructions. */
async function bundle(source: string, runtime: string, projectId: string): Promise<Record<string, string>> {
	const contents: Record<string, string> = {};
	for (const directory of new Set(files.map(file => dirname(join(source, file))))) {
		if (!(await lstat(directory)).isDirectory()) {
			throw new Error('不能从链接目录发布 · ' + directory);
		}
	}
	for (const name of files) {
		const path = join(source, name);
		const info = await lstat(path);
		if (!info.isFile() || info.nlink !== 1) {
			throw new Error('不能发布链接文件 · ' + name);
		}
		contents[name] = await readFile(path, 'utf8');
	}
	if (contents['project-id.txt'].trim() !== projectId) {
		throw new Error('生成目录与当前工程标识不匹配');
	}
	parseValue(version, contents['version.txt'].trim());
	for (const name of ['compose.yaml', 'Dockerfile', 'build.mjs']) {
		if (contents[name] !== await readFile(join(runtime, name), 'utf8')) {
			throw new Error('部署脚本已更改，请重新生成 · ' + name);
		}
	}
	return contents;
}

/** User values travel as JSON over stdin. The SSH command itself is constant. */
async function transmit(alias: string, input: string, log: (line: string) => void): Promise<unknown> {
	const child = spawn('ssh', [
		'-T', '-S', 'none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
		'-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
		'-o', 'PermitLocalCommand=no', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '--', alias, 'python3 -'
	], {
		windowsHide: true,
		env: {
			PATH: process.env.PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
			SystemRoot: process.env.SystemRoot, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK
		}
	});
	let output = '';
	let lastError = '';
	child.stdout.setEncoding('utf8').on('data', chunk => output += chunk);
	createInterface({ input: child.stderr }).on('line', line => {
		lastError = line;
		log(line);
	});
	const closed = new Promise<number | null>((resolve, reject) => {
		child.once('error', reject);
		child.once('close', resolve);
		child.stdin.once('error', (error: NodeJS.ErrnoException) => {
			// When SSH rejects a connection it may close stdin before writing its diagnostic.
			if (error.code !== 'EPIPE') { reject(error); }
		});
	});
	child.stdin.end(input);
	const code = await closed;
	if (code !== 0) {
		throw new Error(`远程发布命令失败 · ${lastError || code}`);
	}
	return JSON.parse(output);
}

/** Release and restore an application on a preconfigured single-host Docker Compose installation. */
export class RemoteDelivery {
	constructor(private readonly extensionPath: string, private readonly log: (line: string) => void) { }

	private async invoke(action: Action, target: RemoteTarget, source?: string): Promise<unknown> {
		await checkTarget(target);
		const runtime = join(this.extensionPath, 'runtime');
		const { alias, projectId, port } = target;
		const files = source === undefined ? undefined : await bundle(source, runtime, projectId);
		const data = Buffer.from(JSON.stringify({ action, projectId, port, files })).toString('base64');
		const script = await readFile(join(runtime, 'remote.py'), 'utf8');
		this.log(`SSH · ${alias} · ~/.wiggly/${projectId} · ${port}`);
		return await transmit(alias, script + `\nmain(json.loads(base64.b64decode('${data}')))\n`, this.log);
	}

	async preflight(source: string, target: RemoteTarget): Promise<z.infer<typeof plan>> {
		return parseValue(plan, await this.invoke('preflight', target, source));
	}

	async deploy(source: string, target: RemoteTarget): Promise<Running> {
		return this.validate(await this.invoke('deploy', target, source), target);
	}

	async rollback(target: RemoteTarget): Promise<Running> {
		return this.validate(await this.invoke('rollback', target), target);
	}

	async stopDeployment(target: RemoteTarget): Promise<void> {
		parseValue(z.object({ stopped: z.literal(true) }), await this.invoke('stop', target));
	}

	/** The published socket is loopback on the remote host, never on the editor's computer. */
	private validate(result: unknown, target: RemoteTarget): Running {
		const port = target.port;
		const url = `http://127.0.0.1:${port}`;
		const running = parseValue(z.object({ url: z.literal(url), port: z.literal(port), version }), result);
		this.log(`远端已就绪 · ${url} · ${running.version}`);
		this.log(`本地访问可使用 ssh -N -L 127.0.0.1:${port}:127.0.0.1:${port} ${target.alias}`);
		return running;
	}
}
