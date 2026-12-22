/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import * as vscode from 'vscode';
import { validateApplication, type Application } from './application';
import { applicationPrompt, proposeApplication } from './applicationAI';
import { readApplication, snapshot } from './applicationProject';
import { checkApplication } from './checkApplication';
import { type Delivery, type Running, type Target } from './delivery';
import type { activate } from './extension';
import { exportDesign, parseDesignArchive, type Design } from './forms';
import { buildEnvironment, customFile, exportSource, generate, type Difference } from './generation';
import { loadWebview } from './lowCodeComponentsView';
import { planImport } from './projectImport';
import { RemoteDelivery, type RemoteTarget } from './remoteDelivery';
import { runSample } from './validationRunner';

type Destination = Target | RemoteTarget;

function location(target: Destination): string {
	return ('alias' in target ? target.alias + ' · ~/.wiggly/' + target.projectId : target.directory) + ' · 端口 ' + target.port;
}

type Project = Awaited<ReturnType<typeof snapshot>>;
interface Payload {
	app: Application;
	base: Application;
	version: number;
	instruction: string;
	input: string;
	proposalId: string;
	run: boolean;
	tableId?: string;
	url?: string;
}

const targetKey = 'wigglycode.target';
const draftKey = 'wigglycode.draft';

/** Show the complete affected set. The user may inspect individual diffs before authorizing replacement. */
async function confirmChanges({ current, next, files }: Difference): Promise<boolean> {
	const overwrite = '覆盖这些文件';
	const view = '查看差异';
	const modified = files.filter(name => existsSync(join(current, name)) && existsSync(join(next, name)));
	while (true) {
		const action = await vscode.window.showWarningMessage('生成目录中有手动改动，重新生成会替换下列文件。', {
			modal: true, detail: files.join('\n')
		}, ...(modified.length ? [view, overwrite] : [overwrite]));
		if (action !== view) { return action === overwrite; }
		const name = await vscode.window.showQuickPick(modified, { title: '选择文件对比当前版本和重新生成的内容' });
		if (name) {
			await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(join(current, name)), vscode.Uri.file(join(next, name)), name + ' · 当前 ↔ 重新生成');
			const proceed = await vscode.window.showInformationMessage('查看后返回生成确认', '继续生成');
			if (!proceed) { return false; }
		}
	}
}

async function confirm(message: string, button: string, detail: string) {
	if (await vscode.window.showWarningMessage(message, { modal: true, detail }, button) !== button) {
		throw new vscode.CancellationError();
	}
}

async function exportFile(root: vscode.Uri, extension: string, content: Uint8Array, check: () => void) {
	const uri = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.joinPath(root, 'application.' + extension),
		filters: { WigglyCode: [extension] }
	});
	if (!uri) { throw new vscode.CancellationError(); }
	check();
	await vscode.workspace.fs.writeFile(uri, content);
	return uri.fsPath;
}

