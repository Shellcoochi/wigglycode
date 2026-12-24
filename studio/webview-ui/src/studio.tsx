/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { syncShared } from '../../src/sharedComponents';
import { pageCount, validateApplication, type Application } from '../../src/application';
import type { DesignScope } from '../../src/designScope';
import type { DeploymentView } from '../../src/deploymentStatus';
import type { TargetInput } from '../../src/publish';
import type { PageSchema } from '../../src/pageModel';
import { FormEditor } from './index';
import { ModelSettings } from './studio/ModelSettings';
import { CodePanel } from './studio/CodePanel';
import { ChoosePage, TargetDialog } from './studio/DesktopDialogs';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { DesignChanges, InstructionDialog, ProposalPreview, type AIState, type Proposal } from './studio/AI';
import { Services } from './studio/Bindings';
import { Deployment } from './studio/Deployment';
import { host, type DocumentState, type Draft } from './studio/host';
import { currentDraft, recordEdit, stepHistory, workspace, type Workspace } from './studio/editHistory';
import { checkLayerLocks } from './studio/layerLocks';
import { loadLayout, storeLayout, groupFor, reveal, standard, type CanvasLayout } from './studio/workbenchLayout';
import { WorkspaceSettings } from './studio/WorkspaceSettings';
import { PageWorkspace, type Layouts } from './studio/PageWorkspace';
import { AccessPanel } from './studio/AccessPanel';
import { Workflows } from './studio/Workflow';
import { Model } from './studio/Model';
import { ActionButton, Dialog, Icon, StudioMark, type Action, type Editor, type Status } from './studio/controls';
import './styles.css';
import './studio/studio.css';
import './studio/ai.css';
import './studio/theme.css';
import { Editors, tabs, type Tab, type Resource } from './studio/Editors';
import { Dock, type Panel } from './studio/Dock';
import './studio/atelier.css';

