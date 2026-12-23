/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { deploymentPort, type Delivery, type Running } from './delivery';
import { expectedRelease, moduleChanges, type DeploymentStatus, type DeploymentView } from './deploymentStatus';
import type { Design } from './forms';
import { exportSource, generate, hash, projectModules, withBuiltSource, type Source } from './generation';
import { identifier, parseValue } from './pageModel';
import { RemoteDelivery, sshAlias } from './remoteDelivery';

const targetSchema = z.union([
	z.object({ directory: z.string(), port: deploymentPort }).strict(),
	z.object({ alias: sshAlias, port: deploymentPort }).strict()
]);

/** Only the host can attach a project identity or decide where to store a destination. */
export type TargetInput = z.infer<typeof targetSchema>;
type Destination = TargetInput & { projectId: string };
type ManageCommand = 'configureTarget' | 'inspectDeployment' | 'resumeDeployment' | 'stopDeployment' | 'rollback' | 'stop';
type BuildCommand = 'generate' | 'run' | 'plan' | 'preflight' | 'deploy' | 'exportSource';

/** Native dialogs reject cancellation. A fulfilled confirmation authorizes only the operation described. */
export interface PublishOptions {
	runtime: Delivery;
	root: string;
	projectId: string;
	assets: string;
	userData: string;
	log(line: string): void;
	status(kind: 'ok' | 'busy' | 'error', message: string, extra?: { details?: string; url?: string; version?: string; operation?: 'preflight' }): void;
	deployment(view: DeploymentView | null): void;
	confirm(message: string, button: string, detail: string): Promise<void>;
	configureTarget(current: TargetInput): Promise<TargetInput>;
	exportFile(extension: 'zip', content: Uint8Array, check: () => void): Promise<string>;
}

function destinationName(target: Destination): string {
	return 'alias' in target ? target.alias + ' · ~/.wiggly/' + target.projectId : target.directory;
}

function location(target: Destination): string {
	return destinationName(target) + ' · 端口 ' + target.port;
}

/** Warn explicitly if a missing project hook would replace deployed logic with the bundled default. */
async function reviewModules(assets: string, source: Source, { active }: DeploymentStatus): Promise<string> {
	if (!active?.modules) { return ''; }
	const changes: string[] = [];
	const reset: string[] = [];
	for (const key of Object.keys(projectModules) as (keyof typeof projectModules)[]) {
		const { path, title, template } = projectModules[key];
		if (active.modules[key] === hash(source.files[path])) { continue; }
		changes.push(title);
		if (source.files[path] === await readFile(join(assets, template), 'utf8')) { reset.push(title); }
	}
	return [
		changes.length ? '手写代码有更改 · ' + changes.join('、') : '手写代码与当前版本一致',
		reset.length && '注意，' + reset.join('、') + '将恢复为内置模板，原有逻辑将不再生效。'
	].filter(Boolean).join('\n');
}

/** First releases may use a directory that does not yet exist. Resolve any enclosing links before creating it. */
async function releaseDirectory(path: string): Promise<string> {
	let parent = path;
	for (;;) {
		try {
			return join(await realpath(parent), relative(parent, path));
		} catch (error) {
			if (error.code !== 'ENOENT' || dirname(parent) === parent) { throw error; }
			parent = dirname(parent);
		}
	}
}

/**
 * One project per instance. The host owns the shared preview process and the user data directory.
 * Opening a project can restore its settings, but only an explicit command may contact the target.
 */
export class Publish {
	private readonly remote: RemoteDelivery;
	private readonly targetFile: string;
	private target?: Destination;

	constructor(private readonly options: PublishOptions) {
		const { root, projectId, assets, userData, log } = options;
		parseValue(identifier, projectId);
		this.remote = new RemoteDelivery(assets, log);
		// A project copy can share an ID with the original. Never inherit its production destination.
		const key = createHash('sha256').update(JSON.stringify([resolve(root), projectId])).digest('hex');
		this.targetFile = join(userData, 'targets', key + '.json');
	}

