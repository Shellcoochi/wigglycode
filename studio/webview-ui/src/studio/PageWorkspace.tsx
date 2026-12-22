/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useState } from 'react';
import { customerApp, emptyApp, pageCount, tablePageId, type Application } from '../../../src/application';
import { materialize, type Forms } from '../../../src/forms';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import { blankSitePage, collectionBlock, portalTemplate } from '../../../src/site';
import { contentStudio, expenseApproval, salesBoard, storefront } from '../../../src/starters';
import { host } from './host';
import { Input } from '../components/ui/input';
import { Canvas } from './Canvas';
import { Pages, type BindingMode } from './Bindings';
import { ModelDialog } from './Model';
import { SiteInspector } from './SiteInspector';
import { ActionButton, Dialog, Icon, type Editor } from './controls';
import './workspace.css';

export interface Layouts { version: number; forms?: Forms; error?: string }
type Device = 'desktop' | 'tablet' | 'mobile';
const devices = {
	desktop: { title: '桌面', icon: 'window' }, tablet: { title: '平板', icon: 'layout-sidebar-left' },
	mobile: { title: '手机', icon: 'device-mobile' }
};
const sizes = { desktop: 1120, tablet: 768, mobile: 390 };

/** The tree reflects the same node IDs as the selected material in the live canvas. */
function Layers({ nodes, selected, pick }: { nodes: DesignerNode[]; selected?: string; pick: (id: string) => void }) {
	return <ul className="layer-list">{nodes.map(node => <li key={node.id}>
		<button onClick={() => pick(node.id)} aria-pressed={selected === node.id}>
			<Icon name={node.isContainer ? 'layers' : 'symbol-file'} />
			<span>{node.title || node.componentName}</span>
		</button>
		{!!node.children?.length && <Layers nodes={node.children} selected={selected} pick={pick} />}
	</li>)}</ul>;
}

