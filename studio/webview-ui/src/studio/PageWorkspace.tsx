/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { customerApp, emptyApp, pageCount, tablePageId, validateApplication, type Application } from '../../../src/application';
import type { DesignScope } from '../../../src/designScope';
import { materialize, type Forms } from '../../../src/forms';
import { applyPageOperations, findNode, findParentNodeId, type PageSchema } from '../../../src/pageModel';
import { recordLayout } from '../../../src/recordLayout';
import { pageFor, tableFor } from './RecordFields';
import { validateShared } from '../../../src/sharedComponents';
import { changeLayout, deviceAt, type Device } from '../../../src/pageLayout';
import { blankSitePage, cardPage, collectionBlock, portalTemplate } from '../../../src/site';
import { contentStudio, dataHub, expenseApproval, salesBoard, storefront, venueBooking } from '../../../src/starters';
import { host } from './host';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { GuideEditor, type Guide } from './Rulers';
import { Divider, DockBar, type DockPosition } from './Dock';
import { pageUsage } from './pageUsage';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Canvas, type CardOccurrence } from './Canvas';
import { PageBatch } from './PageBatch';
import { PageContents } from './PageContents';
import { BusinessBinding, BusinessLayout } from './BusinessBinding';
import { Pages, type BindingMode } from './Bindings';
import { FormBuilder } from './FormBuilder';
import { ModelDialog } from './Model';
import { SiteInspector } from './SiteInspector';
import { CardFields, initialCards } from './DataCards';
import { lockOwners, type LayerLocks } from './layerLocks';
import { Alignment } from './Alignment';
import { PageLayers } from './PageLayers';
import { PagePalette, pageEditing, type PageEditing } from './PagePalette';
import { PageDrag } from './pageMove';
import { ActionButton, Dialog, Icon, StudioMark, type Editor } from './controls';
import './workspace.css';

export interface Layouts { version: number; forms?: Forms; error?: string }
const devices = {
	desktop: { title: '桌面', icon: 'window' }, tablet: { title: '平板', icon: 'layout-sidebar-left' },
	mobile: { title: '手机', icon: 'device-mobile' }
};
const sizes = { desktop: 1120, tablet: 768, mobile: 390 };

type PageStart = 'form' | 'data' | 'import' | 'portal';

