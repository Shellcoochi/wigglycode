/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { validateApplication, type Application } from './application';
import { resolveScope } from './designScope';
import { applicationPrompt, modelContext, proposeApplication } from './applicationAI';
import { checkApplication } from './checkApplication';
import { debugSample } from './debugSample';
import { exportDesign, parseDesignArchive, portablePage, type Design } from './forms';
import { buildEnvironment, businessFile, customFile } from './generation';
import type { ModelSettings } from './modelSettings';
import type { PageSchema } from './pageModel';
import { planImport } from './projectImport';
import type { CommandPayload, HostMessage, Status, StudioMessage } from './protocol';
import { Publish, type PublishOptions } from './publish';
import { runSample } from './validationRunner';
import type { Workspace } from './workspace';

/** The main process supplies native interactions. The project session owns revisions and the command lifecycle. */
export interface StudioOptions extends Pick<PublishOptions, 'assets' | 'userData' | 'runtime' | 'log' | 'confirm' | 'configureTarget'> {
	post(event: HostMessage): void;
	models: Pick<ModelSettings, 'createSession'>;
	openUrl(url: string): Promise<void>;
	importFile(): Promise<string>;
	exportFile(type: 'json' | 'zip', content: Uint8Array, check: () => void): Promise<string>;
	trustProject(): Promise<void>;
}

export class Studio {
	private readonly publish: Publish;
	private readonly urls = new Set<string>();
	private pending?: { version: number; proposalId: string; base: Application; design: Design };
	private request?: AbortController;
	private busy = false;

	trustTerminal() { return this.options.trustProject(); }

	constructor(readonly workspace: Workspace, private readonly options: StudioOptions) {
		this.publish = new Publish({
			...options, root: workspace.root, projectId: workspace.project.projectId,
			status: (kind, message, extra) => this.status(kind, message, extra),
			deployment: view => {
				if (view && !view.remote && view.url) { this.urls.add(view.url); }
				options.post({ command: 'deployment', payload: view });
			}
		});
	}

	get active() { return this.busy; }
	cancel() { this.request?.abort(); }

	private status(kind: Status['kind'], message: string, extra?: Partial<Status>) {
		if (extra?.url) { this.urls.add(extra.url); }
		this.options.post({ command: 'status', payload: { kind, message, ...extra } });
	}

	private sync(accepted: boolean, initial = false) {
		const { project, version } = this.workspace;
		this.pending = undefined;
		this.options.post({ command: 'document', payload: {
			app: project.app, storageKey: this.workspace.storageKey, version, accepted, draft: initial ? this.workspace.readDraft() : undefined
		} });
		const forms = Object.fromEntries(Object.entries(project.forms).map(([id, page]) => [id, portablePage(page)]));
		this.options.post({ command: 'layouts', payload: { forms, version } });
	}

	/** Only refresh at a command boundary. In-flight exports, writes and proposals check their captured revision. */
	async refresh() {
		if (this.busy) { return; }
		this.busy = true;
		try {
			if (await this.workspace.refresh()) { this.sync(false); }
		} finally { this.busy = false; }
	}

	async savePage(page: PageSchema, version: number) {
		if (this.busy) { throw new Error('请等待当前操作结束'); }
		this.busy = true;
		try {
			this.workspace.check(version);
			await this.workspace.commit(current => current.savePage(page));
			this.sync(true);
			this.status('ok', '已保存表单布局');
		} finally { this.busy = false; }
	}

	async receive({ command, payload = {} }: StudioMessage) {
		if (command === 'cancel') { this.cancel(); return; }
		if (command === 'draft') {
			if (payload.version === this.workspace.version) {
				this.workspace.writeDraft(payload.app ? { app: payload.app, base: validateApplication(payload.base) } : undefined);
			}
			return;
		}
		if (this.busy) { throw new Error('请等待当前操作结束'); }
		this.busy = true;
		try {
			if (command === 'ready') {
				await this.workspace.refresh();
				// Expose the canvas only after target restoration has released the command lock.
				// A stale deployment folder must not prevent the designer from opening.
				try { await this.publish.restore(); }
				finally { this.sync(false, true); }
				return;
			}
			await this.dispatch(command, payload);
		} catch (error) {
			if (error.name === 'AbortError') { this.status('ok', '已取消'); }
			else {
				if (await this.workspace.refresh()) { this.sync(false); }
				throw error;
			}
		} finally { this.busy = false; }
	}