/** A studio owns one model request and one reversible proposal. Deployment is always user-initiated. */
export class Studio {
	private busy = false;
	private saving = false;
	private pending?: { project: Project; design: Design; version: number; proposalId: string };
	private request?: vscode.CancellationTokenSource;
	private readonly urls = new Set<string>();
	private readonly remote: RemoteDelivery;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly services: ReturnType<typeof activate>,
		private readonly runtime: Delivery,
		private readonly output: vscode.OutputChannel,
		private readonly document: vscode.TextDocument,
		private readonly panel: vscode.WebviewPanel
	) {
		this.remote = new RemoteDelivery(context.extensionPath, line => output.appendLine(line));
		const messages = panel.webview.onDidReceiveMessage(({ command, payload }) => {
			this.receive(command, payload).catch(error => {
				if (error instanceof vscode.CancellationError) { this.status('ok', '已取消'); }
				else { this.status('error', error.message); }
			});
		});
		const changes = vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document === document && event.contentChanges.length && !this.saving) {
				this.request?.cancel();
				this.pending = undefined;
				this.sync();
			}
		});
		panel.onDidChangeViewState(() => {
			if (!panel.visible) { this.request?.cancel(); }
		});
		panel.onDidDispose(() => {
			messages.dispose();
			changes.dispose();
			this.request?.cancel();
		});
		loadWebview(panel.webview, context.extensionUri, 'studio');
	}

	private sync(initial = false, accepted = false) {
		try {
			const app = readApplication(this.document);
			const draft = initial ? this.context.workspaceState.get(draftKey) : undefined;
			void this.panel.webview.postMessage({ command: 'document', payload: { app, draft, accepted, version: this.document.version } });
		} catch (error) {
			this.status('error', error.message);
		}
	}

	private status(kind: 'ok' | 'busy' | 'error', message: string, extra: { details?: string; url?: string; version?: string } = {}) {
		if (extra.url) { this.urls.add(extra.url); }
		this.output.appendLine([message, extra.version, extra.url, extra.details].filter(Boolean).join(' · '));
		void this.panel.webview.postMessage({ command: 'status', payload: { kind, message, ...extra } });
	}

	private get root() { return this.services.projects.folder.uri; }

	private async save(project: Project, design: Design, incoming?: ReturnType<typeof planImport>) {
		this.saving = true;
		try {
			await project.save(design, incoming);
			await this.context.workspaceState.update(draftKey, undefined);
			this.sync(false, true);
		} finally {
			this.saving = false;
		}
	}

	private async receive(command: string, payload: Payload) {
		if (command === 'ready') { this.sync(true); return; }
		if (command === 'openSource') {
			await vscode.commands.executeCommand('vscode.openWith', this.document.uri, 'default', vscode.ViewColumn.Beside);
			return;
		}
		if (command === 'cancel') { this.request?.cancel(); return; }
		if (!vscode.workspace.isTrusted) { throw new Error('请先信任当前工作区'); }
		if (command === 'draft') {
			await this.context.workspaceState.update(draftKey, payload.app ? {
				app: validateApplication(payload.app), base: validateApplication(payload.base)
			} : undefined);
			return;
		}
		if (this.busy) { return; }
		this.busy = true;
		try {
			await this.dispatch(command, payload);
		} finally {
			this.busy = false;
		}
	}

	/** The workbench undoes file creation on disk but leaves text edits dirty. Persist just this group. */
	private async history(command: 'undo' | 'redo') {
		const changed = new Set<vscode.TextDocument>();
		const reason = command === 'undo' ? vscode.TextDocumentChangeReason.Undo : vscode.TextDocumentChangeReason.Redo;
		const project = vscode.Uri.joinPath(this.root, '.lowcode').toString() + '/';
		const listener = vscode.workspace.onDidChangeTextDocument(event => {
			if (event.reason === reason && event.document.uri.toString().startsWith(project)) {
				changed.add(event.document);
			}
		});
		try {
			await vscode.commands.executeCommand(command);
		} finally {
			listener.dispose();
		}
		// A page-only import can leave application.json byte-for-byte unchanged.
		if (!changed.size) { return; }
		for (const doc of changed) {
			if (!doc.isClosed && doc.isDirty && !await doc.save()) { throw new Error('未能保存 · ' + doc.fileName); }
		}
		this.status('ok', command === 'undo' ? '已撤销' : '已重做');
	}

	private async dispatch(command: string, payload: Payload) {
		switch (command) {
			case 'openUrl':
				if (payload.url && this.urls.has(payload.url)) { await vscode.env.openExternal(vscode.Uri.parse(payload.url)); }
				return;
			case 'undo':
			case 'redo':
				if (this.panel.active) { await this.history(command); }
				return;
			case 'configureAI':
				await this.services.ai.configure();
				return;
			case 'ai':
				return this.propose(payload);
			case 'cancelProposal':
			case 'applyProposal': {
				const pending = this.pending;
				// Successive requests can target the same document revision. Confirm the exact preview that was shown.
				if (!pending || pending.proposalId !== payload.proposalId || pending.version !== payload.version) {
					throw new Error('预览已过期，请重新生成');
				}
				this.pending = undefined;
				if (command === 'cancelProposal') { return this.status('ok', '已放弃本次修改'); }
				if (!this.panel.active) { throw new vscode.CancellationError(); }
				await this.save(pending.project, pending.design);
				if (payload.run !== true) { return this.status('ok', '已应用设计，可撤销本次修改'); }
				try {
					return await this.build('run', pending.project, pending.design);
				} catch (error) {
					if (error instanceof vscode.CancellationError) { return this.status('ok', '已应用设计，已取消运行'); }
					throw new Error('已应用设计，运行失败 · ' + error.message);
				}
			}
			case 'stop':
				await this.runtime.stop();
				return this.status('ok', '开发服务已停止');
			case 'checkCode':
			case 'debugCode': {
				const path = join(this.root.fsPath, customFile);
				if (!existsSync(path)) { throw new Error('请先点击「编辑模块」创建并保存校验模块'); }
				if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.fsPath === path)) {
					throw new Error('请先保存校验模块，再用样例测试');
				}
				const debug = command === 'debugCode';
				this.status('busy', debug ? '正在调试校验模块…' : '正在运行校验样例…');
				const result = await runSample(this.context.extensionPath, this.root.fsPath, payload.input,
					debug ? (program, args) => this.debugSample(program, args) : undefined);
				return this.status(result.kind, result.message, { details: result.details });
			}
			case 'openCode': {
				const uri = vscode.Uri.joinPath(this.root, customFile);
				const edit = new vscode.WorkspaceEdit();
				const contents = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.context.extensionUri, 'runtime/validate.mjs'));
				edit.createFile(uri, { ignoreIfExists: true, contents });
				if (!await vscode.workspace.applyEdit(edit)) { throw new Error('无法创建校验模块'); }
				await vscode.window.showTextDocument(uri, { preview: false });
				return this.status('ok', '保存校验模块后重新运行应用');
			}
		}
		const wholeProject = command === 'importDesign' || command === 'exportDesign';
		const project = await snapshot(this.services.projects, this.document, payload.version, wholeProject ? 'project' : 'forms');
		if (command === 'exportDesign') {
			// Serialize the captured buffers without saving the user's draft or independent documents.
			const value = exportDesign(project.prepare(payload.app), project.pages);
			const path = await exportFile(this.root, 'json', new TextEncoder().encode(JSON.stringify(value, null, 2) + '\n'), project.check);
			return this.status('ok', '已导出设计 · ' + value.pages.length + ' 个页面', { details: path });
		}
		if (command === 'importDesign') {
			const [file] = await vscode.window.showOpenDialog({ filters: { WigglyCode: ['json'] }, canSelectMany: false }) ?? [];
			if (!file) { throw new vscode.CancellationError(); }
			const { design, pages } = parseDesignArchive(JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(file))));
			const incoming = planImport(project.pages, pages);
			await confirm('导入「' + design.app.name + '」并替换当前应用设计？', '导入设计',
				incoming.summary + '\n\n保留本工程的标识、数据库和手写代码。');
			await this.save(project, design, incoming);
			return this.status('ok', '已导入 ' + design.app.name + ' · ' + pages.length + ' 个页面');
		}
		if (command === 'configureTarget' || command === 'rollback' || command === 'stopDeployment') {
			const target = await this.target(project.projectId, command === 'configureTarget');
			if (command === 'configureTarget') { return this.status('ok', '已设置部署目标', { details: location(target) }); }
			if (command === 'stopDeployment') {
				await confirm('停止部署服务？', '停止服务', location(target));
				if ('alias' in target) { await this.remote.stopDeployment(target); }
				else { await this.runtime.stopDeployment(target); }
				return this.status('ok', '部署服务已停止');
			}
			await confirm('同时恢复上一版本的代码和数据库快照？', '回滚', location(target) + '\n当前版本之后写入的数据会保存在原版本目录，回滚后不会自动合并。');
			this.status('busy', '正在恢复历史版本…');
			const running = 'alias' in target ? await this.remote.rollback(target) : await this.runtime.rollback(target);
			return this.running('已恢复上一版本和数据库', running, target);
		}

		const design = project.prepare(payload.app);
		if (command === 'exportSource') {
			if (vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.fsPath === join(this.root.fsPath, customFile))) {
				throw new Error('请先保存校验模块，再导出独立源码');
			}
			this.status('busy', '正在打包当前设计和手写校验模块…');
			const { version, archive } = await exportSource(this.context.extensionPath, 'node', this.root.fsPath, project.projectId, design);
			const path = await exportFile(this.root, 'zip', archive, project.check);
			return this.status('ok', '已导出独立源码', { details: path, version });
		}
		await this.save(project, design);
		switch (command) {
			case 'save': return this.status('ok', '设计和表单已保存');
			case 'editPage': {
				const page = payload.tableId && design.forms[payload.tableId];
				if (!page) { throw new Error('表单不存在'); }
				await this.services.editors.open(this.services.projects.pageUri(page.meta.id));
				return this.status('ok', '已打开 ' + page.meta.name);
			}
		}
		return this.build(command, project, design);
	}

	/** Shared by the run command and an explicitly accepted AI proposal. The design has already been saved. */
	private async build(command: string, project: Project, design: Design) {
		if (vscode.workspace.textDocuments.some(doc => doc.isDirty && (doc.uri.fsPath === join(this.root.fsPath, customFile)
			|| doc.uri.fsPath.startsWith(join(this.root.fsPath, '.wiggly', 'generated') + sep)))) {
			throw new Error('请先保存校验模块和直接修改的生成文件');
		}
		this.status('busy', '正在构建前后端和数据库脚本…');
		const source = await generate(this.context.extensionPath, 'node', this.root.fsPath, project.projectId, design, confirmChanges);
		const data = join(this.root.fsPath, '.wiggly/data');
		const version = source.version;
		switch (command) {
			case 'generate': return this.status('ok', '已生成源码', { details: source.directory, version });
			case 'run':
				this.status('busy', '正在迁移开发库并检查服务…');
				return this.running('应用正在运行', await this.runtime.run(source.directory, data));
			case 'plan': {
				const { sql, blocked } = await this.runtime.plan(source.directory, data);
				return this.planResult('开发库', sql, blocked, version);
			}
			case 'preflight':
			case 'deploy': {
				const target = await this.target(project.projectId, false);
				if ('alias' in target) {
					const preview = command === 'preflight';
					const action = preview ? '预检' : '发布';
					await confirm(action + ' ' + design.app.name + ' · ' + version + '？', action,
						location(target) + '\n将通过 SSH 上传运行文件和自定义校验模块，在远端构建镜像并检查迁移。' +
						(preview ? '预检不会切换服务。' : '检查通过后自动迁移并切换服务。'));
					this.status('busy', '正在远程构建并检查迁移…');
					if (preview) {
						const { sql, blocked } = await this.remote.preflight(source.directory, target);
						return this.planResult('远端部署库', sql, blocked, version);
					}
					return this.running('部署成功', await this.remote.deploy(source.directory, target), target);
				}
				const { sql, blocked } = await this.runtime.preflight(source.directory, target);
				if (command === 'preflight' || blocked.length) { return this.planResult('本机部署库', sql, blocked, version); }
				await confirm(`发布 ${design.app.name} · ${version}？`, '发布', [location(target), ...sql].join('\n'));
				this.status('busy', '正在创建发布版本并检查服务…');
				return this.running('部署成功', await this.runtime.deploy(source.directory, target));
			}
			default: throw new Error('不支持的操作');
		}
	}

	/** Match only this invocation. Stopping another Node session must not release our sample file. */
	private async debugSample(program: string, args: string[]) {
		const finished = Promise.withResolvers<void>();
		const listener = vscode.debug.onDidTerminateDebugSession(session => {
			if (session.configuration.args?.[0] === args[0]) { finished.resolve(); }
		});
		try {
			const started = await vscode.debug.startDebugging(this.services.projects.folder, {
				type: 'node', request: 'launch', name: '调试自定义校验', program, args,
				cwd: this.root.fsPath, console: 'internalConsole', skipFiles: ['<node_internals>/**']
			});
			if (!started) { throw new Error('无法启动调试，请检查 JavaScript 调试器是否已启用'); }
			await finished.promise;
		} finally {
			listener.dispose();
		}
	}

	private planResult(name: string, sql: string[], blocked: string[], version: string) {
		return this.status(blocked.length ? 'error' : 'ok', blocked.length ? name + '需要手动迁移' : name + ' · ' + sql.length + ' 条变更', {
			version, details: [...blocked, ...sql].join('\n') || '表结构一致'
		});
	}

	private running(message: string, { url, version, port }: Running, target?: Destination) {
		if (target && 'alias' in target) {
			return this.status('ok', message + ' · ' + target.alias, {
				version, details: ['远端主机访问地址 ' + url, '本机访问前请在终端建立 SSH 隧道',
					'ssh -N -L 127.0.0.1:' + port + ':127.0.0.1:' + port + ' ' + target.alias, '运行日志见「输出」中的 WigglyCode'].join('\n')
			});
		}
		this.status('ok', message, { url, version, details: '运行日志见「输出」中的 WigglyCode' });
	}

	private async target(projectId: string, configure: boolean): Promise<Destination> {
		const current = this.context.workspaceState.get<Destination>(targetKey);
		if (current && !configure) { return { ...current, projectId }; }
		const choice = await vscode.window.showQuickPick([
			{ label: '本机独立目录', description: 'Node.js 24 · SQLite', remote: false },
			{ label: 'Linux 主机', description: 'SSH · Python 3 · Docker Compose v2', remote: true }
		], { title: '部署目标', placeHolder: current ? '当前目标 · ' + location(current) : '选择应用和数据库的运行位置' });
		if (!choice) { throw new vscode.CancellationError(); }
		let destination: { directory: string } | { alias: string };
		if (choice.remote) {
			const alias = await vscode.window.showInputBox({
				title: 'SSH 主机别名', prompt: '使用 ~/.ssh/config 中已验证主机密钥、可免密登录的 Host 别名。',
				value: current && 'alias' in current ? current.alias : undefined,
				validateInput: name => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) ? undefined : '请输入 SSH 主机别名'
			});
			if (!alias) { throw new vscode.CancellationError(); }
			destination = { alias };
		} else {
			const directory = await vscode.window.showInputBox({
				title: '独立部署目录', prompt: '首次发布使用空目录。每个版本在该目录保存独立代码、数据库和日志。',
				value: (current && 'directory' in current ? current.directory : undefined) ?? this.root.fsPath + '-deploy',
				validateInput: value => {
					if (!value.trim() || resolve(value) !== value) { return '请输入绝对路径'; }
					if (value === this.root.fsPath || value.startsWith(this.root.fsPath + sep)) { return '请使用工程目录之外的独立目录'; }
					return undefined;
				}
			});
			if (!directory) { throw new vscode.CancellationError(); }
			destination = { directory };
		}
		const value = await vscode.window.showInputBox({
			title: '部署端口', value: String(current?.port ?? 3000),
			validateInput: v => !/^\d+$/.test(v) || +v < 1 || +v > 65535 ? '请输入 1 至 65535 之间的端口' : undefined
		});
		if (!value) { throw new vscode.CancellationError(); }
		const target = { ...destination, port: +value, projectId };
		await this.context.workspaceState.update(targetKey, target);
		return target;
	}

	private async propose(payload: Payload) {
		const app = validateApplication(payload.app);
		const instruction = payload.instruction.trim();
		if (!instruction) { throw new Error('请描述应用需求'); }
		this.pending = undefined;
		const request = this.request = new vscode.CancellationTokenSource();
		const abort = new AbortController();
		const subscription = request.token.onCancellationRequested(() => abort.abort());
		try {
			const project = await snapshot(this.services.projects, this.document, payload.version);
			this.status('busy', '正在检查本机 Node.js 环境…');
			await buildEnvironment('node');
			const send = this.services.ai.createSession(request.token);
			const result = await proposeApplication(
				app,
				(failure, previousOperations) => send({
					system: applicationPrompt,
					user: JSON.stringify({ instruction, app, failure, previousOperations })
				}),
				candidate => checkApplication(this.context.extensionPath, 'node', project.projectId, project.prepare(candidate), abort.signal),
				message => this.status('busy', message),
				() => {
					if (request.token.isCancellationRequested || !this.panel.visible) { throw new vscode.CancellationError(); }
					project.check();
				}
			);
			const proposalId = crypto.randomUUID();
			this.pending = { project, version: payload.version, proposalId, design: project.prepare(result.app) };
			void this.panel.webview.postMessage({ command: 'proposal', payload: { ...result, version: payload.version, proposalId } });
		} finally {
			subscription.dispose();
			request.dispose();
			this.request = undefined;
		}
	}
}
