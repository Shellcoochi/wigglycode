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
import { assertRelease, fileDigest, historyLimit, releaseHistory, type DeploymentStatus, type ExpectedRelease, type ReleaseChange } from './deploymentStatus';
import { buildEnvironment, businessFile, customFile, hash } from './generation';
import { identifier, parseValue } from './pageModel';

const execute = promisify(execFile);
const host = '127.0.0.1';
export const deploymentPort = z.number().int().min(1, '请输入 1 至 65535 之间的端口').max(65535, '请输入 1 至 65535 之间的端口');
const status = z.object({ url: z.string(), port: deploymentPort, version: z.string().min(1) });
const instance = status.extend({ pid: z.number().int().positive() });
const migration = z.object({ sql: z.array(z.string()), blocked: z.array(z.string()) });
const deployment = z.object({
	projectId: identifier, port: deploymentPort, active: z.string().uuid().optional(), previous: z.string().uuid().optional(),
	activeDigest: fileDigest.optional(), previousDigest: fileDigest.optional(), history: releaseHistory.optional()
}).strict();
const manifest = '.wiggly-deploy.json';
const control = '.wiggly-service.json';
const identityFiles = ['project-id.txt', 'version.txt'];
const customModules = [customFile, businessFile];
/** Local copies, SSH uploads and release comparisons must cover the same application files. */
export const deploymentFiles = [
	...identityFiles, 'application.json', 'server.mjs', 'database.mjs', 'access.mjs', 'publication.mjs', 'sync.mjs',
	...customModules, 'public/index.html', 'public/app.js', 'public/app.css', 'public/forms.json',
	'package.json', 'schema.sql', 'build.mjs', 'Dockerfile', 'compose.yaml'
];

export type Running = z.infer<typeof status> & { reused?: boolean };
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
async function checkPackage(source: string, required = deploymentFiles): Promise<string> {
	for (const dir of new Set(required.map(name => dirname(join(source, name))))) {
		if (!(await inspect(dir))?.isDirectory()) {
			throw new Error('缺少应用目录 · ' + dir);
		}
	}
	for (const name of required) {
		const file = await inspect(join(source, name));
		if (!file?.isFile() || file.nlink !== 1) {
			throw new Error('缺少应用文件 · ' + name);
		}
	}
	return parseValue(identifier, await readText(source, 'project-id.txt'));
}

/** Match remote.py's ordered file hashes. Exclude mutable logs and the SQLite database. */
async function fingerprint(directory: string, expected?: string) {
	const checksums: Record<string, string> = {};
	for (const name of deploymentFiles) {
		checksums[name] = hash(await readFile(join(directory, name)));
	}
	const digest = hash(JSON.stringify(Object.keys(checksums).sort().map(name => [name, checksums[name]])));
	if (expected && expected !== digest) { throw new Error('运行文件或手写模块已被修改，请核对发布副本 · ' + directory); }
	return { digest, modules: { validation: checksums[customFile], business: checksums[businessFile] } };
}

/** Snapshot an already validated package. Keep file integrity independent from database identity. */
async function releaseSnapshot(directory: string, id: string, expected?: string): Promise<ReleaseChange['to']> {
	const version = parseValue(status.shape.version, await readText(directory, 'version.txt'));
	return { id, version, ...await fingerprint(directory, expected) };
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
	if (running.url !== url) {
		throw new Error('运行地址与部署配置不符');
	}
	try {
		const response = await fetch(url + '/health', { redirect: 'error', signal: AbortSignal.timeout(2500) });
		const body = await response.json() as { ok: boolean; version: string };
		if (response.ok && body.ok === true && body.version === running.version) {
			return;
		}
	} catch {
		// A malformed response must not expose arbitrary service content to the deployment view.
	}
	throw new Error('健康检查失败 · ' + url);
}