	private async dispatch(command: StudioMessage['command'], payload: CommandPayload) {
		const { workspace, options } = this;
		const { project, version } = workspace;
		switch (command) {
			case 'openUrl': {
				if (!payload.url || !this.urls.has(payload.url)) { throw new Error('该链接不属于当前应用'); }
				return options.openUrl(payload.url);
			}
			case 'stop':
			case 'configureTarget':
			case 'inspectDeployment':
			case 'resumeDeployment':
			case 'stopDeployment':
			case 'rollback':
				return this.publish.manage(command);
		}
		workspace.check(payload.version);
		switch (command) {
			case 'undo':
			case 'redo':
				if (await workspace.history(command)) {
					this.sync(true);
					this.status('ok', command === 'undo' ? '已撤销保存' : '已重做保存');
				}
				return;
			case 'importPage': {
				const pages = project.pages.filter(page => !page.meta.id.startsWith('form_'));
				if (!pages.length) { throw new Error('此工程还没有独立设计的页面'); }
				if (!payload.pageId) {
					return options.post({ command: 'choosePage', payload: pages.map(({ meta }) => ({ id: meta.id, name: meta.name })) });
				}
				const source = pages.find(page => page.meta.id === payload.pageId);
				if (!source) { throw new Error('独立页面已变更，请重新选择'); }
				return options.post({ command: 'importPage', payload: portablePage(source) });
			}
			case 'checkCode':
			case 'debugCode': return this.validate(payload.input!, command === 'debugCode');
			case 'ai': return this.propose(payload);
			case 'cancelProposal':
			case 'applyProposal': {
				const pending = this.pending;
				if (!pending || pending.proposalId !== payload.proposalId || pending.version !== version) {
					throw new Error('预览已过期，请重新生成');
				}
				this.pending = undefined;
				if (command === 'cancelProposal') { return this.status('ok', '已放弃本次修改'); }
				if (!isDeepStrictEqual(validateApplication(payload.app), pending.base)) {
					throw new Error('生成方案后草稿已修改，请根据最新设计重新生成');
				}
				// Local edits share the same disk revision. Returning one accepted draft preserves
				// the entire manual undo branch, even when it has never been saved.
				if (payload.run !== true) {
					options.post({ command: 'reviewedDraft', payload: { version, app: pending.design.app } });
					return this.status('ok', '已应用到当前草稿，可撤销或保存');
				}
				if (!isDeepStrictEqual(project.app, pending.base)) { throw new Error('请先保留手工草稿，再单独运行'); }
				await options.trustProject();
				await workspace.commit(current => current.save(pending.design));
				this.sync(true);
				this.status('ok', '已应用设计，可撤销本次修改');
				return this.publish.build('run', pending.design, workspace.project.check);
			}
			case 'exportDesign': {
				const design = exportDesign(project.prepare(payload.app), project.pages);
				const path = await options.exportFile('json', Buffer.from(JSON.stringify(design, null, 2) + '\n'), project.check);
				return this.status('ok', '已导出设计', { details: path });
			}
			case 'importDesign': {
				const { design, pages } = parseDesignArchive(JSON.parse(await options.importFile()));
				const incoming = planImport(project.pages, pages);
				await options.confirm('导入「' + design.app.name + '」并替换当前应用设计？', '导入设计',
					incoming.summary + '\n\n保留本工程的标识、数据库和手写代码。');
				await workspace.commit(current => current.save(design, incoming));
				this.sync(true);
				return this.status('ok', '已导入 ' + design.app.name);
			}
			case 'plan':
			case 'preflight':
			case 'deploy':
			case 'exportSource':
				if (command !== 'exportSource') { await options.trustProject(); }
				return this.publish.build(command, project.prepare(payload.app), project.check);
			case 'save':
			case 'run':
			case 'generate':
			case 'editPage': {
				const design = project.prepare(payload.app);
				if (command === 'run') { await options.trustProject(); }
				await workspace.commit(current => current.save(design));
				this.sync(true);
				if (command === 'save') { return this.status('ok', '设计和表单已保存'); }
				if (command === 'editPage') {
					const page = payload.tableId && design.forms[payload.tableId];
					if (!page) { throw new Error('表单不存在'); }
					return options.post({ command: 'editPage', payload: portablePage(page) });
				}
				return this.publish.build(command, design, workspace.project.check);
			}
			default: throw new Error('不支持的应用操作');
		}
	}

	private async validate(input: string, debug: boolean) {
		const { root } = this.workspace;
		if (![customFile, businessFile].some(file => existsSync(join(root, file)))) {
			throw new Error('请先编辑并保存校验模块或业务函数');
		}
		await this.options.trustProject();
		this.status('busy', debug ? '正在调试校验模块…' : '正在运行校验样例…');
		const request = this.request = new AbortController();
		try {
			const result = await runSample(this.options.assets, root, input, debug
				? (program, args) => debugSample(root, program, args, request.signal, (message, details) =>
					this.options.post({ command: 'debug', payload: { message, details } }))
				: undefined);
			this.status(result.kind, result.message, { details: result.details });
		} finally {
			if (debug) { this.options.post({ command: 'debug', payload: null }); }
			this.request = undefined;
		}
	}

	/** Capture the exact proposal, including its revision. No model output goes directly to disk. */
	private async propose(payload: CommandPayload) {
		const app = validateApplication(payload.app);
		if (!payload.scope) { throw new Error('请选择 AI 编辑范围'); }
		const { scope } = resolveScope(app, payload.scope);
		const instruction = payload.instruction?.trim();
		if (!instruction) { throw new Error('请描述应用需求'); }
		const { project, version } = this.workspace;
		this.pending = undefined;
		const request = this.request = new AbortController();
		try {
			this.status('busy', '正在检查本机 Node.js 环境…');
			await buildEnvironment('node');
			const context = modelContext(app, scope);
			const send = this.options.models.createSession(request.signal);
			const result = await proposeApplication(
				app,
				(failure, previousOperations) => send({
					system: applicationPrompt,
					user: JSON.stringify({ instruction, scope, app: context, failure, previousOperations })
				}),
				candidate => checkApplication(this.options.assets, 'node', project.projectId, project.prepare(candidate), request.signal),
				message => this.status('busy', message),
				() => { request.signal.throwIfAborted(); project.check(); },
				scope
			);
			const proposalId = randomUUID();
			this.pending = { version, proposalId, base: app, design: project.prepare(result.app) };
			this.options.post({ command: 'proposal', payload: { ...result, version, proposalId, scope } });
		} finally { this.request = undefined; }
	}
}
