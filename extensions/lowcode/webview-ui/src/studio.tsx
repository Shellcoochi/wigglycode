/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { customerApp, validateApplication, type Application } from '../../src/application';
import type { DeploymentView } from '../../src/deploymentStatus';
import { Input } from './components/ui/input';
import { InstructionDialog, ProposalPreview, type AIState, type Proposal } from './studio/AI';
import { Pages, Services } from './studio/Bindings';
import { Deployment } from './studio/Deployment';
import { Model } from './studio/Model';
import { ActionButton, Dialog, Icon, type Action, type Editor, type Status } from './studio/controls';
import './styles.css';
import './studio/studio.css';
import './studio/ai.css';

interface DocumentState {
	app: Application;
	version: number;
}

interface Draft {
	app: Application;
	base: Application;
}

type HostMessage = { command: 'document'; payload: DocumentState & { accepted?: boolean; draft?: Draft } }
	| { command: 'status'; payload: Status }
	| { command: 'deployment'; payload: DeploymentView | null }
	| { command: 'proposal'; payload: Proposal };

const vscode = acquireVsCodeApi();
const tabs = [
	{ label: '数据模型', icon: 'database' }, { label: '服务规则', icon: 'server' },
	{ label: '页面与绑定', icon: 'layout' }, { label: '运行与发布', icon: 'rocket' }
];

function Delivery({ send, app, history, deployment, report }: Pick<Editor, 'send' | 'app'> & {
	history: Status[];
	deployment: DeploymentView | null;
	report?: Status;
}) {
	const empty = !app.tables.length;
	return <section className="content stack">
		<h2>运行与发布</h2>
		<section className="box stack local-development" aria-label="本地开发">
			<div className="row">
				<h3><Icon name="play" />本地开发</h3>
				<small>开发库位于工程内的 <code>.wiggly/data</code>，与部署数据分开。</small>
			</div>
			<div className="row">
				<ActionButton icon="play" disabled={empty} onClick={() => send('run')}>运行应用</ActionButton>
				<ActionButton icon="debug-stop" onClick={() => send('stop')}>停止开发服务</ActionButton>
				<ActionButton icon="database" disabled={empty} onClick={() => send('plan')}>迁移预检</ActionButton>
				<ActionButton icon="code" disabled={empty} onClick={() => send('generate')}>生成源码</ActionButton>
			</div>
		</section>
		<Deployment view={deployment} report={report} send={send} empty={empty} />
		<div className="binding-grid">
			<div className="box stack">
				<h3><Icon name="folder-opened" />工程文件</h3>
				<p>设计包保留全部页面和顺序，不含连接配置。独立源码和部署包按当前设计和已保存的校验模块构建，不包含生成目录里的手动改动。</p>
				<div className="row">
					<ActionButton icon="export" onClick={() => send('exportDesign')}>导出设计</ActionButton>
					<ActionButton icon="export" disabled={empty} onClick={() => send('exportSource')}>导出独立源码</ActionButton>
					<ActionButton icon="folder-opened" onClick={() => send('importDesign')}>导入设计</ActionButton>
					<ActionButton icon="code" onClick={() => send('openSource')}>查看设计文件</ActionButton>
				</div>
			</div>
			<div className="box stack">
				<h3><Icon name="sparkle" />AI 开发</h3>
				<div className="row">
					<ActionButton icon="settings-gear" onClick={() => send('configureAI')}>配置模型和 API Key</ActionButton>
					<ActionButton icon="sparkle" onClick={() => send('ai')}>描述需求</ActionButton>
				</div>
			</div>
		</div>
		<h3>本次会话记录</h3>
		{!history.length && <small>保存、运行和发布后可在此查看结果。</small>}
		{history.map((item, index) => <aside key={index}>
			<div className="row"><span className={item.kind}>{item.message}</span>
				{item.version && <code>{item.version}</code>}
				{item.url && <ActionButton icon="open-preview" onClick={() => send('openUrl', { url: item.url! })}>{item.url}</ActionButton>}
			</div>
			{item.details && <details><summary>查看详情</summary><pre>{item.details}</pre></details>}
		</aside>)}
	</section>;
}