/** New pages share one root. Starting with data simply inserts editable components. */
function NewPage({ close, add, app, start, batch }: {
	batch: (site: NonNullable<Application['site']>) => void; close: () => void; add: (page: PageSchema) => void; app: Application; start: (type: PageStart) => void;
}) {
	const [name, setName] = useState('');
	const [bulk, setBulk] = useState(false);
	const [kind, setKind] = useState<'blank' | 'cards' | 'board'>('blank');
	const [source, setSource] = useState(() => app.tables.length ? initialCards(app, app.tables[0]) : undefined);
	if (bulk) { return <PageBatch app={app} save={batch} close={() => setBulk(false)} />; }
	return <Dialog title="添加页面" confirm="创建页面" close={close} disabled={kind === 'cards' && !source!.fields.length} onConfirm={() => {
		if (kind === 'cards') {
			add(cardPage(name.trim(), source!.table, source!.fields));
			return;
		}
		const page = blankSitePage(name.trim());
		if (kind === 'board') {
			const { table } = source!;
			page.components[0].children = [
				collectionBlock('metric', table), collectionBlock('chart', table, table.activeFieldId ?? table.fields[0].id)
			];
		}
		add(page);
	}}>
		<label>页面名称<Input autoFocus required value={name} placeholder="例如 首页、产品中心、关于我们" onChange={e => setName(e.target.value)} /></label>
		<div className="row choice-list">
			<Button variant="tool" size="tool" type="button" onClick={() => setBulk(true)}><Icon name="layers" />成组建页</Button>
			<Button variant="tool" size="tool" type="button" aria-pressed={kind === 'blank'} onClick={() => setKind('blank')}><Icon name="browser" />自由页面</Button>
			{source && <Button variant="tool" size="tool" type="button" aria-pressed={kind === 'cards'} onClick={() => setKind('cards')}><Icon name="layout" />数据卡片</Button>}
			{source && <Button variant="tool" size="tool" type="button" aria-pressed={kind === 'board'} onClick={() => setKind('board')}><Icon name="dashboard" />数据看板</Button>}
		</div>
		{kind !== 'blank' && source ? <label>数据来源<NativeSelect value={source.table.id}
			onChange={event => setSource(initialCards(app, app.tables[event.target.selectedIndex]))}>
			{app.tables.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
		</NativeSelect></label> : <small>自行组合标题、图片、按钮等区块，无需数据表。</small>}
		{kind === 'cards' && source && <CardFields source={source} change={setSource} />}
		{app.access && <small className="issue">新页面默认仅在设计中可见。请在「权限」中为角色开放页面和所用数据表的查看权限。</small>}
		<div className="stack more-pages">
			<ActionButton icon="form-builder" onClick={() => start('form')}>从表单开始</ActionButton>
			{!app.site && <ActionButton icon="globe" onClick={() => start('portal')}>浏览门户网站模板</ActionButton>}
			<ActionButton icon="table" onClick={() => start('data')}>新建数据表、列表与表单</ActionButton>
			{host.desktop && <ActionButton icon="folder-opened" variant="ghost" onClick={() => start('import')}>从工程复制独立页面</ActionButton>}
		</div>
	</Dialog>;
}

/** Session-only editor preferences survive switching modules without entering the design history. */
export interface CanvasLayout {
	tool?: string;
	/** Undefined fits the viewport to the available space. A fixed ratio can exceed 1. */
	zoom?: number;
	collapsed?: boolean;
	inspectorHidden?: boolean;
	focused?: boolean;
	locks?: LayerLocks;
	rulers?: boolean;
	guides?: Record<string, Guide[]>;
	railDock?: DockPosition;
	propsDock?: DockPosition;
	rail?: number;
	propsWidth?: number;
	viewports: Record<string, number>;
}

interface Props extends Editor {
	layout: CanvasLayout;
	setLayout: (layout: CanvasLayout) => void;
	openModel: (id: string) => void;
	scopeRef: { current?: DesignScope };
	template?: Application;
	showTemplate: (value?: Application) => void;
	base: Application;
	layouts?: Layouts;
	route: string;
	navigate: (id: string) => void;
	preview: boolean;
	emptyPreview: boolean;
	exitPreview: () => void;
	shortcut: (event: KeyboardEvent) => void;
}

/** Keep history bookmarks in the workbench. A released undo branch can be collected with its application. */
interface Bookmark {
	route: string;
	selection?: { pageId: string; id: string; additional?: string[]; column?: { id: string } };
	occurrence?: CardOccurrence;
}

const emptyGuides: Guide[] = [];
const zoomSteps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

/** Follow design ancestors, not DOM parents, so repeated rows only contribute a single item scope. */
function SelectionPath({ editing }: { editing: PageEditing }) {
	const { page, root, node, select, card, table } = editing;
	const path = [];
	for (let current = node; current && current !== root;) {
		const { id, title } = current;
		const list = current === card;
		path.unshift(<li key={id}>
			<Button variant="tool" size="tool" type="button" onClick={() => select(id)} aria-current={node === current ? 'location' : undefined}>
				{list ? table!.name + '列表' : title}
			</Button>
			{list && node !== card && <span>每项</span>}
		</li>);
		current = findNode(findParentNodeId(page.components, id)!, page.components);
	}
	const trail = useRef<HTMLOListElement>(null);
	useLayoutEffect(() => {
		const element = trail.current!;
		element.scrollLeft = element.scrollWidth;
	}, [node?.id]);
	return <ol ref={trail} className="selection-path" aria-label="选中位置">
		<li><Button variant="tool" size="tool" type="button" onClick={() => select()} aria-current={!node ? 'location' : undefined}>{page.meta.name}</Button></li>
		{path}
	</ol>;
}

/** Page selection and viewport size are editor state. Neither is written to the published site. */
export function PageWorkspace({ layout, setLayout, app, update, openModel, send, scopeRef, base, layouts, template, showTemplate, route, navigate, preview, emptyPreview, exitPreview, shortcut }: Props) {
	const { rail, propsWidth, viewports, tool = 'pages', zoom, focused = false } = layout;
	// Focus masks panel visibility. Restoring the workspace must respect individually closed panels.
	const collapsed = focused || !!layout.collapsed;
	const inspectorHidden = focused || !!layout.inspectorHidden;
	const [selection, setSelection] = useState<Bookmark['selection']>();
	const [occurrence, setOccurrence] = useState<CardOccurrence>();
	const bookmarks = useRef(new WeakMap<Application, Bookmark>());
	const [dialog, show] = useState<'add' | 'data' | 'form' | 'fields' | 'rename' | 'delete' | 'path' | 'contents' | 'business' | 'businessLayout'>();
	const [path, setPath] = useState('');
	const [inMenu, setInMenu] = useState(true);
	const [name, rename] = useState('');
	const [binding, setBinding] = useState<{ pageId: string; mode: BindingMode }>();
	const [templatePage, setTemplatePage] = useState('');
	// Role navigation must never change the page being edited. Keep one shared preview session.
	const [identity, setIdentity] = useState<{ roleId: string; pageId?: string }>();
	useEffect(() => {
		if (!preview) { setIdentity(undefined); }
	}, [preview]);
	const role = preview && !template ? app.access?.roles.find(item => item.id === identity?.roleId) : undefined;
	const visible = template ?? app;
	const site = visible.site;
	const [pageFilter, filterPages] = useState('');
	const [category, setCategory] = useState('all');
	function clearPageFilters() {
		filterPages('');
		setCategory('all');
	}
	const items = useMemo(() => [
		...pageUsage(visible).map(({ meta, tables }, index) => ({ id: meta.id, title: meta.name, group: meta.menuGroup, category: tables.length ? 'bound' : 'unbound', tables, icon: index === 0 ? 'home' : 'browser' })),
		...visible.pages.map(page => ({ id: tablePageId(page.tableId), title: page.title, group: '管理页', category: 'management', tables: [tableFor(visible, page.tableId)], icon: 'table' }))
	], [visible]);
	const categories = [
		{ value: 'all', label: '全部页面' },
		{ value: 'bound', label: '已接表' },
		{ value: 'unbound', label: '未接表' },
		{ value: 'management', label: '管理页' }
	].map(option => {
		const count = option.value === 'all' ? items.length : items.filter(item => item.category === option.value).length;
		return { ...option, label: option.label + ' ' + count };
	});
	const query = pageFilter.trim().toLowerCase();
	const matches = items.filter(item => items.length === 1 || (category === 'all' || item.category === category) &&
		(!query || [item.group, item.title, ...item.tables.flatMap(source => [source.name, source.id])].join(' ').toLowerCase().includes(query)));
	const current = items.find(item => item.id === (template ? templatePage : route)) ?? items[0];
	// Remember each artboard independently while switching modules. Never serialize editor geometry into the design.
	const viewKey = template ? 'template' : 'page/' + current?.id;
	const viewport = viewports[viewKey] ?? sizes.desktop;
	const setViewport = (width: number) => setLayout({ ...layout, viewports: { ...viewports, [viewKey]: width } });
	const device = deviceAt(viewport);
	const [guideEditor, editGuides] = useState(false);
	const guideKey = viewKey + '/' + device;
	const guides = {
		lines: layout.guides?.[guideKey] ?? emptyGuides,
		change: (lines: Guide[]) => setLayout({ ...layout, rulers: true, guides: { ...layout.guides, [guideKey]: lines } })
	};
	const [hand, setHand] = useState(false);
	const [renderedScale, setRenderedScale] = useState(1);
	const scale = zoom ?? renderedScale;
	const smaller = zoomSteps.findLast(step => step < scale);
	const larger = zoomSteps.find(step => step > scale);
	const setZoom = (zoom?: number) => setLayout({ ...layout, zoom });
	const [actor, setActor] = useState('');
	const actors = useMemo(() => role && role.id !== app.access?.publicRoleId ? app.access!.organizations
		.filter(org => org.roleIds.includes(role.id)).flatMap(org => ['甲', '乙'].map(person => ({
			id: JSON.stringify([org.id, role.id, person]), organization: org.id, role: role.id, name: org.name + ' · ' + person
		}))) : [], [app.access, role]);
	const viewer = actors.find(item => item.id === actor) ?? actors[0];
	const routes = role && new Set(role.grants.filter(grant => grant.actions.includes('view') &&
		(!grant.pageId.startsWith('table:') || grant.actions.includes('open'))).map(grant => grant.pageId));
	const viewing = routes ? items.find(item => item.id === (identity?.pageId ?? current.id) && routes.has(item.id)) ??
		items.find(item => routes.has(item.id)) : current;
	const mode = binding?.pageId === current?.id ? binding?.mode : undefined;
	const setMode = (mode?: BindingMode) => setBinding(mode ? { pageId: current.id, mode } : undefined);
	const page = site?.pages.find(item => item.meta.id === current?.id);
	const table = visible.tables.find(item => tablePageId(item.id) === current?.id);
	// A route owns its selection. The local page schema ID can coincide with a website page ID.
	const documentPage = useMemo(() => table ? recordLayout(pageFor(visible, table), table) : page, [visible, page, table]);
	const locked = useMemo(() => documentPage && current ? lockOwners(documentPage, layout.locks?.get(current.id) ?? []) : new Map<string, string>(),
		[documentPage, current?.id, layout.locks]);
	/** Nested locks stay independent. Only the owner can release an inherited lock. */
	function toggleLock(id: string) {
		const locks = new Map(layout.locks);
		const ids = locks.get(current.id) ?? [];
		const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
		if (next.length) { locks.set(current.id, next); } else { locks.delete(current.id); }
		setLayout({ ...layout, locks });
		pick(id);
	}
	const selected = selection && current?.id === selection.pageId && documentPage ? findNode(selection.id, documentPage.components)?.id : undefined;
	const drag = useMemo(() => new PageDrag(), [current?.id]);
	const search = useRef<HTMLInputElement>(null);
	const active = useRef<HTMLElement>(null);
	const inspector = useRef<HTMLDivElement>(null);
	// Don't move the property panel while the author is changing values on the same component.
	useLayoutEffect(() => {
		if (inspector.current && !selection?.column) {
			inspector.current.scrollTop = 0;
			inspector.current.querySelectorAll<HTMLElement>('.site-inspector > [role=tabpanel]').forEach(panel => { panel.scrollTop = 0; });
		}
	}, [selected, mode, selection?.column]);
	const editing = documentPage && !preview && !template ? pageEditing({ app, update }, documentPage, selected, pick, locate, table) : undefined;
	function openPalette() {
		setLayout({ ...layout, tool: 'components', focused: false, collapsed: false });
		requestAnimationFrame(() => search.current?.select());
	}
	/** Navigate and restore selection as a single interaction, even when the source lives on another page. */
	function locate(pageId: string, id: string) {
		navigate(pageId);
		setSelection({ pageId, id });
	}
	const additional = editing?.node ? selection?.additional?.filter(id => editing.parent.children!.some(item => item.id === id)) : undefined;
	const multiple = !!additional?.length;
	const lock = selected && (locked.get(selected) ?? additional?.map(id => locked.get(id)).find(Boolean));
	function pick(id?: string, field?: string, extend = false) {
		setMode();
		if (extend && editing?.node && id && editing.parent.children!.some(child => child.id === id)) {
			const ids = [editing.node.id, ...additional ?? []];
			const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
			setSelection(next.length ? { pageId: current.id, id: next[0], additional: next.slice(1) } : undefined);
			return;
		}
		setSelection(id ? { pageId: current.id, id, column: field ? { id: field } : undefined } : undefined);
	}
	const expanded = preview || !!template;
	const pageList = useRef<HTMLDivElement>(null);
	// Cross-workspace navigation can land far below the fold. Keep scrolling local to the page list.
	useLayoutEffect(() => {
		const list = pageList.current;
		const item = list?.querySelector<HTMLElement>('[aria-current="page"]');
		if (!list || !item) { return; }
		const bounds = list.getBoundingClientRect();
		const row = item.getBoundingClientRect();
		if (row.top < bounds.top) { list.scrollTop += row.top - bounds.top; }
		else if (row.bottom > bounds.bottom) { list.scrollTop += row.bottom - bounds.bottom; }
	}, [current?.id, collapsed, expanded, tool, pageFilter, category]);
	// The toolbar reads this only when opening the dialog. Selection changes never re-render the workbench.
	useLayoutEffect(() => {
		if (expanded) { return; }
		if (table) { scopeRef.current = { kind: 'table', tableId: table.id }; }
		if (page) {
			scopeRef.current = selected ? { kind: 'selection', pageId: page.meta.id, nodeId: selected }
				: { kind: 'page', pageId: page.meta.id };
		}
		return () => { scopeRef.current = undefined; };
	}, [expanded, page?.meta.id, selected, table?.id, scopeRef]);
	const index = page ? site!.pages.indexOf(page) : -1;
	const design = useMemo(() => {
		if (template) { return materialize(template); }
		if (!layouts?.forms) { return; }
		try { return materialize(visible, layouts.forms, base); }
		catch (error) { return { error: error.message as string }; }
	}, [visible, layouts, base, template]);
	// React cleans up the outgoing render before activating the incoming one. Restore only
	// previously visited snapshots, leaving a new edit's explicit selection in place.
	useLayoutEffect(() => {
		if (expanded || !current) { return; }
		const position = { route: current.id, selection, occurrence };
		return () => { bookmarks.current.set(app, position); };
	}, [app, current?.id, expanded, selection, occurrence]);
	useLayoutEffect(() => {
		const saved = bookmarks.current.get(app);
		if (!saved) { return; }
		navigate(saved.route);
		setSelection(saved.selection);
		setOccurrence(saved.occurrence);
	}, [app, navigate]);
	/** Toolbar commands and shortcuts use the same checks for slots, shared components and bound lists. */
	function editSelection(event: KeyboardEvent) {
		if (lock || multiple || hand || !editing || mode || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
			document.querySelector('dialog[open]') || (event.target as Element).closest?.('input,textarea,select,[contenteditable=true]')) { return; }
		const command = event.metaKey || event.ctrlKey;
		const action = command && event.key.toLowerCase() === 'd' ? editing.duplicate
			: !command && (event.key === 'Backspace' || event.key === 'Delete') ? editing.remove : undefined;
		if (action) {
			event.preventDefault();
			if (!event.repeat) { action(); }
		}
	}
	useEffect(() => {
		const keys = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) { leave(); }
			else { editSelection(event); }
		};
		window.addEventListener('keydown', keys);
		return () => window.removeEventListener('keydown', keys);
	});
	function leave() {
		if (drag.source) { drag.end(); }
		else if (template) { showTemplate(); }
		else if (preview) { exitPreview(); }
		else if (hand) { setHand(false); }
		else { pick(undefined); }
	}
	function add(next: PageSchema) {
		clearPageFilters();
		const website = app.site ?? { pages: [], accent: '#136e65', footer: '' };
		update({ ...app, site: { ...website, pages: [...website.pages, next] } });
		navigate(next.meta.id);
		const first = next.components[0].children?.[0];
		setSelection(first ? { pageId: next.meta.id, id: first.id } : undefined);
		show(undefined);
	}
	/** Both drop surfaces use the model's final index, after the old sibling has been removed. */
	function moveNode(id: string, parentId: string, index: number) {
		if (locked.has(id) || locked.has(parentId)) { return; }
		editing!.commit(applyPageOperations(editing!.page, [{ type: 'move', id, parentId, index }]));
		pick(id);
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
	function start(type: PageStart) {
		if (type === 'import') { show(undefined); send('importPage'); }
		else if (type === 'portal') { portal(); }
		else { show(type); }
	}
	const hidden = expanded || collapsed;
	const { railDock = 'left', propsDock = 'right' } = layout;
	// The two edge slots are exclusive. Dropping on the other panel exchanges sides.
	function dock(panel: 'railDock' | 'propsDock', position: DockPosition) {
		const other = panel === 'railDock' ? 'propsDock' : 'railDock';
		const occupied = panel === 'railDock' ? propsDock : railDock;
		const next = { ...layout, [panel]: position };
		if (position === occupied) { next[other] = position === 'left' ? 'right' : 'left'; }
		setLayout(next);
	}
	function placement(position: DockPosition) {
		return typeof position === 'string' ? { 'data-dock': position } : {
			'data-dock': 'float', style: { '--dock-x': position.x + 'px', '--dock-y': position.y + 'px' } as React.CSSProperties
		};
	}
	return <div className="page-workspace" data-expanded={expanded} data-collapsed={hidden} data-inspector-hidden={inspectorHidden}
		style={{ '--rail': rail && 'min(' + rail + 'px, 32vw)', '--props': propsWidth && 'min(' + propsWidth + 'px, 38vw)' } as React.CSSProperties}>
		{!expanded && current && <Tabs hidden={collapsed} {...placement(railDock)} className="page-sidebar" value={editing ? tool : 'pages'} onValueChange={tool => setLayout({ ...layout, tool })}>
			<DockBar title="资源栏" position={railDock} place={position => dock('railDock', position)} />
			<Divider name="调整资源栏宽度" side={railDock === 'right' ? 'right' : 'left'} reset={() => setLayout({ ...layout, rail: undefined })} change={delta => {
				const width = pageList.current!.closest<HTMLElement>('.page-sidebar')!.offsetWidth;
				setLayout({ ...layout, rail: Math.max(184, Math.min(window.innerWidth * .32, width + delta)) });
			}} />
			{/* Keep inactive tools mounted so switching preserves search and expanded layers. */}
			{editing && <TabsList aria-label="设计工具">
				<TabsTrigger value="pages"><Icon name="browser" />页面</TabsTrigger>
				<TabsTrigger value="layers"><Icon name="layers" />图层</TabsTrigger>
				<TabsTrigger value="components"><Icon name="package" />组件</TabsTrigger>
			</TabsList>}
			<TabsContent forceMount value="pages" className="page-rail">
				<div className="row rail-heading">
					{items.length > 1 ? <SelectSetter label="筛选页面类型" value={category} options={categories} onChange={setCategory} />
						: <h2 className="grow">全部页面</h2>}
					{site && <ActionButton variant="ghost" icon="table" title="逐页编辑" onClick={() => show('contents')} />}
					<ActionButton icon="add" variant="ghost" title="添加页面" onClick={() => show('add')} />
				</div>
				{items.length > 1 && <label className="palette-search"><Icon name="search" />
					<Input type="search" placeholder="页面、分组或数据表" aria-label="搜索页面、分组或数据表" value={pageFilter}
						onKeyDown={event => {
							if (event.key === 'Escape') { filterPages(''); }
							if (event.key === 'Enter' && matches.length === 1 && !event.nativeEvent.isComposing) { navigate(matches[0].id); }
						}} onChange={event => filterPages(event.target.value)} />
				</label>}
				{query && items.length > 1 && <small className="page-result-count" role="status">匹配 {matches.length} 个页面</small>}
				<div className="page-links" ref={pageList}>{matches.map((item, position) => {
					// Preserve the authored page order, including disjoint runs of the same menu group.
					const start = item.group && item.group !== matches[position - 1]?.group;
					const title = [item.group, item.title].filter(Boolean).join(' / ');
					return <Fragment key={item.id}>
						{start && <div className="page-group" title={item.group}><Icon name="folder-opened" /><span>{item.group}</span></div>}
						<Button variant="ghost" title={title} aria-label={title} data-grouped={!!item.group}
							aria-current={item === current ? 'page' : undefined} onClick={() => navigate(item.id)}>
							<Icon name={item.icon} /><span className="page-caption"><span>{item.title}</span></span>
						</Button>
					</Fragment>;
				})}
				{!matches.length && <ActionButton variant="ghost" icon="close" onClick={clearPageFilters}>清除筛选</ActionButton>}</div>
				{!matches.includes(current) && <ActionButton icon="locate" variant="ghost" title="返回当前页面" onClick={clearPageFilters}>
					<span>当前页 · {current.title}</span>
				</ActionButton>}
				<div className="page-options">
					<ActionButton icon="link" variant="ghost" title="设置页面路径" onClick={() => {
						const target = page?.meta ?? app.pages.find(item => item.tableId === table!.id)!;
						setPath(target.path ?? '');
						setInMenu(!page?.meta.hideNavigation);
						show('path');
					}} />
					{page && <>
						<ActionButton icon="edit" variant="ghost" title="重命名页面" onClick={() => { rename(page.meta.name); show('rename'); }} />
						<ActionButton icon="chevron-up" variant="ghost" title="上移页面" disabled={!index} onClick={() => move(-1)} />
						<ActionButton icon="chevron-down" variant="ghost" title="下移页面" disabled={index === site!.pages.length - 1} onClick={() => move(1)} />
						<ActionButton icon="trash" variant="ghost" title="删除页面" onClick={() => show('delete')} />
					</>}
				</div>
				{!!current.tables.length && <div className="page-sources" role="group" aria-label="当前页面使用的数据表">
					{current.tables.map(source => <ActionButton key={source.id} icon="database" variant="ghost"
						title={'定位数据表 · ' + source.name} onClick={() => openModel(source.id)}><span>数据表 · {source.name}</span><Icon name="chevron-right" /></ActionButton>)}
				</div>}
				{site && <div className="rail-data">
					<ActionButton icon="table" variant="ghost" onClick={() => show('business')}>绑定业务表</ActionButton>
					{app.tables.length > 0 && <ActionButton icon="layout" variant="ghost" onClick={() => show('businessLayout')}>业务页布局</ActionButton>}
				</div>}
			</TabsContent>
			{editing && <>
				<TabsContent forceMount value="layers" className="page-rail">
					<PageLayers locked={locked} toggleLock={toggleLock} additional={additional} drag={drag} key={current.id} page={editing.page} selected={selected} pick={pick} move={moveNode} />
				</TabsContent>
				<TabsContent forceMount value="components" className="component-rail">
					<PagePalette key={current.id} editing={editing} drag={drag} search={search} />
				</TabsContent>
			</>}
			<div className="rail-bottom">
				{host.desktop && <ActionButton variant="ghost" icon="home" onClick={() => send('showHome')}>应用与模板</ActionButton>}
				<ActionButton variant="ghost" icon="folder-opened" onClick={() => send('importDesign')}>导入设计</ActionButton>
			</div>
		</Tabs>}
		{current ? <div className="canvas-area">
			<div className="canvas-tools">
				<div className="row">
					{!expanded && !focused && <ActionButton icon="layout-sidebar-left" title={collapsed ? '展开页面栏' : '收起页面栏'} variant="ghost" onClick={() => setLayout({ ...layout, collapsed: !collapsed })} />}
					<strong>{template ? template.name + ' · 模板预览' : viewing?.title ?? '无可访问页面'}</strong>
				</div>
				<div className="viewport-controls">
					<div className="devices">{(Object.keys(devices) as Device[]).map(id =>
					<ActionButton key={id} icon={devices[id].icon} title={devices[id].title} variant="ghost" aria-pressed={device === id} onClick={() => setViewport(sizes[id])} />
					)}</div>
					<Input aria-label="画布宽度" type="range" min="320" max="1920" value={viewport} onChange={event => setViewport(event.target.valueAsNumber)} />
					<output>{viewport} px</output>
					{!expanded && <ActionButton variant="ghost" icon={zoom ? 'fit-artboard' : 'actual-size'}
						title={zoom ? '适应画布' : '按实际尺寸查看'} aria-pressed={!!zoom}
						onClick={() => setZoom(zoom ? undefined : 1)} />}
				</div>
				{template ? <div className="row">
					<ActionButton icon="close" variant="ghost" onClick={leave}>退出预览</ActionButton>
					<ActionButton icon="add" variant="default" onClick={() => useTemplate(template)}>{app.tables.length ? '添加到当前应用' : '使用模板'}</ActionButton>
				</div> : preview && app.access ? <div className="preview-role">
					<label><Icon name="person" /><NativeSelect aria-label="预览角色" value={role?.id ?? ''} onChange={event =>
						setIdentity({ roleId: event.target.value, pageId: viewing?.id })}>
						<option value="">全部操作</option>
						{app.access.roles.map(item => <option key={item.id} value={item.id}>
							{item.name}{item.id === app.access!.publicRoleId ? ' · 未登录' : ''}
						</option>)}
					</NativeSelect></label>
					{viewer && <NativeSelect aria-label="预览成员" value={viewer.id} onChange={event => setActor(event.target.value)}>
						{actors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
					</NativeSelect>}
					<small>{emptyPreview ? '临时数据' : '示例无归属'}{role && !viewer && role.id !== app.access.publicRoleId && ' · 未分配组织'}</small>
				</div> : <small>{preview ? emptyPreview ? '交互预览 · 临时数据' : '交互预览 · 示例数据' : hand ? '拖动画布 · Esc 退出' : editing?.card ? '编辑全部卡片' : '双击改字 · 拖动排版'}</small>}
				{!expanded && !focused && <ActionButton icon="layout-sidebar-right" variant="ghost" title={inspectorHidden ? '展开属性栏' : '收起属性栏'}
					onClick={() => setLayout({ ...layout, inspectorHidden: !inspectorHidden })} />}
			</div>
			<div className="canvas-plane"><div className="canvas-stage" data-device={device}>
				<div className="artboard" style={{ width: expanded || !zoom ? viewport : viewport * zoom, maxWidth: zoom && !expanded ? 'none' : '100%' }}>
					{!template && layouts?.error ? <p role="alert">{layouts.error}</p> : !design ? <p>正在加载页面…</p>
						: 'error' in design ? <p role="alert">{design.error}</p>
							: <Canvas {...design} locked={locked} additional={additional} guides={layout.rulers && !expanded ? guides : undefined} hand={hand && !expanded} onScale={setRenderedScale} drag={drag} shortcut={event => { shortcut(event); editSelection(event); }} viewport={viewport} pageId={viewing?.id ?? ''} role={role} actor={viewer}
								selectPage={template ? setTemplatePage : role ? pageId => setIdentity({ roleId: role.id, pageId }) : navigate} selectedId={selected}
								resize={editing?.node && !multiple && !lock ? style => editing.commit(changeLayout(editing.page, editing.node!.id, device, style)) : undefined}
								selectNode={pick} tools={{ openPalette, active, writeText: (id, children) => editing!.commit(
									applyPageOperations(editing!.page, [{ type: 'update', id, patch: { props: { children } } }])
								)} } occurrence={occurrence} setOccurrence={setOccurrence} documentPage={mode === 'fields' ? undefined : editing?.page} moveNode={editing ? moveNode : undefined}
								preview={expanded} emptyPreview={emptyPreview} form={!template && !role && mode === 'fields'} closeForm={() => setMode()} exitPreview={leave} />}
				</div>
			</div></div>
			{!expanded && <div className="canvas-status">
				{editing && <SelectionPath editing={editing} />}
				<div className="canvas-zoom" role="group" aria-label="画布显示比例">
					<ActionButton variant="ghost" icon="ruler" title={layout.rulers ? '隐藏标尺与参考线' : '显示标尺与参考线'}
						aria-pressed={!!layout.rulers} onClick={() => setLayout({ ...layout, rulers: !layout.rulers })} />
					<ActionButton variant="ghost" icon="guides" title="管理参考线" onClick={() => editGuides(true)} />
					{guideEditor && <GuideEditor tools={guides} close={() => editGuides(false)} />}
					<ActionButton variant="ghost" icon="hand" title={hand ? '退出平移 · Esc' : '平移画布'} aria-pressed={hand} onClick={() => setHand(!hand)} />
					<ActionButton variant="ghost" icon="minus" title="缩小画布" disabled={!smaller} onClick={() => setZoom(smaller)} />
					<NativeSelect aria-label="画布缩放" value={zoom ?? 'fit'} onChange={event =>
						setZoom(event.target.value === 'fit' ? undefined : Number(event.target.value))}>
						<option value="fit">{zoom ? '适应画布' : '适应 ' + Math.round(scale * 100) + '%'}</option>
						{zoomSteps.map(step => <option key={step} value={step}>{step * 100}%</option>)}
					</NativeSelect>
					<ActionButton variant="ghost" icon="add" title="放大画布" disabled={!larger} onClick={() => setZoom(larger)} />
				</div>
			</div>}
		</div> : <div className="work-start">
			<div className="row start-brand">
				{host.home && <><StudioMark /><strong>WigglyCode</strong><small>可视化开发平台</small></>}
				<div className="grow" />
				{host.desktop && !host.home && <ActionButton icon="sparkle" onClick={() => send('ai')}>用 AI 创建</ActionButton>}
				{host.home && new URLSearchParams(location.search).get('back') === '1' && <ActionButton icon="close" variant="ghost" onClick={() => host.postMessage({ command: 'closeHome' })}>返回设计</ActionButton>}
				{host.desktop && !host.home && <ActionButton icon="home" onClick={() => send('showHome')}>应用与模板</ActionButton>}
				{host.home ? <ActionButton icon="folder-opened" onClick={() => host.postMessage({ command: 'openProject' })}>打开应用</ActionButton>
					: <ActionButton icon="folder-opened" onClick={() => send('importDesign')}>导入设计包</ActionButton>}
			</div>
			<h1>从空白开始搭建</h1>
			<p>选择创建方式，或从下方的示例应用开始。</p>
			<div className="start-actions">
				<Button variant="tool" size="tool" type="button" title={host.home ? '新建空白应用' : '添加页面'} onClick={() => host.home ? add(blankSitePage('首页')) : show('add')}>
					<StartIllustration kind="page" />
					<strong>{host.home ? '新建空白应用' : '添加页面'}<Icon name="chevron-right" /></strong>
					<small>拖入组件，在空白画布上编排页面。</small>
				</Button>
				<Button variant="tool" size="tool" type="button" title="从表单开始" onClick={() => show('form')}>
					<StartIllustration kind="form" />
					<strong>从表单开始<Icon name="chevron-right" /></strong>
					<small>配置表单字段，自动生成数据表和管理列表。</small>
				</Button>
				<Button variant="tool" size="tool" type="button" title="从数据表开始" onClick={() => show('data')}>
					<StartIllustration kind="table" />
					<strong>从数据表开始<Icon name="chevron-right" /></strong>
					<small>建立表关系，将数据接入表单、列表或看板。</small>
				</Button>
			</div>
			<details className="start-examples">
				<summary>探索示例应用</summary>
				<div className="start-options">
					<Button variant="tool" size="tool" type="button" onClick={portal}><Icon name="globe" /><h2>门户网站</h2><small>首页、作品、关于</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(customerApp())}><Icon name="table" /><h2>客户管理</h2><small>业务表单和关联数据</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(dataHub())}><Icon name="refresh" /><h2>数据同步</h2><small>门店 CSV、线上 JSON 合并客户</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(contentStudio())}><Icon name="note" /><h2>内容管理</h2><small>草稿、审核、定时发布与版本历史</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(salesBoard())}><Icon name="dashboard" /><h2>销售看板</h2><small>指标、分组与订单，成员登录</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(expenseApproval())}><Icon name="layers" /><h2>费用报销</h2><small>申请、审批、退回与重提</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(venueBooking())}><Icon name="form-builder" /><h2>场地申请</h2><small>工号回填、主管审批与行政分配</small></Button>
					<Button variant="tool" size="tool" type="button" onClick={() => openTemplate(storefront())}><Icon name="package" /><h2>购物商城</h2><small>商品、购物车与会员订单</small></Button>
				</div>
			</details>
		</div>}
		{!expanded && current && <div className="page-inspector" {...placement(propsDock)} hidden={inspectorHidden} ref={inspector} key={current.id}>
			<DockBar title="属性栏" position={propsDock} place={position => dock('propsDock', position)} />
			<Divider name="调整属性栏宽度" side={propsDock === 'left' || typeof propsDock === 'object' ? 'left' : 'right'} reset={() => setLayout({ ...layout, propsWidth: undefined })} change={delta =>
				setLayout({ ...layout, propsWidth: Math.max(240, Math.min(window.innerWidth * .38, inspector.current!.offsetWidth + delta)) })} />
			{table && <div className="binding-tabs">
				<div className="choice-list" role="group" aria-label="编辑内容">
					<Button variant="tool" size="tool" type="button" aria-pressed={!mode} onClick={() => setMode()}>设计</Button>
					<Button variant="tool" size="tool" type="button" aria-pressed={mode === 'columns'} onClick={() => setMode('columns')}>列表</Button>
					<Button variant="tool" size="tool" type="button" aria-pressed={mode === 'filters'} onClick={() => setMode('filters')}>筛选</Button>
					<Button variant="tool" size="tool" type="button" aria-pressed={mode === 'fields'} title="新增与编辑表单" onClick={() => setMode('fields')}>表单</Button>
				</div>
			</div>}
			{table && mode ? <Pages key={table.id} app={app} update={update} send={send} table={table} mode={mode}
				editFields={() => show('fields')} /> : editing && lock ? <section className="locked-inspector">
				<Icon name="layer-locked" /><h3>{findNode(lock, editing.page.components)!.title} · 已锁定</h3>
				<small>本次工作区会话中，此图层及其子层不可编辑。</small>
				<ActionButton icon="layer-unlocked" onClick={() => toggleLock(lock)}>解除锁定</ActionButton>
				<ActionButton icon="close" variant="ghost" onClick={() => pick()}>取消选择</ActionButton>
			</section> : editing && multiple ? <Alignment key={JSON.stringify([selected, additional])} editing={editing} ids={additional} device={device} active={active} />
				: editing && <SiteInspector device={device} key={current.id}
				editing={editing} active={active} openPalette={openPalette} column={selected ? selection?.column : undefined} setMode={setMode} />}
		</div>}
		{dialog === 'businessLayout' && <BusinessLayout app={app} save={update} close={() => show(undefined)} />}
		{dialog === 'business' && <BusinessBinding app={app} current={page?.meta.id} save={update} close={() => show(undefined)} />}
		{dialog === 'contents' && <PageContents app={app} close={() => show(undefined)} save={update} />}
		{dialog === 'add' && <NewPage app={app} close={() => show(undefined)} add={add} start={start} batch={website => {
			const next = validateApplication({ ...app, site: website });
			update(next);
			clearPageFilters();
			navigate(website.pages[app.site?.pages.length ?? 0].meta.id);
			setSelection(undefined);
			show(undefined);
		}} />}
		{(dialog === 'form' || dialog === 'fields') && <FormBuilder app={app} table={dialog === 'fields' ? table : undefined}
			close={() => show(undefined)} commit={(next, id) => {
				const pageId = tablePageId(id);
				update(next);
				// Desktop navigates after the native directory picker succeeds. Cancellation keeps the form draft.
				if (host.home) { return; }
				clearPageFilters();
				setBinding({ pageId, mode: 'fields' });
				navigate(pageId);
				show(undefined);
			}} />}
		{dialog === 'data' && <ModelDialog app={app} action={{ kind: 'create' }} close={() => show(undefined)}
			commit={(next, id) => { update(next); clearPageFilters(); navigate(tablePageId(id!)); show(undefined); }} />}
		{dialog === 'path' && <Dialog title="设置页面路径" confirm="确定" close={() => show(undefined)} onConfirm={() => {
			const next = structuredClone(app);
			const target = page ? next.site!.pages[index].meta : next.pages.find(item => item.tableId === table!.id)!;
			if (path.trim()) { target.path = path.trim(); } else { delete target.path; }
			if (page) { next.site!.pages[index].meta.hideNavigation = !inMenu; }
			update(validateApplication(next));
			show(undefined);
		}}>
			<label>访问路径<Input autoFocus value={path} placeholder={current.id} onChange={event => setPath(event.target.value)} /></label>
			<small>发布地址以 #/{path.trim() || current.id} 结尾。清空可恢复默认路径。</small>
			{page && <label><Checkbox checked={inMenu} onCheckedChange={isChecked => setInMenu(isChecked)} />在网站导航中显示</label>}
			<small>访问权限由角色控制，修改路径不会改变授权。</small>
		</Dialog>}
		{dialog === 'rename' && page && <Dialog title="重命名页面" confirm="确定" close={() => show(undefined)}
			onConfirm={() => { const next = structuredClone(app); next.site!.pages[index].meta.name = name.trim(); update(next); show(undefined); }}>
			<label>页面名称<Input value={name} required onChange={e => rename(e.target.value)} /></label>
		</Dialog>}
		{dialog === 'delete' && page && <Dialog title="删除页面" confirm="删除" danger close={() => show(undefined)} onConfirm={() => {
			const next = structuredClone(app);
			next.site!.pages.splice(index, 1);
			validateShared(next.site!.pages);
			if (!next.site!.pages.length) { delete next.site; }
			update(next); show(undefined);
		}}>从网站移除「{page.meta.name}」及其中的内容。</Dialog>}
	</div>;
}