function NewPage({ close, add, app, start }: {
	close: () => void; add: (page: PageSchema) => void; app: Application; start: (type: 'data' | 'import' | 'portal') => void;
}) {
	const [name, setName] = useState('');
	const [board, setBoard] = useState(false);
	const [source, setSource] = useState(app.tables[0]?.id);
	return <Dialog title="添加页面" confirm="创建页面" close={close} onConfirm={() => {
		const page = blankSitePage(name.trim());
		if (board) {
			const table = app.tables.find(item => item.id === source)!;
			page.components[0].children = [
				collectionBlock('metric', table), collectionBlock('board', table, table.activeFieldId ?? table.fields[0].id)
			];
		}
		add(page);
	}}>
		<label>页面名称<Input autoFocus required value={name} placeholder="例如 首页、产品中心、关于我们" onChange={e => setName(e.target.value)} /></label>
		<div className="row choice-list">
			<button type="button" aria-pressed={!board} onClick={() => setBoard(false)}><Icon name="browser" />自由页面</button>
			{!!app.tables.length && <button type="button" aria-pressed={board} onClick={() => setBoard(true)}><Icon name="dashboard" />数据看板</button>}
		</div>
		{board ? <label>数据来源<select value={source} onChange={event => setSource(event.target.value)}>
			{app.tables.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
		</select></label> : <small>自行组合标题、图片、按钮等区块，无需数据表。</small>}
		<div className="stack more-pages">
			{!app.site && <ActionButton icon="globe" onClick={() => start('portal')}>浏览门户网站模板</ActionButton>}
			<ActionButton icon="table" onClick={() => start('data')}>新建数据表、列表与表单</ActionButton>
			{host.desktop && <ActionButton icon="folder-opened" variant="ghost" onClick={() => start('import')}>从工程复制独立页面</ActionButton>}
		</div>
	</Dialog>;
}

interface Props extends Editor {
	template?: Application;
	showTemplate: (value?: Application) => void;
	base: Application;
	layouts?: Layouts;
	route: string;
	navigate: (id: string) => void;
	preview: boolean;
	exitPreview: () => void;
}

/** Page selection and viewport size are editor state. Neither is written to the published site. */
export function PageWorkspace({ app, update, send, base, layouts, template, showTemplate, route, navigate, preview, exitPreview }: Props) {
	const [device, setDevice] = useState<Device>('desktop');
	const [selected, pick] = useState<string>();
	const [dialog, show] = useState<'add' | 'data' | 'rename' | 'delete'>();
	const [name, rename] = useState('');
	const [mode, setMode] = useState<BindingMode>('columns');
	const [collapsed, collapse] = useState(false);
	const [templatePage, setTemplatePage] = useState('');
	const visible = template ?? app;
	const site = visible.site;
	const items = [
		...(site?.pages.map((page, index) => ({ id: page.meta.id, title: page.meta.name, icon: index === 0 ? 'home' : 'browser' })) ?? []),
		...visible.pages.map(page => ({ id: tablePageId(page.tableId), title: page.title, icon: 'table' }))
	];
	const current = items.find(item => item.id === (template ? templatePage : route)) ?? items[0];
	const page = site?.pages.find(item => item.meta.id === current?.id);
	const table = visible.tables.find(item => tablePageId(item.id) === current?.id);
	const expanded = preview || !!template;
	const index = page ? site!.pages.indexOf(page) : -1;
	const design = useMemo(() => {
		if (template) { return materialize(template); }
		if (!layouts?.forms) { return; }
		try { return materialize(visible, layouts.forms, base); }
		catch (error) { return { error: error.message as string }; }
	}, [visible, layouts, base, template]);
	useEffect(() => { pick(undefined); setMode('columns'); }, [current?.id]);
	useEffect(() => {
		const escape = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !document.querySelector('dialog[open]')) { leave(); }
		};
		window.addEventListener('keydown', escape);
		return () => window.removeEventListener('keydown', escape);
	});
	function leave() {
		if (template) { showTemplate(); }
		else if (preview) { exitPreview(); }
		else { pick(undefined); }
	}
	function add(next: PageSchema) {
		const website = app.site ?? { pages: [], accent: '#136e65', footer: '' };
		update({ ...app, site: { ...website, pages: [...website.pages, next] } });
		navigate(next.meta.id);
		show(undefined);
	}
	function move(offset: number) {
		const pages = [...site!.pages];
		pages.splice(index + offset, 0, ...pages.splice(index, 1));
		update({ ...app, site: { ...site!, pages } });
	}
	function openTemplate(starter: Application) {
		setTemplatePage('');
		show(undefined);
		showTemplate(starter);
	}
	function portal() {
		openTemplate({ ...emptyApp(), name: '山岚设计', site: portalTemplate() });
	}
	function useTemplate(starter: Application) {
		// Only the portal can be added to a populated project. Keep its existing policies and forms.
		const next = pageCount(app) ? { ...app, site: starter.site } : starter;
		update(next);
		navigate(starter.site?.pages[0].meta.id ?? tablePageId(starter.pages[0].tableId));
		showTemplate();
	}
	function start(type: 'import' | 'data' | 'portal') {
		if (type === 'import') { show(undefined); send('importPage'); }
		else if (type === 'portal') { portal(); }
		else { show('data'); }
	}
	const hidden = expanded || collapsed;
	return <div className="page-workspace" data-expanded={expanded} data-collapsed={hidden}>
		{!expanded && current && !collapsed && <div className="page-rail">
			<div className="row rail-heading"><h2 className="grow">页面</h2>
				<ActionButton icon="add" variant="ghost" title="添加页面" onClick={() => show('add')} />
			</div>
			<div className="page-links">{items.map(item => <button key={item.id} aria-current={item === current ? 'page' : undefined} onClick={() => navigate(item.id)}>
				<Icon name={item.icon} /><span>{item.title}</span>
			</button>)}</div>
			<button className="add-page" onClick={() => show('add')}><Icon name="add" />添加页面</button>
			{page && <div className="page-options">
				<ActionButton icon="edit" variant="ghost" title="重命名页面" onClick={() => { rename(page.meta.name); show('rename'); }} />
				<ActionButton icon="chevron-up" variant="ghost" title="上移页面" disabled={!index} onClick={() => move(-1)} />
				<ActionButton icon="chevron-down" variant="ghost" title="下移页面" disabled={index === site!.pages.length - 1} onClick={() => move(1)} />
				<ActionButton icon="trash" variant="ghost" title="删除页面" onClick={() => show('delete')} />
			</div>}
			{page && <div className="layer-tree"><h3>页面结构</h3>
				<Layers nodes={page.components[0].children ?? []} selected={selected} pick={pick} /></div>}
			{table && <div className="layer-tree"><h3>页面结构</h3>
				<div className="page-links">{([['columns', '数据列表', 'list-ordered'], ['filters', '筛选条件', 'search'], ['fields', '新增与编辑表单', 'note']] as const).map(([id, label, icon]) =>
					<button key={id} aria-current={mode === id ? 'page' : undefined} onClick={() => setMode(id)}><Icon name={icon} /><span>{label}</span></button>
				)}</div>
			</div>}
			<div className="rail-bottom">
				{host.desktop && <button onClick={() => send('showHome')}><Icon name="home" />应用与模板</button>}
				{!app.site && <button onClick={portal}><Icon name="globe" />门户网站模板</button>}
				<button onClick={() => send('importDesign')}><Icon name="folder-opened" />导入设计</button>
			</div>
		</div>}
		{current ? <div className="canvas-area">
			<div className="canvas-tools">
				<div className="row">
					{!expanded && <ActionButton icon="layout-sidebar-left" title={collapsed ? '展开页面栏' : '收起页面栏'} variant="ghost" onClick={() => collapse(!collapsed)} />}
					<strong>{template ? template.name + ' · 模板预览' : current.title}</strong>
				</div>
				<div className="devices">{(Object.keys(devices) as Device[]).map(id =>
					<ActionButton key={id} icon={devices[id].icon} title={devices[id].title} variant="ghost" aria-pressed={device === id} onClick={() => setDevice(id)} />
				)}</div>
				{template ? <div className="row">
					<ActionButton icon="close" variant="ghost" onClick={leave}>退出预览</ActionButton>
					<ActionButton icon="add" variant="default" onClick={() => useTemplate(template)}>{app.tables.length ? '添加到当前应用' : '使用模板'}</ActionButton>
				</div> : <small>{table ? '示例数据' : preview ? '交互预览' : '点击内容编辑'}</small>}
			</div>
			<div className="canvas-stage" data-device={device}>
				<div className="artboard" style={{ width: device === 'desktop' ? '100%' : sizes[device], maxWidth: '100%' }}>
					{!template && layouts?.error ? <p role="alert">{layouts.error}</p> : !design ? <p>正在加载页面…</p>
						: 'error' in design ? <p role="alert">{design.error}</p>
							: <Canvas {...design} viewport={sizes[device]} pageId={current.id} selectPage={template ? setTemplatePage : navigate} selectedId={selected}
								selectNode={pick} preview={expanded} form={!template && mode === 'fields'} closeForm={() => setMode('columns')} exitPreview={leave} />}
				</div>
			</div>
		</div> : <div className="work-start">
			<div className="row start-brand">
				<strong>WigglyCode</strong><div className="grow" />
				{host.home && new URLSearchParams(location.search).get('back') === '1' && <ActionButton icon="close" variant="ghost" onClick={() => host.postMessage({ command: 'closeHome' })}>返回设计</ActionButton>}
				{host.home ? <ActionButton icon="folder-opened" onClick={() => host.postMessage({ command: 'openProject' })}>打开应用</ActionButton>
					: <ActionButton icon="folder-opened" onClick={() => send('importDesign')}>导入设计包</ActionButton>}
			</div>
			<h1>今天想搭建什么？</h1>
			<p>先预览一个可操作的应用，或从空白开始。</p>
			<div className="row start-actions">
				<ActionButton icon="add" variant="default" onClick={() => host.home ? update(emptyApp()) : show('add')}>
					{host.home ? '新建空白应用' : '添加页面'}
				</ActionButton>
				{host.desktop && !host.home && <ActionButton icon="home" onClick={() => send('showHome')}>应用与模板</ActionButton>}
				{host.desktop && !host.home && <ActionButton icon="sparkle" onClick={() => send('ai')}>用 AI 创建</ActionButton>}
			</div>
			<div className="start-options">
				<button onClick={portal}><Icon name="globe" /><h2>门户网站</h2><small>首页、作品、关于</small></button>
				<button onClick={() => openTemplate(customerApp())}><Icon name="table" /><h2>客户管理</h2><small>业务表单和关联数据</small></button>
				<button onClick={() => openTemplate(contentStudio())}><Icon name="note" /><h2>内容管理</h2><small>保存即公开，编辑须登录</small></button>
				<button onClick={() => openTemplate(salesBoard())}><Icon name="dashboard" /><h2>销售看板</h2><small>指标、分组与订单，成员登录</small></button>
				<button onClick={() => openTemplate(expenseApproval())}><Icon name="layers" /><h2>费用报销</h2><small>申请、审批、退回与重提</small></button>
				<button onClick={() => openTemplate(storefront())}><Icon name="package" /><h2>购物商城</h2><small>商品、购物车与会员订单</small></button>
			</div>
		</div>}
		{!expanded && current && <div className="page-inspector">
			{page && <SiteInspector key={page.meta.id} app={app} page={page} update={update} selectedId={selected} select={pick} />}
			{table && <Pages key={table.id} app={app} update={update} send={send} table={table} mode={mode} setMode={setMode} />}
		</div>}
		{dialog === 'add' && <NewPage app={app} close={() => show(undefined)} add={add} start={start} />}
		{dialog === 'data' && <ModelDialog app={app} action={{ kind: 'create' }} close={() => show(undefined)}
			commit={(next, id) => { update(next); navigate(tablePageId(id!)); show(undefined); }} />}
		{dialog === 'rename' && page && <Dialog title="重命名页面" confirm="确定" close={() => show(undefined)}
			onConfirm={() => { const next = structuredClone(app); next.site!.pages[index].meta.name = name.trim(); update(next); show(undefined); }}>
			<label>页面名称<Input value={name} required onChange={e => rename(e.target.value)} /></label>
		</Dialog>}
		{dialog === 'delete' && page && <Dialog title="删除页面" confirm="删除" danger close={() => show(undefined)} onConfirm={() => {
			const next = structuredClone(app);
			next.site!.pages.splice(index, 1);
			if (!next.site!.pages.length) { delete next.site; }
			update(next); show(undefined);
		}}>从网站移除「{page.meta.name}」及其中的内容。</Dialog>}
	</div>;
}