async function readState(target: Target): Promise<State | undefined> {
	const { directory } = target;
	if (!isAbsolute(directory) || !deploymentPort.safeParse(target.port).success) {
		throw new Error('请指定本机部署目录的绝对路径和 1 至 65535 的服务端口');
	}
	if (!(await inspect(directory))) {
		return undefined;
	}
	const path = join(directory, manifest);
	const record = await inspect(path);
	if (!record) {
		const entries = await readdir(directory);
		if (entries.some(name => name !== '.wiggly-lock')) {
			throw new Error('首次发布请选择空目录，当前目录包含其它文件');
		}
		return undefined;
	}
	if (!record.isFile() || record.nlink !== 1) {
		throw new Error('无效的部署记录 · ' + path);
	}
	const state = parseValue(deployment, JSON.parse(await readFile(path, 'utf8')));
	if (state.previous && (!state.active || state.previous === state.active)) {
		throw new Error('部署记录中的当前版本与历史版本不匹配');
	}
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
async function withTarget<T>(target: Target, expected: ExpectedRelease | undefined, work: (state: State | undefined) => Promise<T>): Promise<T> {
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
		const state = await readState(target);
		assertRelease(state, expected);
		return await work(state);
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

/** Commit pointers, integrity stamps and the journal entry in one replacement of the manifest. */
async function recordSwitch(target: Target, state: State, change: Omit<ReleaseChange, 'id' | 'time'>): Promise<void> {
	const entry = { ...change, id: randomUUID(), time: new Date().toISOString() };
	const next = { ...state, history: [entry, ...(state.history ?? [])].slice(0, historyLimit) };
	if (change.result === 'success') {
		next.active = change.to.id;
		next.activeDigest = change.to.digest;
		next.previous = change.from?.id;
		next.previousDigest = change.from?.digest;
	}
	await saveState(target, next);
}

/** Stopping needs proof of ownership, even when deployment assets or the database are damaged. */
async function releasePath(target: Target, projectId: string, id: string, action: 'start' | 'stop' = 'start'): Promise<string> {
	const path = join(target.directory, 'releases', id);
	if (await checkPackage(path, action === 'stop' ? identityFiles : deploymentFiles) !== projectId) {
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
	const text = await readFile(file, 'utf8');
	let running: z.infer<typeof instance>;
	try {
		running = parseValue(instance, JSON.parse(text));
	} catch {
		throw new Error('无效的服务控制文件 · ' + file);
	}
	if (running.port !== listenPort || running.url !== `http://${host}:${listenPort}` || running.version !== await readText(directory, 'version.txt')) {
		throw new Error('运行实例与部署记录不符 · ' + file);
	}
	return running;
}

/** Reuse requires both the original process and a matching application response. Never expose its PID. */
async function healthyInstance(service: z.infer<typeof instance> | undefined): Promise<Running | undefined> {
	if (!service || !isAlive(service.pid)) { return undefined; }
	await checkHealth(service);
	return { url: service.url, version: service.version, port: service.port };
}

/** Read only the identity files first, allowing an owned but damaged release to remain stoppable. */
async function releaseInfo(target: Target, projectId: string, id: string) {
	const directory = await releasePath(target, projectId, id, 'stop');
	return {
		id, version: parseValue(status.shape.version, await readText(directory, 'version.txt')),
		data: join(directory, 'data', 'app.sqlite'), log: join(directory, 'server.log')
	};
}

/** Retain the manifest's ID for confirmation even when an older release is no longer readable. */
function missingRelease(target: Target, id: string) {
	const directory = join(target.directory, 'releases', id);
	return { id, version: '无法读取', data: join(directory, 'data', 'app.sqlite'), log: join(directory, 'server.log') };
}

/** Only a locked mutation may retire an exited process's file, after confirming the socket is free. */
async function archiveExitedControl(directory: string, listenPort: number): Promise<void> {
	await checkPort(listenPort);
	const file = join(directory, control);
	await rename(file, file + '.exited.' + randomUUID());
}

/** Stop through the private control file and wait for the server's SQLite close acknowledgment. */
async function stopRelease(directory: string, listenPort: number): Promise<boolean> {
	const running = await readInstance(directory, listenPort);
	if (!running) {
		return false;
	}
	if (!isAlive(running.pid)) {
		await archiveExitedControl(directory, listenPort);
		return false;
	}
	const file = join(directory, control);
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
	private previewSession?: { source: string; dataDir: string; running: Running };

	constructor(private readonly nodePath: string, private readonly log: (line: string) => void) { }

	private async command(source: string, dataDir: string, args: string[]): Promise<string> {
		const result = await execute(this.nodePath, args, {
			cwd: source, env: environment(dataDir), timeout: 30000, windowsHide: true
		});
		return result.stdout;
	}

	/** Read-only planning runs against the current database, before interrupting any requests. */
	async plan(source: string, dataDir: string): Promise<Plan> {
		await buildEnvironment(this.nodePath);
		await this.command(source, dataDir, ['build.mjs', '--check-modules']);
		const output = await this.command(source, dataDir, ['server.mjs', '--plan']);
		return parseValue(migration, JSON.parse(output));
	}

	/** Only the studio's fresh build has a trusted content version. Reuse its managed child after a live probe. */
	async run(source: string, dataDir: string, version?: string): Promise<Running> {
		const session = this.previewSession;
		if (session && this.preview && session.source === source && session.dataDir === dataDir && session.running.version === version) {
			await checkHealth(session.running);
			return { ...session.running, reused: true };
		}
		this.log('正在检查 Node.js 和开发数据库…');
		const changes = await this.plan(source, dataDir);
		if (changes.blocked.length) {
			throw new Error(changes.blocked.join('\n'));
		}
		await this.stop();
		this.log('正在启动开发服务…');
		const running = await this.start(source, dataDir, 0);
		this.previewSession = { source, dataDir, running };
		return running;
	}

	async stop(): Promise<void> {
		const child = this.preview;
		if (child && child.exitCode === null && child.signalCode === null) {
			await new Promise<void>(resolve => {
				child.once('close', () => resolve());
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
					this.previewSession = undefined;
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

	/** Read deployment metadata without reserving a port, creating files, or evaluating any application code. */
	async inspectDeployment(target: Target): Promise<DeploymentStatus> {
		const state = await readState(target);
		const history = state?.history ? { history: state.history } : {};
		if (!state?.active) { return { state: 'unpublished', ...history }; }
		const active = await releaseInfo(target, state.projectId, state.active);
		const result: DeploymentStatus = { state: 'stopped', active, ...history };
		const issues: string[] = [];
		if (state.previous) {
			try {
				result.previous = await releaseInfo(target, state.projectId, state.previous);
				const previous = await releasePath(target, state.projectId, state.previous);
				result.previous.modules = (await fingerprint(previous, state.previousDigest)).modules;
			} catch (error) {
				result.previous ??= missingRelease(target, state.previous);
				result.previous.unavailable = true;
				issues.push('历史版本不可恢复 · ' + error.message);
			}
		}
		try {
			const directory = await releasePath(target, state.projectId, state.active);
			result.active!.modules = (await fingerprint(directory, state.activeDigest)).modules;
			const service = await readInstance(directory, target.port);
			if (await healthyInstance(service)) {
				result.state = 'running';
			} else if (service) {
				issues.push('服务已退出，重新启动时将清理旧控制文件');
			}
		} catch (error) {
			result.state = 'unhealthy';
			issues.push(error.message);
		}
		if (issues.length) { result.issue = issues.join('\n'); }
		return result;
	}

	/** Restart the same code and database pair. A changed schema requires a separate release. */
	async resume(target: Target, expected?: ExpectedRelease): Promise<Running> {
		return await withTarget(target, expected, async state => {
			if (!state?.active) {
				throw new Error('目标尚无已发布版本');
			}
			const directory = await releasePath(target, state.projectId, state.active);
			await fingerprint(directory, state.activeDigest);
			const instance = await readInstance(directory, target.port);
			const running = await healthyInstance(instance);
			if (running) {
				this.log('当前部署已在运行 · ' + running.url);
				return { ...running, reused: true };
			}
			const data = join(directory, 'data');
			await access(data, constants.R_OK | constants.W_OK);
			const changes = await this.plan(directory, data);
			if (changes.blocked.length || changes.sql.length) {
				throw new Error('当前版本与其数据库结构不匹配，已取消启动');
			}
			if (instance) {
				await archiveExitedControl(directory, target.port);
			}
			this.log('正在启动已发布版本 · ' + directory);
			return await this.start(directory, data, target.port);
		});
	}

	/** Check target ownership, persistent data and port availability with the old release online. */
	private async prepare(source: string, target: Target, state: State | undefined) {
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
		const active = state?.active ? await releasePath(target, projectId, state.active) : undefined;
		const deployed = active && state ? await fingerprint(active, state.activeDigest) : undefined;
		const data = join(active ?? directory, 'data');
		if (active) {
			await access(data, constants.R_OK | constants.W_OK);
		}
		const running = active ? await healthyInstance(await readInstance(active, target.port)) : undefined;
		if (!running) {
			await checkPort(target.port);
		}
		this.log(`部署目标 · ${directory} · 端口 ${target.port}`);
		return { data, deployed, running };
	}

	async preflight(source: string, target: Target): Promise<Plan> {
		const { data } = await this.prepare(source, target, await readState(target));
		return await this.plan(source, data);
	}

	async deploy(source: string, target: Target, expected?: ExpectedRelease): Promise<Running> {
		return await withTarget(target, expected, async state => {
			const { data, deployed, running } = await this.prepare(source, target, state);
			const candidate = await fingerprint(source);
			if (running && candidate.digest === deployed?.digest) {
				this.log('部署文件未变化，沿用当前服务 · ' + running.url);
				return { ...running, reused: true };
			}
			const changes = await this.plan(source, data);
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
			for (const name of deploymentFiles) {
				await copyFile(join(source, name), join(directory, name), constants.COPYFILE_EXCL);
			}
			if (await checkPackage(directory) !== state.projectId) {
				throw new Error('发布期间工程标识发生变化');
			}
			this.log('正在构建发布版本 · ' + directory);
			await this.command(directory, join(directory, 'data'), ['build.mjs']);
			return await this.activate(target, state, id, false, candidate.digest);
		});
	}

	/** Keep the new release and its data available for a subsequent switch back. */
	async rollback(target: Target, expected?: ExpectedRelease): Promise<Running> {
		return await withTarget(target, expected, async state => {
			if (!state?.previous || !state.active) {
				throw new Error('尚无可恢复的历史版本');
			}
			const previous = await releasePath(target, state.projectId, state.previous);
			const snapshot = await fingerprint(previous, state.previousDigest);
			const changes = await this.plan(previous, join(previous, 'data'));
			if (changes.blocked.length || changes.sql.length) {
				throw new Error('历史版本与其数据库结构不匹配，已取消恢复');
			}
			return await this.activate(target, state, state.previous, true, snapshot.digest);
		});
	}

	/** Each release owns its database. The previous snapshot stays untouched on migration failure. */
	private async activate(target: Target, state: State, id: string, rollback: boolean, digest: string): Promise<Running> {
		const old = state.active ? await releasePath(target, state.projectId, state.active) : undefined;
		const next = join(target.directory, 'releases', id);
		const data = join(next, 'data');
		const from = old ? await releaseSnapshot(old, state.active!, state.activeDigest) : undefined;
		const to = await releaseSnapshot(next, id, digest);
		const action = rollback ? 'rollback' : 'deploy';
		let failure: ReleaseChange['failure'] = 'stop';
		let wasRunning = false;
		let started = false;
		try {
			if (old) { wasRunning = await stopRelease(old, target.port); }
			if (rollback) {
				this.log('正在恢复历史应用和对应数据库 · ' + next);
			} else {
				failure = 'migration';
				const args = old ? ['--upgrade-from', join(old, 'data', 'app.sqlite')] : ['--migrate'];
				this.log('正在迁移独立部署数据库 · ' + data);
				await this.command(next, data, ['server.mjs', ...args]);
			}
			failure = 'start';
			const running = await this.start(next, data, target.port);
			started = true;
			failure = 'commit';
			await recordSwitch(target, state, { from, to, action, result: 'success' });
			return running;
		} catch (error) {
			this.log('发布失败 · ' + error.message);
			let result: ReleaseChange['result'] = 'failed';
			let problem = error;
			try {
				if (started) {
					await stopRelease(next, target.port);
				}
				if (wasRunning && old) {
					await fingerprint(old, from!.digest);
					await this.start(old, join(old, 'data'), target.port);
					result = 'recovered';
					this.log('已恢复原应用和原数据库 · ' + old);
				}
			} catch (recovery) {
				result = 'recoveryFailed';
				problem = new Error(`${error.message}\n恢复失败 · ${recovery.message}`);
			}
			try {
				await recordSwitch(target, state, { from, to, action, result, failure });
			} catch (journal) {
				throw new Error(`${problem.message}\n恢复记录写入失败 · ${journal.message}`);
			}
			throw problem;
		}
	}

	async stopDeployment(target: Target, expected?: ExpectedRelease): Promise<void> {
		await withTarget(target, expected, async state => {
			if (!state?.active) {
				throw new Error('目标尚无已发布版本');
			}
			const directory = await releasePath(target, state.projectId, state.active, 'stop');
			await stopRelease(directory, target.port);
			this.log('部署服务已停止 · ' + directory);
		});
	}
}
