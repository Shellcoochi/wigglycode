/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, open, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { identifier, parseValue } from './pageModel';

const execute = promisify(execFile);
const host = '127.0.0.1';
const port = z.number().int().min(1).max(65535);
const status = z.object({ url: z.string(), port, version: z.string().min(1) });
const instance = status.extend({ pid: z.number().int().positive() });
const migration = z.object({ sql: z.array(z.string()), blocked: z.array(z.string()) });
const deployment = z.object({
	projectId: identifier, port, active: z.string().uuid().optional(), previous: z.string().uuid().optional()
}).strict();
const manifest = '.wiggly-deploy.json';
const control = '.wiggly-service.json';
const identityFiles = ['project-id.txt', 'version.txt'];
const files = [
	...identityFiles, 'application.json', 'server.mjs', 'database.mjs',
	'custom/validate.mjs', 'public/index.html', 'public/app.js', 'public/app.css', 'public/forms.json',
	'package.json', 'schema.sql', 'build.mjs', 'Dockerfile', 'compose.yaml'
];

export type Running = z.infer<typeof status>;
export interface Target {
	directory: string;
	port: number;
	projectId?: string;
}
type Plan = z.infer<typeof migration>;
type State = z.infer<typeof deployment>;

/** Refuse links before reading code or writing control commands inside a release. */
async function inspect(path: string) {
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink()) {
			throw new Error('部署路径不允许使用符号链接 · ' + path);
		}
		return info;
	} catch (error) {
		if (error.code !== 'ENOENT') {
			throw error;
		}
		return undefined;
	}
}

async function readText(directory: string, name: string): Promise<string> {
	return (await readFile(join(directory, name), 'utf8')).trim();
}

/** Validate only known paths, never copying development databases, logs or .env files. */
async function checkPackage(source: string, required = files): Promise<string> {
	for (const dir of new Set(required.map(name => dirname(join(source, name))))) {
		if (!(await inspect(dir))?.isDirectory()) {
			throw new Error('缺少应用目录 · ' + dir);
		}
	}
	for (const name of required) {
		if (!(await inspect(join(source, name)))?.isFile()) {
			throw new Error('缺少应用文件 · ' + name);
		}
	}
	return parseValue(identifier, await readText(source, 'project-id.txt'));
}

/** Probe the socket only when no running release owns it. */
async function checkPort(value: number): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const probe = createServer();
		probe.on('error', error => reject(new Error(`本机端口 ${value} 不可用 · ${error.message}`)));
		probe.listen(value, host, () => probe.close(() => resolve()));
	});
}

/** Use only the requested loopback endpoint, even if a corrupt status file supplies another URL. */
async function checkHealth(running: Running): Promise<void> {
	const url = `http://${host}:${running.port}`;
	const response = await fetch(url + '/health', { redirect: 'error', signal: AbortSignal.timeout(2500) });
	const body = await response.json() as { ok: boolean; version: string };
	if (running.url !== url || !response.ok || body.ok !== true || body.version !== running.version) {
		throw new Error('健康检查失败 · ' + url);
	}
}

async function readState(target: Target): Promise<State | undefined> {
	const { directory } = target;
	if (!isAbsolute(directory) || !port.safeParse(target.port).success) {
		throw new Error('请指定本机部署目录的绝对路径和 1 至 65535 的服务端口');
	}
	if (!(await inspect(directory))) {
		return undefined;
	}
	const path = join(directory, manifest);
	if (!(await inspect(path))) {
		const entries = await readdir(directory);
		if (entries.some(name => name !== '.wiggly-lock')) {
			throw new Error('首次发布请选择空目录，当前目录包含其它文件');
		}
		return undefined;
	}
	const state = parseValue(deployment, JSON.parse(await readFile(path, 'utf8')));
	if (target.projectId !== undefined && target.projectId !== state.projectId) {
		throw new Error('此目标属于其他工程，请核对目标目录');
	}
	if (state.port !== target.port) {
		throw new Error(`此部署使用端口 ${state.port}，请核对目标配置`);
	}
	await inspect(join(directory, 'releases'));
	return state;
}