document.documentElement.classList.add('studio-theme');
function Delivery({ send, app, history, deployment, report }: Pick<Editor, 'send' | 'app'> & {
	history: Status[];
	deployment: DeploymentView | null;
	report?: Status;
}) {
	const empty = !pageCount(app);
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
				<p>设计包保留全部页面和顺序，不含连接配置。独立源码和部署包使用当前设计、已保存的校验模块和业务函数，不包含生成目录里的手动改动。</p>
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

function Studio() {
	const [modelSettings, setModelSettings] = useState(false);
	const [editing, editForm] = useState<PageSchema>();
	const [file, openFile] = useState<'design' | 'validation'>();
	const [target, setTarget] = useState<TargetInput>();
	const [selection, choose] = useState<{ id: string; name: string }[]>();
	const [debug, setDebug] = useState<{ message: string; details: string } | null>(null);
	const [state, setState] = useState<Workspace>();
	const [proposal, setProposal] = useState<Proposal>();
	const [conflict, setConflict] = useState<DocumentState>();
	const [finding, find] = useState(false);
	const [layout, setLayout] = useState<CanvasLayout>({ viewports: {} });
	const [layoutKey, identify] = useState<string>();
	const [layoutError, storageError] = useState<string>();
	const [settings, manage] = useState(false);
	const panel = layout.panel;
	const graphite = layout.graphite ?? true;
	function showPanel(next?: Panel) {
		setLayout(current => {
			if (next && next !== 'terminal' && tab === 'pages' && groupFor(current.groups ?? standard, next)) {
				return reveal(current, next);
			}
			return { ...current, panel: next, focused: next && tab === 'pages' ? false : current.focused };
		});
	}
	// Coalesce pointer moves without losing the final state when a page closes or switches projects.
	const pendingLayout = useRef<CanvasLayout | undefined>(undefined);
	function flushLayout(key: string) {
		if (!pendingLayout.current) { return; }
		try { storeLayout(key, pendingLayout.current); }
		catch { storageError('未能保存工作区，请检查浏览器本地存储权限和可用空间。'); }
		pendingLayout.current = undefined;
	}
	useLayoutEffect(() => {
		if (!layoutKey) { return; }
		const flush = () => flushLayout(layoutKey);
		window.addEventListener('pagehide', flush);
		return () => {
			window.removeEventListener('pagehide', flush);
			flush();
		};
	}, [layoutKey]);
	useLayoutEffect(() => {
		if (!layoutKey) { return; }
		pendingLayout.current = layout;
		const tick = requestAnimationFrame(() => flushLayout(layoutKey));
		return () => cancelAnimationFrame(tick);
	}, [layoutKey, layout]);
	function toggleFocus() {
		setLayout(current => ({ ...current, focused: !current.focused }));
	}
	const [modelNavigation, locateModel] = useState(0);
	const [projectKey, resetProject] = useState(0);
	const [tab, setTab] = useState<Tab>('pages');
	const [template, showTemplate] = useState<Application>();
	const [layouts, setLayouts] = useState<Layouts>();
	const [preview, setPreview] = useState<false | 'samples' | 'empty'>(false);
	const [resetPreview, confirmReset] = useState(false);
	const [route, navigate] = useState('');
	const [selected, select] = useState('');
	const [name, rename] = useState<string>();
	const [history, log] = useState<Status[]>([]);
	const [deployment, setDeployment] = useState<DeploymentView | null>(null);
	const [report, setReport] = useState<Status>();
	const [details, showDetails] = useState(false);
	const [review, showReview] = useState(false);
	const [ai, setAI] = useState<AIState>();
	const [instruction, setInstruction] = useState('');
	const scopeRef = useRef<DesignScope | undefined>(undefined);
	const [scope, setScope] = useState<DesignScope>({ kind: 'application' });
	const requested = useRef<Application | undefined>(undefined);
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
		const app = currentDraft(state);
		if (app === (persisted.current?.app ?? null) && (!app || persisted.current?.base === state.app)) {
			return;
		}
		persisted.current = app ? { app, base: state.app } : undefined;
		host.postMessage({ command: 'draft', payload: { app, base: state.app, version: state.version } });
	}, [state]);

	useLayoutEffect(() => {
		// Group local edits until the host accepts the whole document. A different external
		// revision must not silently replace unsaved work in the designer.
		const unsubscribe = host.listen(data => {
			switch (data.command) {
				case 'document': {
					const current = latest.current;
					const incoming = data.payload;
					if (!incoming.accepted) {
						editForm(undefined);
						setAI(undefined);
						requested.current = undefined;
					}
					setProposal(undefined);
					if (!current || incoming.opened) {
						const key = incoming.storageKey && 'wiggly:workbench:1:' + incoming.storageKey;
						storageError(undefined);
						try {
							setLayout(key ? loadLayout(key) : { viewports: {} });
							identify(key);
						} catch {
							identify(undefined);
							setLayout({ viewports: {} });
							storageError('本地工作区无法读取，已暂停自动保存并保留原记录。');
						}
					}
					if (incoming.opened) {
						resetProject(key => key + 1);
						log([]);
						setTab('pages');
						navigate('');
						select('');
					}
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
				case 'editPage': editForm(data.payload); break;
				case 'target': setTarget(data.payload); break;
				case 'choosePage': choose(data.payload); break;
				case 'debug': setDebug(data.payload); break;
				case 'layouts':
					setLayouts(data.payload);
					break;
				case 'importPage': {
					const current = latest.current!;
					const app = current.history[current.index];
					const site = app.site ?? { pages: [], accent: '#136e65', footer: '' };
					try {
						const next = validateApplication({ ...app, site: { ...site, pages: [...site.pages, data.payload] } });
						setState(recordEdit(current, next));
						navigate(data.payload.meta.id);
					} catch (error) {
						log(items => [{ kind: 'error' as const, message: error.message }, ...items].slice(0, 50));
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
				case 'reviewedDraft': {
					const current = latest.current!;
					if (current.version === data.payload.version && current.history[current.index] === requested.current) {
						setState(recordEdit(current, data.payload.app));
						setInstruction('');
					} else {
						log(items => [{ kind: 'error' as const, message: '草稿已变更，未应用旧方案' }, ...items]);
					}
					setAI(undefined);
					requested.current = undefined;
					break;
				}
				case 'proposal': {
					// A cancellation may cross the final response in flight. Never show or
					// apply work for a cancelled request or a replaced document.
					const { version, proposalId } = data.payload;
					if (cancelling.current || version !== latest.current?.version || latest.current.history[latest.current.index] !== requested.current) {
						host.postMessage({ command: 'cancelProposal', payload: { version, proposalId } });
						setAI(undefined);
						requested.current = undefined;
						break;
					}
					setAI(undefined);
					setProposal(data.payload);
					log(items => [{ kind: 'ok' as const, message: '方案已生成，请确认修改' }, ...items].slice(0, 50));
					break;
				}
			}
		});
		host.postMessage({ command: 'ready' });
		return unsubscribe;
	}, []);

	function send(command: Action, data?: Record<string, string>) {
		if (command === 'configureAI') { setModelSettings(true); return; }
		if (command === 'openCode') { openFile('validation'); return; }
		if (command === 'showCode' || command === 'openSource') { openFile('design'); return; }
		if (command === 'preflight' || command === 'configureTarget' || command === 'deploy' || command === 'rollback') {
			setReport(undefined);
		}
		if (command === 'ai') {
			setScope(tab === 'data' && table ? { kind: 'table', tableId: table.id } : scopeRef.current ?? { kind: 'application' });
			setAI({ phase: 'editing' });
			return;
		}
		if (command === 'undo' || command === 'redo') {
			if (!state) { return; }
			const next = stepHistory(state, command);
			if (next !== 'host') {
				setState(next);
				return;
			}
			if (!host.desktop) { return; }
		}
		host.postMessage({ command, payload: { app: state?.history[state.index], version: state?.version, ...data } });
	}

	/** Route the iframe and the workbench through one shortcut handler. DOM constructors differ by document. */
	function shortcut(event: KeyboardEvent) {
		if (document.querySelector('dialog[open], [data-form-editor]')) { return; }
		if (event.key === 'F8' && !event.repeat && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
			&& tab === 'pages' && !template && !host.home && !preview && !busy) {
			event.preventDefault();
			toggleFocus();
			return;
		}
		if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) { return; }
		const key = event.key.toLowerCase();
		if (!template && !host.home && !preview && !busy && (key === 'k' || event.code === 'Backquote')) {
			event.preventDefault();
			if (key === 'k') { find(true); }
			else { showPanel(panel && !(layout.focused && tab === 'pages') ? undefined : host.desktop ? 'terminal' : 'output'); }
			return;
		}
		if ((event.target as Element | null)?.closest?.('.shell-viewport')) { return; }
		if (key !== 's' && key !== 'z' && key !== 'y') { return; }
		if (key !== 's' && (event.target as Element | null)?.closest?.('input,textarea,select,[contenteditable=true]')) { return; }
		event.preventDefault();
		event.stopPropagation();
		if (!template && !busy) {
			send(key === 's' ? 'save' : key === 'z' && !event.shiftKey ? 'undo' : 'redo');
		}
	}

	useLayoutEffect(() => {
		window.addEventListener('keydown', shortcut, true);
		return () => window.removeEventListener('keydown', shortcut, true);
	});

	if (!state) {
		return <div className="studio content stack">
			<p className={status?.kind}>{status?.message ?? '正在读取应用设计…'}</p>
			{host.desktop && status?.kind === 'error' && <ActionButton icon="home" onClick={() => send('showHome')}>返回应用与模板</ActionButton>}
		</div>;
	}
	const app = state.history[state.index];
	const dirty = currentDraft(state) !== null;
	const table = app.tables.find(item => item.id === selected) ?? app.tables[0];
	const update = (candidate: Application) => {
		// The source and all instances enter history together. If an edit would orphan an
		// instance or delete an occupied slot, keep the current document and report why.
		let next: Application;
		try {
			next = validateApplication(syncShared(app, candidate));
			checkLayerLocks(app, next, layout.locks);
		}
		catch (error) {
			log(items => [{ kind: 'error' as const, message: error.message }, ...items].slice(0, 50));
			return;
		}
		if (host.home) {
			host.postMessage({ command: 'createProject', payload: { app: next } });
			return;
		}
		setState(recordEdit(state, next));
	};
	const editor = { app, send, update };
	const currentTab = !table && (tab === 'flow' || tab === 'rules') ? 'data' : tab;
	const respond = (run?: boolean) => {
		const { version, proposalId } = proposal!;
		if (run === undefined) {
			requested.current = undefined;
			host.postMessage({ command: 'cancelProposal', payload: { version, proposalId } });
		} else {
			setAI({ phase: 'applying' });
			host.postMessage({ command: 'applyProposal', payload: { version, proposalId, app, run } });
		}
		setProposal(undefined);
	};

	const isPreview = currentTab === 'pages' && !!preview;
	const go = (index: Tab) => { setTab(index); setPreview(false); };
	const openModel = (id: string) => { select(id); go('data'); };
	const focused = currentTab === 'pages' && !!layout.focused;
	const visiblePanel = focused ? undefined : panel;
	const designing = !template && !host.home && !isPreview;
	function openResource(resource: Resource) {
		if (resource.tab === 'pages') { navigate(resource.id); }
		if (resource.tab === 'data') { select(resource.id); locateModel(value => value + 1); }
		go(resource.tab);
	}
	return <div className="studio workbench" data-ide={designing} data-graphite={graphite}>
		{!template && !host.home && <header className="top" inert={busy}>
			<Button variant="tool" size="tool" type="button" className="project" onClick={() => rename(app.name)} title="修改应用名称">
				<StudioMark />
				<strong>{app.name}</strong>{dirty && <span className="unsaved" title="有未保存的修改" />}
			</Button>
			{isPreview ? <strong>交互预览</strong> : <ActionButton icon="search" variant="ghost" title="快速打开" className="quick-open" onClick={() => find(true)}>
				<span>快速打开</span><kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</kbd>
			</ActionButton>}
			<div className="work-actions">
				{isPreview ? <>
					{table && <ActionButton icon="refresh" variant="ghost" onClick={() => confirmReset(true)}>
						{preview === 'samples' ? '从空数据开始' : '恢复示例数据'}
					</ActionButton>}
					<ActionButton icon="close" onClick={() => setPreview(false)}>退出预览</ActionButton>
				</> : <>
					{dirty && <ActionButton variant="ghost" title="查看未保存的变更" icon="history" onClick={() => showReview(true)} />}
					<ActionButton variant="ghost" title="撤销" icon="undo" onClick={() => send('undo')} />
					<ActionButton variant="ghost" title="重做" icon="redo" onClick={() => send('redo')} />
					{host.desktop ? <>
						<ActionButton variant="ghost" title="代码模式" icon="code" onClick={() => send('showCode')} />
						<ActionButton variant="ghost" title="保存设计" icon="save" onClick={() => send('save')}>保存</ActionButton>
						<ActionButton variant="ghost" icon="sparkle" onClick={() => send('ai')}>AI 开发</ActionButton>
					</> : <>
						<ActionButton variant="ghost" icon="new-file" onClick={() => host.postMessage({ command: 'new' })}>新建</ActionButton>
						<ActionButton variant="ghost" icon="folder-opened" onClick={() => send('importDesign')}>打开</ActionButton>
						<ActionButton icon="export" onClick={() => send('save')}>导出设计包</ActionButton>
					</>}
					<ActionButton icon="play" variant={host.desktop ? 'outline' : 'default'} disabled={!pageCount(app)} onClick={() => { setTab('pages'); setPreview('samples'); }}>预览</ActionButton>
					{host.desktop && <ActionButton icon="cloud-upload" variant="default" onClick={() => go('publish')}>发布</ActionButton>}
				</>}
			</div>
		</header>}
		<div className="desk">
			{designing && <nav aria-label="工作区" className="activity-rail" inert={busy}>{(Object.keys(tabs) as (keyof typeof tabs)[]).map(index =>
				<Button variant="ghost" key={index} title={!table && (index === 'rules' || index === 'flow') ? '请先在数据模型中创建表' : undefined} disabled={!table && (index === 'rules' || index === 'flow')} aria-current={currentTab === index ? 'page' : undefined} onClick={() => go(index)}>
					<Icon name={tabs[index].icon} />{tabs[index].label}
				</Button>
			)}</nav>}
			<div className="edit-area">
		<main inert={busy}>
			{currentTab === 'data' && <Model navigation={modelNavigation} app={app} update={update} table={table} select={select} openPage={id => { navigate(id); go('pages'); }} welcome={<>
				<Button variant="tool" size="tool" type="button" onClick={() => go('pages')}><Icon name="layout" /><h2>设计页面</h2><p>创建自由页面或网站</p></Button>
				{host.desktop && <Button variant="tool" size="tool" type="button" onClick={() => send('ai')}><Icon name="sparkle" /><h2>用 AI 创建</h2><p>描述业务，确认生成结果</p></Button>}
			</>} />}
			{currentTab === 'flow' && <Workflows {...editor} scopeRef={scopeRef} onAccess={() => go('access')} />}
			{currentTab === 'rules' && <Services {...editor} openModel={openModel} />}
			{currentTab === 'pages' && <PageWorkspace history={history} layout={layout} setLayout={setLayout} {...editor} openModel={openModel} scopeRef={scopeRef} shortcut={shortcut} base={state.app} layouts={layouts?.version === state.version ? layouts : undefined}
				template={template} showTemplate={showTemplate} route={route} navigate={navigate} preview={isPreview} emptyPreview={preview === 'empty'} exitPreview={() => setPreview(false)} />}
			{currentTab === 'publish' && <Delivery app={app} send={send} history={history} deployment={deployment} report={report} />}
			{currentTab === 'access' && <AccessPanel {...editor} />}
		</main>
				{!host.home && <div className="editor-row" hidden={!designing} inert={busy}>
					<Editors key={projectKey} app={app} route={route} table={table?.id} tab={currentTab} open={openResource}
						finding={finding} dismiss={() => find(false)} />
					{currentTab === 'pages' && <ActionButton variant="ghost" icon="workspace-presets" title="工作区布局" onClick={() => manage(true)}>工作区</ActionButton>}
					{currentTab === 'pages' && <ActionButton variant="ghost" icon={focused ? 'restore-dialog' : 'expand-dialog'}
						aria-pressed={focused} aria-keyshortcuts="F8" title={focused ? '恢复工作区 · F8' : '专注画布 · F8'}
						onClick={toggleFocus}>{focused ? '恢复工作区' : '专注画布'}<kbd>F8</kbd></ActionButton>}
				</div>}
				{!host.home && <Dock key={'dock' + projectKey} panel={panel} show={showPanel} layout={layout} setLayout={setLayout} history={history} hidden={!designing || focused} />}
			</div>
		</div>
		{!template && !host.home && <footer className="row status" role="status">
			{designing && <div className="panel-controls">
				<ActionButton variant="ghost" icon="issue-mark" aria-pressed={visiblePanel === 'issues'} onClick={() => showPanel(visiblePanel === 'issues' ? undefined : 'issues')}>问题 {history.filter(item => item.kind === 'error').length}</ActionButton>
				<ActionButton variant="ghost" icon="list-ordered" aria-pressed={visiblePanel === 'output'} onClick={() => showPanel(visiblePanel === 'output' ? undefined : 'output')}>输出</ActionButton>
				{host.desktop && <ActionButton variant="ghost" icon="terminal" aria-pressed={visiblePanel === 'terminal'} onClick={() => showPanel(visiblePanel === 'terminal' ? undefined : 'terminal')}>终端</ActionButton>}
			</div>}
			{layoutError && <span className="error" role="alert">{layoutError}</span>}
			{status ? <>
				<span className={status.kind}>{status.message}</span>
				{status.version && <code>{status.version}</code>}
				{status.url && <ActionButton icon="open-preview" variant="ghost" onClick={() => send('openUrl', { url: status.url! })}>{status.url}</ActionButton>}
				{status.details && <ActionButton icon="list-ordered" variant="ghost" onClick={() => showDetails(true)}>查看详情</ActionButton>}
			</> : <small>{app.site?.pages.length ?? 0} 个网站页面 · {app.pages.length} 个管理页 · {app.tables.length} 张表</small>}
			<span className="grow" />
			<small>{host.desktop ? (dirty ? '未保存' : '已保存') : (dirty ? '修改未导出' : '本地设计')}</small>
			<ActionButton title={graphite ? '浅色工作台' : '深色工作台'} variant="ghost" icon={graphite ? 'sun' : 'moon'} onClick={() => setLayout({ ...layout, graphite: !graphite })} />
		</footer>}
		{settings && <WorkspaceSettings layout={layout} apply={setLayout} close={() => manage(false)} error={layoutError} />}
		{resetPreview && <Dialog title={preview === 'samples' ? '从空数据开始预览？' : '恢复示例数据？'} confirm="重新预览"
			close={() => confirmReset(false)} onConfirm={() => {
				setPreview(preview === 'samples' ? 'empty' : 'samples');
				confirmReset(false);
			}}>
			<p>将清除本次预览中填写的记录和操作进度。工程设计和运行中的业务数据不受影响。</p>
		</Dialog>}
		{name !== undefined && <Dialog title="修改应用名称" confirm="确定" close={() => rename(undefined)} onConfirm={() => {
			update({ ...app, name });
			rename(undefined);
		}}><label>应用名称<Input required value={name} onChange={e => rename(e.target.value)} /></label></Dialog>}
		{modelSettings && <ModelSettings onClose={() => setModelSettings(false)} />}
		{file && <CodePanel app={app} file={file} close={() => openFile(undefined)} />}
		{editing && layouts?.forms && <FormEditor page={editing} design={{ app, forms: layouts.forms }} save={page => window.wiggly!.savePage(page, state.version)} close={() => editForm(undefined)} />}
		{target && <TargetDialog current={target} finish={value => { setTarget(undefined); window.wiggly!.respondTarget(value); }} />}
		{selection && <ChoosePage pages={selection} finish={pageId => {
			choose(undefined);
			if (pageId) { send('importPage', { pageId }); }
		}} />}
		{debug && <Dialog title={debug.message} confirm="停止调试" cancel="关闭调试" close={() => send('cancel')} onConfirm={() => send('cancel')}>
			<pre>{debug.details}</pre>
		</Dialog>}
		{!modelSettings && ai && ai.phase !== 'applying' && <InstructionDialog app={app} instruction={instruction} state={ai}
			scope={scope} focus={scopeRef.current} selectScope={setScope}
			edit={setInstruction} configure={() => send('configureAI')} submit={() => {
				requested.current = app;
				cancelling.current = false;
				setAI({ phase: 'generating' });
				host.postMessage({ command: 'ai', payload: { app, version: state.version, scope, instruction: instruction.trim() } });
			}} close={() => {
				if (ai.phase === 'editing') {
					setAI(undefined);
				} else if (ai.phase === 'generating') {
					cancelling.current = true;
					setAI({ phase: 'cancelling' });
					send('cancel');
				}
			}} />}
		{review && <Dialog expandable title="未保存的变更" confirm="返回设计" close={() => showReview(false)} onConfirm={() => showReview(false)}>
			<section className="ai-preview"><DesignChanges current={state.app} next={app} /></section>
		</Dialog>}
		{proposal && <ProposalPreview current={app} dirty={dirty} proposal={proposal} cancel={() => respond()} apply={respond} />}
		{details && <Dialog title={status.message} confirm="关闭" cancel="查看记录" close={() => { showDetails(false); setTab('publish'); }} onConfirm={() => showDetails(false)}>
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