interface Workspace extends DocumentState {
	history: Application[];
	index: number;
}

function workspace({ app, version }: DocumentState, draft?: Application): Workspace {
	return { app, version, history: draft ? [app, draft] : [app], index: draft ? 1 : 0 };
}

function Studio() {
	const [state, setState] = useState<Workspace>();
	const [proposal, setProposal] = useState<Proposal>();
	const [conflict, setConflict] = useState<DocumentState>();
	const [tab, setTab] = useState(0);
	const [selected, select] = useState('');
	const [name, rename] = useState<string>();
	const [history, log] = useState<Status[]>([]);
	const [deployment, setDeployment] = useState<DeploymentView | null>(null);
	const [report, setReport] = useState<Status>();
	const [details, showDetails] = useState(false);
	const [ai, setAI] = useState<AIState>();
	const [instruction, setInstruction] = useState('');
	const cancelling = useRef(false);
	const status = history[0];
	const busy = ai?.phase === 'applying' || status?.kind === 'busy' && !proposal;
	const latest = useRef(state);
	const persisted = useRef<Draft | undefined>(undefined);

	// Keep only the latest draft and its baseline in workspace storage. Undo snapshots
	// remain in memory and AI proposals never enter the recovery data.
	useLayoutEffect(() => {
		latest.current = state;
		setReport(undefined);
		if (!state) { return; }
		const app = state.index ? state.history[state.index] : null;
		if (app === (persisted.current?.app ?? null) && (!app || persisted.current?.base === state.app)) {
			return;
		}
		persisted.current = app ? { app, base: state.app } : undefined;
		vscode.postMessage({ command: 'draft', payload: { app, base: state.app } });
	}, [state]);

	useLayoutEffect(() => {
		// Group local edits until the host accepts the whole document. A different external
		// revision must not silently replace unsaved work in the webview.
		function receive({ data }: MessageEvent<HostMessage>) {
			switch (data.command) {
				case 'document': {
					const current = latest.current;
					const incoming = data.payload;
					setProposal(undefined);
					if (incoming.accepted) {
						setAI(undefined);
						setInstruction('');
					}
					if (!current) {
						persisted.current = incoming.draft;
					}
					const draft = persisted.current;
					const document = JSON.stringify(incoming.app);
					if (incoming.accepted || !draft || JSON.stringify(draft.app) === document) {
						setConflict(undefined);
						setState(workspace(incoming));
					} else {
						// A reopened text document can restart at version 1. Compare the actual
						// baseline before restoring, even when both version numbers match.
						const changed = JSON.stringify(draft.base) !== document;
						if (!current || !changed && current.version !== incoming.version) {
							setState(workspace({ app: draft.base, version: incoming.version }, draft.app));
						}
						setConflict(changed ? incoming : undefined);
					}
					break;
				}
				case 'deployment':
					setDeployment(data.payload);
					setReport(undefined);
					break;
				case 'status':
					log(items => [data.payload, ...items].slice(0, 50));
					if (data.payload.kind === 'busy') {
						setAI(current => current && { ...current, message: data.payload.message });
					} else {
						if (data.payload.operation === 'preflight') {
							setReport(data.payload);
						}
						setAI(current => {
							if (!current || current.phase === 'cancelling') { return undefined; }
							if (data.payload.kind === 'error') {
								return { phase: 'editing', error: data.payload.message };
							}
							return current.phase === 'editing' ? current : undefined;
						});
						if (data.payload.kind === 'error') { setProposal(undefined); }
					}
					break;
				case 'proposal': {
					// A cancellation may cross the final response in flight. Never show or
					// apply work for a cancelled request or a replaced document.
					const { version, proposalId } = data.payload;
					if (cancelling.current || version !== latest.current?.version) {
						vscode.postMessage({ command: 'cancelProposal', payload: { version, proposalId } });
						break;
					}
					setAI(undefined);
					setProposal(data.payload);
					log(items => [{ kind: 'ok' as const, message: '方案已生成，请确认修改' }, ...items].slice(0, 50));
					break;
				}
			}
		}
		window.addEventListener('message', receive);
		vscode.postMessage({ command: 'ready' });
		return () => window.removeEventListener('message', receive);
	}, []);

	function send(command: Action, data?: Record<string, string>) {
		if (command === 'preflight' || command === 'configureTarget' || command === 'deploy' || command === 'rollback') {
			setReport(undefined);
		}
		if (command === 'ai') {
			setAI({ phase: 'editing' });
			return;
		}
		if (command === 'undo' || command === 'redo') {
			if (!state) { return; }
			const index = state.index + (command === 'undo' ? -1 : 1);
			if (index >= 0 && index < state.history.length) {
				setState({ ...state, index });
				return;
			}
			if (state.index > 0) { return; }
		}
		vscode.postMessage({ command, payload: { app: state?.history[state.index], version: state?.version, ...data } });
	}

	useLayoutEffect(() => {
		function shortcut(event: KeyboardEvent) {
			if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) { return; }
			const key = event.key.toLowerCase();
			if (key !== 's' && key !== 'z' && key !== 'y') { return; }
			if (key !== 's' && event.target instanceof Element && event.target.closest('input,textarea')) { return; }
			event.preventDefault();
			event.stopPropagation();
			if (!busy && !document.querySelector('dialog[open]')) {
				send(key === 's' ? 'save' : key === 'z' && !event.shiftKey ? 'undo' : 'redo');
			}
		}
		window.addEventListener('keydown', shortcut, true);
		return () => window.removeEventListener('keydown', shortcut, true);
	});

	if (!state) {
		return <div className="studio content stack">
			<p className={status?.kind}>{status?.message ?? '正在读取应用设计…'}</p>
			{status?.kind === 'error' && <ActionButton icon="code" onClick={() => send('openSource')}>打开设计文件</ActionButton>}
		</div>;
	}
	const app = state.history[state.index];
	const table = app.tables.find(item => item.id === selected) ?? app.tables[0];
	const update = (candidate: Application) => {
		const next = validateApplication(candidate);
		setState({ ...state, history: [...state.history.slice(0, state.index + 1), next], index: state.index + 1 });
	};
	const editor = { app, send, update };
	const currentTab = !table && (tab === 1 || tab === 2) ? 0 : tab;
	const respond = (run?: boolean) => {
		const { version, proposalId } = proposal!;
		if (run === undefined) {
			vscode.postMessage({ command: 'cancelProposal', payload: { version, proposalId } });
		} else {
			setAI({ phase: 'applying' });
			vscode.postMessage({ command: 'applyProposal', payload: { version, proposalId, run } });
		}
		setProposal(undefined);
	};

	return <div className="studio">
		<header className="row top" inert={busy}>
			<button className="project" onClick={() => rename(app.name)} title="修改应用名称">
				<Icon name="circuit-board" /><strong>{app.name}</strong><Icon name="edit" />
			</button>
			<small>{state.index ? '未保存' : '已同步'}</small><span className="grow" />
			<ActionButton variant="ghost" title="撤销" icon="undo" onClick={() => send('undo')} />
			<ActionButton variant="ghost" title="重做" icon="redo" onClick={() => send('redo')} />
			<ActionButton variant="ghost" icon="save" onClick={() => send('save')}>保存</ActionButton>
			<ActionButton icon="sparkle" onClick={() => send('ai')}>AI 开发</ActionButton>
			<ActionButton icon="play" variant="default" disabled={!table} onClick={() => send('run')}>运行</ActionButton>
		</header>
		<nav className="row" inert={busy}>{tabs.map((item, index) =>
			<button key={item.label} disabled={!table && (index === 1 || index === 2)} aria-current={currentTab === index ? 'page' : undefined} onClick={() => setTab(index)}>
				<Icon name={item.icon} />{item.label}
			</button>
		)}</nav>
		<main inert={busy} key={state.version + '-' + currentTab}>
			{currentTab === 0 && <Model app={app} update={update} table={table} select={select} welcome={<>
				<button onClick={() => update(customerApp())}><Icon name="database" /><h2>客户跟进系统</h2><p>客户、跟进记录与停用规则</p></button>
				<button onClick={() => send('ai')}><Icon name="sparkle" /><h2>用 AI 创建</h2><p>描述业务，预览并确认生成结果</p></button>
			</>} />}
			{currentTab === 0 && !table && <div className="row start-actions">
				<ActionButton variant="ghost" icon="folder-opened" onClick={() => send('importDesign')}>导入设计</ActionButton>
				<ActionButton variant="ghost" icon="settings-gear" onClick={() => send('configureAI')}>配置模型和 API Key</ActionButton>
			</div>}
			{currentTab === 1 && <Services {...editor} />}
			{currentTab === 2 && <Pages {...editor} table={table} select={select} />}
			{currentTab === 3 && <Delivery app={app} send={send} history={history} deployment={deployment} report={report} />}
		</main>
		<footer className="row status" role="status">
			{status ? <>
				<span className={status.kind}>{status.message}</span>
				{status.version && <code>{status.version}</code>}
				{status.url && <ActionButton icon="open-preview" variant="ghost" onClick={() => send('openUrl', { url: status.url! })}>{status.url}</ActionButton>}
				{status.details && <ActionButton icon="list-ordered" variant="ghost" onClick={() => showDetails(true)}>查看详情</ActionButton>}
			</> : <small>{app.tables.length} 张表 · {app.rules.length} 条规则 · {app.pages.length} 个页面</small>}
			<span className="grow" />
			<small>文档 v{state.version}</small>
		</footer>
		{name !== undefined && <Dialog title="修改应用名称" confirm="确定" close={() => rename(undefined)} onConfirm={() => {
			update({ ...app, name });
			rename(undefined);
		}}><label>应用名称<Input required value={name} onChange={e => rename(e.target.value)} /></label></Dialog>}
		{ai && ai.phase !== 'applying' && <InstructionDialog app={app} instruction={instruction} state={ai}
			edit={setInstruction} configure={() => send('configureAI')} submit={() => {
				cancelling.current = false;
				setAI({ phase: 'generating' });
				vscode.postMessage({ command: 'ai', payload: { app, version: state.version, instruction: instruction.trim() } });
			}} close={() => {
				if (ai.phase === 'editing') {
					setAI(undefined);
				} else if (ai.phase === 'generating') {
					cancelling.current = true;
					setAI({ phase: 'cancelling' });
					send('cancel');
				}
			}} />}
		{proposal && <ProposalPreview current={app} proposal={proposal} cancel={() => respond()} apply={respond} />}
		{details && <Dialog title={status.message} confirm="关闭" cancel="查看记录" close={() => { showDetails(false); setTab(3); }} onConfirm={() => showDetails(false)}>
			<pre>{status.details}</pre>
		</Dialog>}
		{conflict && <Dialog title="设计文件已修改" confirm="载入外部版本" cancel="保留当前修改" danger close={() => {
			setState(workspace(conflict, app));
			setConflict(undefined);
		}} onConfirm={() => {
			setState(workspace(conflict));
			setConflict(undefined);
		}}>外部版本为 v{conflict.version}。载入后将丢弃当前未保存的修改。保留当前修改后再次保存将覆盖外部版本。</Dialog>}
	</div>;
}

createRoot(document.getElementById('root')!).render(<Studio />);