/** Small wireframes preview the three distinct editor entry points without loading application data. */
function StartIllustration({ kind }: { kind: 'page' | 'form' | 'table' }) {
	return <span className="start-illustration" data-kind={kind} aria-hidden="true">
		<svg viewBox="0 0 148 86" fill="none" stroke="currentColor">
			<rect x="5" y="5" width="138" height="76" rx="6" fill="var(--background)" />
			<path d="M5 19h138" opacity=".45" />
			<path d="M13 12h1m5 0h1m5 0h1" strokeWidth="3" strokeLinecap="round" />
			{kind === 'page' && <>
				<path d="M35 19v62M12 30h15m-15 8h12m-12 8h14" opacity=".55" />
				<rect x="44" y="28" width="89" height="29" rx="2" fill="currentColor" fillOpacity=".15" />
				<path d="M51 48l12-10 10 7 16-12 13 10" />
				<path d="M45 68h26m5 0h26m5 0h26" strokeWidth="9" opacity=".35" />
			</>}
			{kind === 'form' && <>
				<path d="M22 32h22m-22 16h16" strokeWidth="3" opacity=".7" />
				<rect x="53" y="27" width="72" height="10" rx="2" />
				<rect x="53" y="43" width="72" height="10" rx="2" opacity=".5" />
				<rect x="94" y="62" width="31" height="9" rx="2" fill="currentColor" />
			</>}
			{kind === 'table' && <>
				<path d="M5 27h138" strokeWidth="15" opacity=".18" />
				<path d="M5 35h138M5 50h138M5 65h138M22 19v62M69 19v62M103 19v62" opacity=".48" />
				<path d="M30 27h24m24 0h16m17 0h16" strokeWidth="3" />
				<rect x="69" y="50" width="34" height="15" fill="currentColor" fillOpacity=".2" />
			</>}
		</svg>
	</span>;
}