/** Serialize changes across editor windows. Hold the lock until health checks and recovery finish. */
async function withTarget<T>(target: Target, work: (state: State | undefined) => Promise<T>): Promise<T> {
	await readState(target);
	await mkdir(target.directory, { recursive: true, mode: 0o700 });
	const lock = join(target.directory, '.wiggly-lock');
	try {
		await mkdir(lock);
	} catch (error) {
		if (error.code === 'EEXIST') {
			throw new Error('部署目标已锁定，请等待当前操作完成 · ' + lock);
		}
		throw error;
	}
	try {
		return await work(await readState(target));
	} finally {
		await rmdir(lock);
	}
}

/** Change both the code and database pointer with a single atomic rename. */
async function saveState(target: Target, state: State): Promise<void> {
	const path = join(target.directory, manifest);
	const pending = path + '.' + randomUUID();
	await writeFile(pending, JSON.stringify(state, undefined, 2) + '\n', { flag: 'wx', mode: 0o600 });
	await rename(pending, path);
}

/** Stopping needs proof of ownership, even when deployment assets or the database are damaged. */
async function releasePath(target: Target, projectId: string, id: string, action: 'start' | 'stop' = 'start'): Promise<string> {
	const path = join(target.directory, 'releases', id);
	if (await checkPackage(path, action === 'stop' ? identityFiles : files) !== projectId) {
		throw new Error('部署版本的工程标识不匹配 · ' + path);
	}
	if (action === 'stop') {
		return path;
	}
	await inspect(join(path, 'data'));
	const db = await inspect(join(path, 'data', 'app.sqlite'));
	if (!db?.isFile() || db.nlink !== 1) {
		throw new Error('未找到部署数据库 · ' + path);
	}
	const log = await inspect(join(path, 'server.log'));
	if (log && (!log.isFile() || log.nlink !== 1)) {
		throw new Error('无效的服务日志文件 · ' + path);
	}
	return path;
}

/** Signal zero only tests existence. A reused PID is never sent a termination signal. */
function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if (error.code !== 'ESRCH') {
			throw error;
		}
		return false;
	}
}

/** A crash may leave the readiness file behind even though the port is free. */
async function readInstance(directory: string, listenPort: number) {
	const file = join(directory, control);
	const info = await inspect(file);
	if (!info) {
		return undefined;
	}
	if (!info.isFile() || info.nlink !== 1) {
		throw new Error('无效的服务控制文件 · ' + file);
	}
	const running = parseValue(instance, JSON.parse(await readFile(file, 'utf8')));
	if (running.port !== listenPort || running.version !== await readText(directory, 'version.txt')) {
		throw new Error('运行实例与部署记录不符 · ' + file);
	}
	return running;
}

/** Stop through the private control file and wait for the server's SQLite close acknowledgment. */
async function stopRelease(directory: string, listenPort: number): Promise<boolean> {
	const running = await readInstance(directory, listenPort);
	if (!running) {
		return false;
	}
	const file = join(directory, control);
	if (!isAlive(running.pid)) {
		await checkPort(listenPort);
		await rename(file, file + '.exited.' + randomUUID());
		return false;
	}
	const handle = await open(file, 'r+');
	try {
		await handle.truncate();
		await handle.writeFile('stop');
	} finally {
		await handle.close();
	}
	// The server unlinks the control file only after the last request and SQLite close.
	for (let i = 0; i < 100; i++) {
		if (!(await inspect(file))) {
			return true;
		}
		await delay(100);
	}
	throw new Error('服务未确认关闭，已中止变更 · ' + directory);
}

/** Child processes receive the runtime configuration only, never the editor's API keys. */
function environment(dataDir: string, listenPort = 0): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
		HOST: host, PORT: String(listenPort), DATA_DIR: resolve(dataDir)
	};
}

/** Local preview belongs to the editor. Deployed releases own their process, logs and data. */
export class Delivery {
	private preview?: ChildProcess;

	constructor(private readonly nodePath: string, private readonly log: (line: string) => void) { }

	private async checkNode(): Promise<void> {
		try {
			const { stdout } = await execute(this.nodePath, ['--version'], { env: environment('.'), timeout: 5000 });
			if (Number(stdout.trim().slice(1).split('.')[0]) >= 24) {
				return;
			}
		} catch (error) {
			throw new Error(`请安装 Node.js 24 并检查可执行文件路径 · ${error.message}`);
		}
		throw new Error('请使用 Node.js 24 或更高版本运行此应用');
	}