	/** Revalidate persisted settings just like a dialog response. Exclude the working tree from local releases. */
	private async validate(input: unknown): Promise<TargetInput> {
		const target = parseValue(targetSchema, input);
		if ('directory' in target) {
			const path = target.directory;
			if (!isAbsolute(path) || path !== resolve(path)) { throw new Error('请输入独立部署目录的绝对路径'); }
			for (const child of [relative(this.options.root, path), relative(await realpath(this.options.root), await releaseDirectory(path))]) {
				if (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)) {
					throw new Error('请使用工程目录之外的独立目录');
				}
			}
		}
		return target;
	}

	/** Read only the local destination. Missing settings mean this project has never been configured. */
	async restore(): Promise<void> {
		let text: string;
		try {
			text = await readFile(this.targetFile, 'utf8');
		} catch (error) {
			if (error.code !== 'ENOENT') { throw error; }
			this.target = undefined;
			this.showTarget();
			return;
		}
		this.target = { ...await this.validate(JSON.parse(text)), projectId: this.options.projectId };
		this.showTarget(this.target);
	}

	/** Persist the validated destination atomically, outside the design and all exported archives. */
	private async configureTarget(): Promise<Destination> {
		const { root, projectId } = this.options;
		const current = this.target;
		const input = current
			? 'alias' in current ? { alias: current.alias, port: current.port } : { directory: current.directory, port: current.port }
			: { directory: root + '-deploy', port: 3000 };
		const settings = await this.validate(await this.options.configureTarget(input));
		await mkdir(dirname(this.targetFile), { recursive: true, mode: 0o700 });
		const pending = this.targetFile + '.' + randomUUID();
		await writeFile(pending, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
		try {
			await rename(pending, this.targetFile);
		} finally {
			await rm(pending, { force: true });
		}
		this.target = { ...settings, projectId };
		this.showTarget(this.target);
		return this.target;
	}

	/** Only run and generate replace the editable tree. The host has already saved those designs. */
	async build(command: BuildCommand, design: Design, check: () => void): Promise<void> {
		const { assets, root, projectId, runtime } = this.options;
		const data = join(root, '.wiggly', 'data');
		check();
		switch (command) {
			case 'generate':
			case 'run': {
				this.options.status('busy', '正在构建前后端和数据库脚本…');
				const source = await generate(assets, 'node', root, projectId, design, async ({ files }) => {
					await this.options.confirm('重新生成会替换手动改动，是否继续？', '覆盖这些文件', files.join('\n'));
					return true;
				}, check);
				check();
				if (command === 'generate') {
					return this.options.status('ok', '已生成源码', { details: source.directory, version: source.version });
				}
				this.options.status('busy', '正在检查开发库和应用服务…');
				return this.running('应用正在运行', await runtime.run(source.directory, data, source.version));
			}
			case 'exportSource': {
				this.options.status('busy', '正在打包当前设计、校验模块和业务函数…');
				const { version, archive } = await exportSource(assets, 'node', root, projectId, design);
				const path = await this.options.exportFile('zip', archive, check);
				return this.options.status('ok', '已导出独立源码', { details: path, version });
			}
			case 'preflight':
			case 'deploy':
			case 'plan':
				this.options.status('busy', '正在构建当前设计、校验模块和业务函数…');
				return withBuiltSource(assets, 'node', root, projectId, design, async (source, checkHook) => {
					check();
					if (command === 'plan') {
						const { sql, blocked } = await runtime.plan(source.directory, data);
						await checkHook();
						check();
						return this.options.status(blocked.length ? 'error' : 'ok', blocked.length ? '开发库需要手动迁移' : '开发库 · ' + sql.length + ' 条变更', {
							version: source.version, details: [...blocked, ...sql].join('\n') || '表结构一致'
						});
					}
					return this.publish(command, design.app.name, source, async () => {
						await checkHook();
						check();
					});
				});
			default: throw new Error('不支持的构建操作');
		}
	}

	private showTarget(target?: Destination, status?: DeploymentStatus) {
		const view: DeploymentView | null = target ? {
			location: destinationName(target), remote: 'alias' in target, port: target.port, status
		} : null;
		if (view && status?.state === 'running') {
			view.url = 'http://127.0.0.1:' + view.port;
		}
		this.options.deployment(view);
	}

	private async inspectTarget(target: Destination) {
		try {
			const status = 'alias' in target ? await this.remote.inspectDeployment(target) : await this.options.runtime.inspectDeployment(target);
			this.showTarget(target, status);
			return status;
		} catch (error) {
			this.showTarget(target);
			throw error;
		}
	}

	/** A failed switch may have restored the old service. Read back both outcomes without masking the original error. */
	private async changeTarget<T>(target: Destination, change: () => Promise<T>): Promise<T> {
		try {
			return await change();
		} finally {
			try {
				await this.inspectTarget(target);
			} catch (error) {
				const warning = '无法刷新部署状态，请重新查询 · ' + error.message;
				this.options.log(warning);
			}
		}
	}

	/** Service controls refer to published artifacts and work independently of unsaved design edits. */
	async manage(command: ManageCommand): Promise<void> {
		if (command === 'stop') {
			await this.options.runtime.stop();
			return this.options.status('ok', '开发服务已停止');
		}
		const target = command === 'configureTarget' ? await this.configureTarget() : this.target;
		if (!target) {
			this.showTarget();
			throw new Error('请先为当前工程配置部署目标');
		}
		if (command === 'configureTarget') { return this.options.status('ok', '已设置部署目标', { details: location(target) }); }
		this.options.status('busy', '正在核对部署版本和运行状态…');
		const status = await this.inspectTarget(target);
		if (command === 'inspectDeployment') {
			return this.options.status(status.state === 'unhealthy' ? 'error' : 'ok', '已刷新部署状态', { details: status.issue, version: status.active?.version });
		}
		const { active, previous } = status;
		if (!active) { throw new Error(status.issue ?? '目标尚无已发布版本'); }
		const expected = expectedRelease(status);
		const current = location(target) + '\n当前版本 ' + active.version + '\n' + active.data;
		if (command === 'stopDeployment') {
			await this.options.confirm('停止部署服务？', '停止服务', current + '\n保留当前版本和数据库，稍后可恢复运行。');
			await this.changeTarget(target, () => 'alias' in target
				? this.remote.stopDeployment(target, expected) : this.options.runtime.stopDeployment(target, expected));
			return this.options.status('ok', '部署服务已停止');
		}
		if (command === 'resumeDeployment') {
			await this.options.confirm('使用原数据库恢复运行？', '恢复运行', current + '\n使用已经发布的代码，不包含当前设计的修改。');
			const running = await this.changeTarget(target, () => 'alias' in target
				? this.remote.resume(target, expected) : this.options.runtime.resume(target, expected));
			return this.running('已恢复运行', running, target);
		}
		if (command !== 'rollback') { throw new Error('不支持的部署操作'); }
		if (!previous || previous.unavailable) { throw new Error(status.issue ?? '尚无可恢复的历史版本'); }
		const changes = active.modules && previous.modules ? moduleChanges(active.modules, previous.modules) : [];
		await this.options.confirm('同时恢复上一版本和对应的数据库快照？', '回滚', current + '\n回滚到 ' + previous.version + '\n' + previous.data +
			(changes.length ? '\n同时恢复上一版的' + changes.join('、') + '。' : '') +
			'\n当前版本新增的数据仍在原数据库中，回滚后不会自动合并。');
		this.options.status('busy', '正在恢复历史版本…');
		const running = await this.changeTarget(target, () => 'alias' in target
			? this.remote.rollback(target, expected) : this.options.runtime.rollback(target, expected));
		return this.running('已恢复上一版本和数据库', running, target);
	}

	/** Keep a single candidate alive from planning through confirmation and the final target lock. */
	private async publish(command: 'preflight' | 'deploy', name: string, source: Source, check: () => Promise<void>) {
		const target = this.target ?? await this.configureTarget();
		await check();
		const preview = command === 'preflight';
		const { directory, version } = source;
		this.options.status('busy', '正在核对部署目标…');
		const status = await this.inspectTarget(target);
		const expected = expectedRelease(status);
		const data = 'alias' in target ? 'Docker 数据卷 wiggly_<发布标识>_data' : join(target.directory, 'releases', '<发布标识>', 'data', 'app.sqlite');
		const context = [
			location(target), status.active ? '当前版本 ' + status.active.version + '\n' + status.active.data : '首次发布',
			'待发布版本 ' + version, '新版本数据位置 · ' + data, await reviewModules(this.options.assets, source, status), status.issue
		].filter(Boolean).join('\n');
		const effect = '\n发布当前设计和已保存的校验模块、业务函数。运行文件相同且服务健康时复用当前实例，切换版本会短暂停机。';
		if ('alias' in target) {
			const action = preview ? '预检' : '发布';
			await this.options.confirm(action + '「' + name + '」？', action, context +
				'\n将通过 SSH 上传运行文件、校验模块和业务函数，在远端构建镜像并检查迁移。' + (preview ? '预检不会切换服务。' : effect));
		}
		await check();
		// Remote deploy already plans inside the Compose lock. Avoid uploading and building the image twice.
		if (preview || !('alias' in target)) {
			this.options.status('busy', '正在检查部署环境和数据库迁移…');
			const { sql, blocked } = 'alias' in target
				? await this.remote.preflight(directory, target) : await this.options.runtime.preflight(directory, target);
			await check();
			const changes = [...blocked, ...sql].join('\n') || '表结构一致';
			const details = context + '\n\n' + changes;
			if (preview || blocked.length) {
				return this.options.status(blocked.length ? 'error' : 'ok', blocked.length ? '部署库需要手动迁移' : '预检通过 · ' + sql.length + ' 条变更', {
					version, details, operation: 'preflight'
				});
			}
			await this.options.confirm('发布「' + name + '」？', '发布', details + '\n' + effect);
			await check();
		}
		this.options.status('busy', '正在发布并检查服务健康状态…');
		const running = await this.changeTarget(target, () => 'alias' in target
			? this.remote.deploy(directory, target, expected) : this.options.runtime.deploy(directory, target, expected));
		return this.running('部署成功', running, target);
	}

	private running(message: string, { url, version, port, reused }: Running, target?: Destination) {
		if (reused) { message = '已复用当前服务，版本和数据库未切换'; }
		if (target && 'alias' in target) {
			return this.options.status('ok', message + ' · ' + target.alias, {
				version, details: ['远端主机访问地址 ' + url, '本机访问前请在终端建立 SSH 隧道',
					'ssh -N -L 127.0.0.1:' + port + ':127.0.0.1:' + port + ' ' + target.alias].join('\n')
			});
		}
		this.options.status('ok', message, { url, version });
	}
}