	private async command(source: string, dataDir: string, args: string[]): Promise<string> {
		const result = await execute(this.nodePath, args, {
			cwd: source, env: environment(dataDir), timeout: 30000, windowsHide: true
		});
		return result.stdout;
	}

	/** Read-only planning runs against the current database, before interrupting any requests. */
	async plan(source: string, dataDir: string): Promise<Plan> {
		await this.checkNode();
		await this.command(source, dataDir, ['--check', 'custom/validate.mjs']);
		const output = await this.command(source, dataDir, ['server.mjs', '--plan']);
		return parseValue(migration, JSON.parse(output));
	}

	async run(source: string, dataDir: string): Promise<Running> {
		this.log('正在检查 Node.js 和开发数据库…');
		const changes = await this.plan(source, dataDir);
		if (changes.blocked.length) {
			throw new Error(changes.blocked.join('\n'));
		}
		await this.stop();
		this.log('正在启动开发服务…');
		return await this.start(source, dataDir, 0);
	}

	async stop(): Promise<void> {
		const child = this.preview;
		if (child && child.exitCode === null && child.signalCode === null) {
			await new Promise<void>(resolve => {
				child.once('exit', () => resolve());
				child.kill();
			});
			this.log('开发服务已停止');
		}
	}

	/** Wait for the spawned service's own readiness file before probing its loopback port. */
	private async start(source: string, dataDir: string, listenPort: number): Promise<Running> {
		const detached = listenPort !== 0;
		await mkdir(dataDir, { recursive: true, mode: 0o700 });
		const signal = detached ? join(source, control) : join(dataDir, randomUUID() + '.json');
		if (await inspect(signal)) {
			throw new Error('服务控制文件已存在，请核对目标服务 · ' + signal);
		}
		const version = await readText(source, 'version.txt');
		const logPath = join(source, 'server.log');
		const output = detached ? await open(logPath, 'a', 0o600) : undefined;
		const child = spawn(this.nodePath, ['server.mjs'], {
			cwd: source, windowsHide: true, detached,
			env: { ...environment(dataDir, listenPort), WIGGLY_CONTROL_FILE: resolve(signal) },
			stdio: ['ignore', output?.fd ?? 'pipe', output?.fd ?? 'pipe']
		});
		let failure: Error | undefined;
		child.once('error', error => failure = error);
		if (output) {
			await output.close();
			this.log('服务日志 · ' + logPath);
		} else {
			this.preview = child;
			child.once('exit', () => {
				if (this.preview === child) {
					this.preview = undefined;
				}
			});
			child.stdout?.on('data', line => this.log(line.toString().trim()));
			child.stderr?.on('data', line => this.log(line.toString().trim()));
		}
		try {
			for (let i = 0; i < 200; i++) {
				if (failure) {
					throw failure;
				}
				if (child.exitCode !== null || child.signalCode !== null) {
					throw new Error('服务启动失败，请查看' + (detached ? logPath : '运行日志'));
				}
				if ((await inspect(signal))?.size) {
					const { pid, ...running } = parseValue(instance, JSON.parse(await readFile(signal, 'utf8')));
					if (pid !== child.pid || running.version !== version || detached && running.port !== listenPort) {
						throw new Error('服务版本或端口与发布配置不符');
					}
					await checkHealth(running);
					if (detached) {
						child.unref();
					}
					this.log(`服务已就绪 · ${running.url} · ${version}`);
					return running;
				}
				await delay(50);
			}
			throw new Error('等待服务启动超时');
		} catch (error) {
			if (child.pid && child.exitCode === null && child.signalCode === null) {
				await new Promise<void>(resolve => {
					child.once('exit', () => resolve());
					child.kill('SIGKILL');
				});
			}
			throw error;
		}
	}

	/** Check target ownership, persistent data, port and SQL changes with the old release online. */
	async preflight(source: string, target: Target): Promise<Plan> {
		const state = await readState(target);
		const projectId = await checkPackage(source);
		if (state && state.projectId !== projectId || target.projectId !== undefined && target.projectId !== projectId) {
			throw new Error('此目标属于其他工程，请选择独立部署目录');
		}
		const directory = resolve(target.directory);
		const root = resolve(source);
		if (root === directory || root.startsWith(directory + sep) || directory.startsWith(root + sep)) {
			throw new Error('源码与部署目录必须分开存放');
		}
		await mkdir(directory, { recursive: true, mode: 0o700 });
		await access(directory, constants.W_OK);
		const active = state?.active && await releasePath(target, projectId, state.active);
		const data = join(active || directory, 'data');
		if (active) {
			await access(data, constants.R_OK | constants.W_OK);
		}
		const service = active && await readInstance(active, target.port);
		if (service && isAlive(service.pid)) {
			await checkHealth(service);
		} else {
			await checkPort(target.port);
		}
		this.log(`部署目标 · ${directory} · 端口 ${target.port}`);
		return await this.plan(source, data);
	}

	async deploy(source: string, target: Target): Promise<Running> {
		return await withTarget(target, async state => {
			const changes = await this.preflight(source, target);
			if (changes.blocked.length) {
				throw new Error(changes.blocked.join('\n'));
			}
			if (!state) {
				state = { projectId: await checkPackage(source), port: target.port };
				await saveState(target, state);
			}
			const id = randomUUID();
			const directory = join(target.directory, 'releases', id);
			await mkdir(join(target.directory, 'releases'), { recursive: true });
			await mkdir(directory);
			for (const name of ['public', 'custom', 'data']) {
				await mkdir(join(directory, name));
			}
			for (const name of files) {
				await copyFile(join(source, name), join(directory, name), constants.COPYFILE_EXCL);
			}
			if (await checkPackage(directory) !== state.projectId) {
				throw new Error('发布期间工程标识发生变化');
			}
			this.log('正在构建发布版本 · ' + directory);
			await this.command(directory, join(directory, 'data'), ['build.mjs']);
			return await this.activate(target, state, id, false);
		});
	}

	/** Keep the new release and its data available for a subsequent switch back. */
	async rollback(target: Target): Promise<Running> {
		return await withTarget(target, async state => {
			if (!state?.previous || !state.active) {
				throw new Error('尚无可恢复的历史版本');
			}
			const previous = await releasePath(target, state.projectId, state.previous);
			const changes = await this.plan(previous, join(previous, 'data'));
			if (changes.blocked.length || changes.sql.length) {
				throw new Error('历史版本与其数据库结构不匹配，已取消恢复');
			}
			return await this.activate(target, state, state.previous, true);
		});
	}

	/** Each release owns its database. The previous snapshot stays untouched on migration failure. */
	private async activate(target: Target, state: State, id: string, rollback: boolean): Promise<Running> {
		const old = state.active && await releasePath(target, state.projectId, state.active);
		const next = join(target.directory, 'releases', id);
		const data = join(next, 'data');
		const wasRunning = old && await stopRelease(old, target.port);
		let started = false;
		try {
			if (rollback) {
				this.log('正在恢复历史应用和对应数据库 · ' + next);
			} else {
				if (old) {
					this.log('保留升级前数据库 · ' + join(old, 'data', 'app.sqlite'));
					await copyFile(join(old, 'data', 'app.sqlite'), join(data, 'app.sqlite'), constants.COPYFILE_EXCL);
				}
				this.log('正在迁移独立部署数据库 · ' + data);
				await this.command(next, data, ['server.mjs', '--migrate']);
			}
			const running = await this.start(next, data, target.port);
			started = true;
			await saveState(target, { ...state, previous: state.active, active: id });
			return running;
		} catch (error) {
			this.log('发布失败 · ' + error.message);
			try {
				if (started) {
					await stopRelease(next, target.port);
				}
				if (wasRunning && old) {
					await this.start(old, join(old, 'data'), target.port);
					this.log('已恢复原应用和原数据库 · ' + old);
				}
			} catch (recovery) {
				throw new Error(`${error.message}\n恢复失败 · ${recovery.message}`);
			}
			throw error;
		}
	}

	async stopDeployment(target: Target): Promise<void> {
		await withTarget(target, async state => {
			if (!state?.active) {
				throw new Error('目标尚无已发布版本');
			}
			const directory = await releasePath(target, state.projectId, state.active, 'stop');
			await stopRelease(directory, target.port);
			this.log('部署服务已停止 · ' + directory);
		});
	}
}
