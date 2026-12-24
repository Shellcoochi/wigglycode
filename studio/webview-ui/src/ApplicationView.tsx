/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { toast } from 'sonner';
import type { AccessAction } from '../../src/access';
import { pageDocuments, tablePageId, visitPage, type Application, type AppPage, type Table } from '../../src/application';
import { deviceAt, layoutTree, type Device } from '../../src/pageLayout';
import type { PageSchema } from '../../src/pageModel';
import { recordLayout } from '../../src/recordLayout';
import type { Account } from './applicationClient';
import { availableTransitions, editableRecord, previewRecords, requiresOwnership, useQuery, type HistoryEntry, type Records, type RecordTask as Task } from './applicationRecords';
import { SiteShell } from './SiteShell';
import { CollectionContext, collectionComponents, collectionQueries, type CollectionSource } from './Collections';
import { Issue, ListScope } from './RecordParts';
import { Button } from './components/ui/button';
import { Toaster } from './components/ui/sonner';
import { RecordForm } from './RecordForm';
import { PublicationPanel } from './PublicationPanel';
import { editorial, type Decision } from './publication';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import { ProductAction, ShoppingSession } from './Shop';
import { ActionButton, Icon } from './studio/controls';
import { caption, captionFields, dateFormat, fieldFor, pageFor, tableFor, valueOf, type Choices, type Row, type Value } from './studio/RecordFields';

type Design = { app: Application; forms: Record<string, PageSchema> };

interface Navigation {
	pageId: string;
	selectPage: (id: string) => void;
}

/** The designer supplies capabilities without inventing a signed-in member or a token. */
type Viewer = Account | { grants: Account['grants']; member: true };

interface Preview extends Navigation {
	identity?: { source: Application; id: string; actor?: import('./applicationRecords').PreviewActor; account: Viewer };
	viewport?: number;
	mode: 'design' | 'preview' | 'empty';
	form?: boolean;
	closeForm?: () => void;
}

interface DataView {
	records: Records;
	preview?: Preview;
}

const AccountContext = createContext<Viewer | undefined>(undefined);

/** Both a selected preview role and a signed-in account need an explicit grant. */
function can(account: Viewer | undefined, table: Table, action: AccessAction) {
	return !account || account.grants.some(grant => grant.pageId === tablePageId(table.id) && grant.actions.includes(action));
}

/** Checkout lives inside a storefront. Only search pages available to the current account. */
function hasStorefront(app: Application, table: Table) {
	for (const { document } of pageDocuments(app)) {
		let found = false;
		visitPage(document.components[0], node => {
			if (node.props?.['data-view'] === 'shop' && node.props['data-collection'] === table.id) { found = true; }
		});
		if (found) { return true; }
	}
	return false;
}

function referencedTables(table: Table) {
	return new Set(table.fields.flatMap(field => field.reference ? [field.reference] : []));
}

async function choicesFor(records: Records, app: Application, signal: AbortSignal, keys: ReadonlySet<string>): Promise<Choices> {
	return Object.fromEntries(await Promise.all([...keys].map(async id => {
		const table = tableFor(app, id);
		const fields = new Set(captionFields(app, table));
		if (table.activeFieldId) { fields.add(table.activeFieldId); }
		return [id, await records.list(table, '', signal, [...fields])] as const;
	})));
}

interface TaskProps extends Design, DataView {
	task: Task;
	open: (task: Task) => void;
	close: (saved?: Row) => void;
	refresh: () => void;
	revision: number;
}

/** Audit values have already been projected by the member's current field permissions. */
function Timeline({ app, table, entries, choices }: { app: Application; table: Table; entries: HistoryEntry[]; choices: Choices }) {
	return <section className="timeline">
		<h3>流转记录</h3>
		{!entries.length && <p className="muted">暂无流转记录</p>}
		<ol>{entries.map(entry => <li key={entry.id}>
			<strong>{entry.action}</strong>　{entry.from} → {entry.to}
			{entry.changes && <dl>{Object.keys(entry.changes).map(id => {
				const field = fieldFor(table, id);
				return <div key={id}><dt>{field.label}</dt><dd>{valueOf(app, table, field, entry.changes!, choices)}</dd></div>;
			})}</dl>}
			<small>{[entry.member, entry.organization, entry.role].filter(Boolean).join(' · ')}
				<time dateTime={entry.createdAt}>{dateFormat.format(new Date(entry.createdAt))}</time>
			</small>
		</li>)}</ol>
	</section>;
}

function RecordDialog({ app, forms, records, task, open, close, refresh, revision }: TaskProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const account = useContext(AccountContext);
	const table = tableFor(app, task.table.id);
	const { action } = task;
	const page = pageFor(app, table);
	const [busy, setBusy] = useState(false);
	const [issue, setIssue] = useState<string>();
	const [transitionId, choose] = useState(action === 'detail' ? task.transitionId : undefined);
	const [version, selectVersion] = useState<number>();
	const title = action === 'detail' ? table.name + '详情' :
		({ create: '新增', update: '编辑', disable: '停用', enable: '重新启用' })[action] + table.name;
	const { data, error } = useQuery(useCallback(async signal => {
		const links = task.action === 'detail' ? app.tables.filter(child => !('summaryOnly' in child && child.summaryOnly) && can(account, child, 'view')).flatMap(child => child.fields
			.filter(field => field.reference === table.id)
			.map(async field => ({ child, field, rows: await records.list(child, field.id + '=' + task.id, signal, captionFields(app, child)) }))) : [];
		const editions = (task.action === 'detail' || task.action === 'update') && editorial(table) && !records.reading
			? records.versions(table, task.id, signal, version) : undefined;
		const [record, choices, related, history, actions, publication, assignment] = await Promise.all([
			task.action === 'create' || editions ? undefined : records.detail(table, task.id, signal),
			choicesFor(records, app, signal, referencedTables(table)), Promise.all(links),
			task.action === 'detail' && table.workflow && (!account || 'member' in account)
				? records.history(table, task.id, signal) : undefined,
			task.action === 'detail' && account && 'member' in account && table.workflow?.transitions.some(requiresOwnership)
				? records.actions(table, task.id, signal) : undefined,
			editions,
			task.action === 'detail' && account && 'member' in account && table.workflow?.transitions.some(step => step.assignment)
				? records.assignment(table, task.id, signal) : undefined
		]);
		return { row: publication?.record ?? record, choices, related, history, actions, publication, assignment };
	}, [app, task, table, records, account, revision, version]));
	/** Keep the editor on this article, including after a rejection or a stale review. */
	async function decide(input: Decision) {
		setBusy(true);
		setIssue(undefined);
		try {
			await records.decide(table, data!.row!.id, input);
			selectVersion(undefined);
			refresh();
		} catch (error) { setIssue(error.message); }
		finally { setBusy(false); }
	}
	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	const row = data?.row;
	const pendingOnly = account?.grants.find(grant => grant.pageId === tablePageId(table.id))?.pendingOnly;
	// Resolve the action from the freshly loaded detail. Its state can differ from the list.
	const steps = row && data.history ? availableTransitions(table, row, data.actions) : [];
	const selected = steps.find(step => step.id === transitionId);
	async function save(record?: Record<string, Value>) {
		setBusy(true);
		setIssue(undefined);
		try {
			if (task.action === 'detail') {
				await records.transition(table, task.id, selected!.id, selected!.fields?.length ? record : undefined);
				choose(undefined);
				refresh();
				if (pendingOnly) { close(); }
				toast.success('已' + selected!.name);
			} else {
				const saved = await records.write(task, data?.publication ? { ...record, $version: data.publication.version } : record);
				close(saved);
				toast.success(action === 'enable' ? '已重新启用' + table.name : action === 'disable' ? '已停用' + table.name : table.form?.success?.message || '已保存' + table.name);
			}
		} catch (error) {
			setIssue(error.message);
		} finally {
			setBusy(false);
		}
	}

	return <dialog ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) { close(); } }}>
		<header><h2>{title}</h2><ActionButton icon="close" variant="ghost" title="关闭" disabled={busy} onClick={() => close()} /></header>
		<div className="dialog-body">
			{!data && !error && <p className="muted">正在加载…</p>}
			{data && (action === 'create' || action === 'update') &&
				<RecordForm app={app} records={records} forms={forms} table={table} choices={data.choices} editing={action === 'update'}
					initial={task.action === 'create' ? task.initial : row} busy={busy} submit={save} />}
			{data && row && action === 'detail' && <fieldset disabled={busy}>
				<div className="identity"><h3>{caption(app, table, row)}</h3>
					{!selected && !(records.reading && editorial(table)) && (!data.publication || data.publication.version === data.publication.entries[0].version &&
						data.publication.entries[0].status !== 'pending') && page.fields.length > 0 && editableRecord(table, row) && can(account, table, 'update') &&
						<ActionButton icon="edit" onClick={() => open({ action: 'update', table, id: row.id })}>编辑</ActionButton>}
				</div>
				{data.publication && <PublicationPanel data={data.publication} decide={decide}
					select={value => { setIssue(undefined); selectVersion(value); }} />}
				{data.assignment && <form className="stack" onSubmit={async event => {
					event.preventDefault();
					const name = String(new FormData(event.currentTarget).get('handler'));
					setBusy(true);
					try {
						const assigned = await records.assign(table, row.id, data.assignment!, name);
						if (pendingOnly && !assigned.mine) { close(); }
						setIssue(undefined);
						refresh();
					} catch (error) { setIssue(error.message); }
					finally { setBusy(false); }
				}}>
					<strong>办理人　{data.assignment.name ?? '待领取'}</strong>
					{(!data.assignment.name || data.assignment.mine) && <>
						<label>同组织同角色成员<input name="handler" required={data.assignment.mine} placeholder={data.assignment.mine ? '填写转交成员名称' : '留空由本人领取'} /></label>
						<Button type="submit">{data.assignment.mine ? '转交' : '领取或指派'}</Button>
					</>}
				</form>}
				{steps.length > 0 && <div className="flow-actions">
					{selected ? <RecordForm key={selected.id} app={app} table={table} forms={forms} records={records}
						choices={data.choices} editing initial={row} busy={busy} submit={save}
						transition={{ step: selected, cancel: () => { choose(undefined); setIssue(undefined); } }} /> : steps.map(step =>
						<Button size="sm" key={step.id} onClick={() => choose(step.id)}>{step.name}</Button>)}
				</div>}
				<Issue page={page} error={issue} />
				<dl>{[...table.fields, fieldFor(table, 'createdAt')].map(field =>
					<div key={field.id} className={field.multiline ? 'paragraph' : undefined}>
						<dt>{field.label}</dt><dd>{valueOf(app, table, field, row, data.choices)}</dd>
					</div>
				)}</dl>
				{table.catalog && hasStorefront(app, table) && <ProductAction table={table} row={row} action="cart">加入购物车</ProductAction>}
				{data.history && <Timeline entries={data.history} app={app} table={table} choices={data.choices} />}
				{data.related.map(({ child, field, rows }) => <section className="related" key={child.id + '.' + field.id}>
					<header><h3>{child.name} <small>{rows.length}</small></h3>
						{can(account, child, 'create') && pageFor(app, child).fields.includes(field.id) && <ActionButton icon="add" onClick={() => open({ action: 'create', table: child, initial: { [field.id]: row.id } })}>
							新增{child.name}
						</ActionButton>}
					</header>
					{rows.length === 0 && <p className="muted">暂无{child.name}</p>}
					{rows.map(linked => <button key={linked.id} onClick={() => open({ action: 'detail', table: child, id: linked.id })}>
						<span>{caption(app, child, linked)}</span><small>{dateFormat.format(new Date(linked.createdAt))}</small>
					</button>)}
				</section>)}
			</fieldset>}
			{row && (action === 'disable' || action === 'enable') && <>
				<p>确认{action === 'enable' ? '重新启用' : '停用'}「{caption(app, table, row)}」吗？已有记录将保留。</p>
				<footer><Button variant="outline" onClick={() => close()} disabled={busy}>取消</Button>
					<Button variant="destructive" onClick={() => save()} disabled={busy}>确认{action === 'enable' ? '重新启用' : '停用'}</Button></footer>
			</>}
			<Issue page={page} error={action === 'detail' ? error : issue ?? error} />
		</div>
		<Toaster position="top-center" />
	</dialog>;
}

/** Refresh all blocks in a composition together. Only a standalone list can opt out of auto-refresh. */
function useRecordDialogs({ app, forms, records, preview }: Design & DataView, table?: Table, entry?: Table) {
	const [revision, setRevision] = useState(0);
	// Initialize only when the page mounts. Refreshing a list or closing the form must not reopen it.
	const [stack, setStack] = useState<Task[]>(() => {
		const initial = preview?.form ? table : entry;
		return initial ? [{ table: initial, action: 'create' }] : [];
	});
	const current = stack.at(-1);
	const open = (task: Task) => setStack(items => [...items, task]);
	const refresh = () => setRevision(value => value + 1);
	const dialogs = current ? <RecordDialog key={stack.length} records={records} task={current} app={app} forms={forms}
		open={open} refresh={refresh} revision={revision} close={saved => {
		if (saved && (!table || pageFor(app, current.table).refresh)) { refresh(); }
		// Replace the finished task instead of stacking forms on each repeated submission.
		const success = saved && (current.action === 'create' || current.action === 'update') && current.table.form?.success;
		if (saved && success && success.action === 'detail') {
			setStack(items => {
				const previous = items.at(-2);
				const replace = previous?.action === 'detail' && previous.table === current.table && previous.id === saved.id;
				return [...items.slice(0, replace ? -2 : -1), { table: current.table, action: 'detail', id: saved.id }];
			});
		} else if (success && success.action === 'again' && current.action === 'create') {
			setStack(items => [...items.slice(0, -1), { ...current }]);
		} else {
			setStack(items => items.slice(0, -1));
			if (preview?.form && stack.length === 1) { preview.closeForm?.(); }
		}
	}} /> : <Toaster position="top-center" />;
	return { dialogs, open, refresh, revision };
}

type ViewProps = Design & (
	| { preview: Preview; navigation?: never; records?: never; account?: never; login?: never; logout?: never }
	| { preview?: never; navigation: Navigation; records: Records; account?: Account; login: () => void; logout: () => void }
);

/** Resolve a target inside this page only. Snap distances follow the actual responsive item widths. */
function sectionAction(root: HTMLElement, button: HTMLButtonElement) {
	const action = button.dataset.sectionAction!;
	const separator = action.indexOf(':');
	const mode = action.slice(0, separator);
	const target = root.querySelector<HTMLElement>('[data-renderer-id="' + CSS.escape(action.slice(separator + 1)) + '"]');
	if (!target) { return; }
	if (mode === 'jump') { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
	if (mode === 'toggle') {
		// Both a visible desktop panel and a hidden drawer can be the initial state.
		const open = target.ownerDocument.defaultView!.getComputedStyle(target).display === 'none';
		if (target.hasAttribute('data-expanded') || target.hasAttribute('data-collapsed')) {
			target.removeAttribute('data-expanded');
			target.removeAttribute('data-collapsed');
		} else {
			target.setAttribute(open ? 'data-expanded' : 'data-collapsed', '');
		}
		root.querySelectorAll<HTMLButtonElement>('button[data-section-action]').forEach(control => {
			if (control.dataset.sectionAction === action) { control.setAttribute('aria-expanded', String(open)); }
		});
		return;
	}
	const [first, second] = target.children;
	if (!second) { return; }
	const step = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
	const limit = target.scrollWidth - target.clientWidth;
	// When the full row fits, cycle its visual order without moving React-owned DOM nodes.
	if (limit === 0 && step !== 0) {
		const items = Array.from(target.children) as HTMLElement[];
		const shift = mode === 'next' ? -1 : 1;
		for (const [index, item] of items.entries()) {
			const order = item.style.order ? Number(item.style.order) : index;
			item.style.order = String((order + shift + items.length) % items.length);
		}
		return;
	}
	const left = mode === 'next' ? target.scrollLeft >= limit - 1 ? 0 : target.scrollLeft + step
		: target.scrollLeft <= 1 ? limit : target.scrollLeft - step;
	target.scrollTo({ left, behavior: 'smooth' });
}

/** Share one material tree, navigation and dialog stack between record pages and site pages. */
function PageContent({ target, selectPage, app, forms, records, preview, samples }: Design & DataView &
	{ target: AppPage | PageSchema; samples?: Choices } & Pick<Navigation, 'selectPage'>) {
	const account = useContext(AccountContext);
	const viewport = preview?.viewport;
	const binding = 'tableId' in target ? target : undefined;
	const table = binding && tableFor(app, binding.tableId);
	const page = useMemo(() => 'tableId' in target ? recordLayout(target, table!) : target, [target, table]);
	// The editor supplies its logical viewport. A published site follows its own browser window.
	const [device, setDevice] = useState<Device>('desktop');
	useLayoutEffect(() => {
		if (viewport !== undefined) { return; }
		const resize = () => setDevice(deviceAt(window.innerWidth));
		resize();
		window.addEventListener('resize', resize);
		return () => window.removeEventListener('resize', resize);
	}, [viewport]);
	const active = viewport === undefined ? device : deviceAt(viewport);
	// A desktop collapse must not invert the first tap after switching to a mobile drawer.
	const content = useRef<HTMLElement>(null);
	useLayoutEffect(() => {
		content.current!.querySelectorAll('[data-renderer-id][data-expanded], [data-renderer-id][data-collapsed]').forEach(panel => {
			panel.removeAttribute('data-expanded');
			panel.removeAttribute('data-collapsed');
		});
		content.current!.querySelectorAll('button[data-section-action^="toggle:"]').forEach(button => button.removeAttribute('aria-expanded'));
	}, [active, page.meta.id]);
	const components = useMemo(() => layoutTree(page.components, active), [page, active]);
	const bindings = useMemo(() => getBindingContext(page), [page]);
	const tables = useMemo(() => collectionQueries(app, page, binding), [app, page, binding]);
	const entryId = page.components[0].children?.find(node => !node.shared && node.props?.['data-open-on-entry'] &&
		node.props['data-create'])?.props!['data-create'];
	const entry = typeof entryId === 'string' && preview?.mode !== 'design' && !samples ? tableFor(app, entryId) : undefined;
	const { dialogs, open, refresh, revision } = useRecordDialogs({ app, forms, records, preview }, table,
		entry && can(account, entry, 'create') ? entry : undefined);
	const snapshot = useMemo(() => samples && ({
		rows: samples, totals: Object.fromEntries([...tables.counts].map(id => [id, samples[id].length]))
	}), [samples, tables]);
	const { data, error } = useQuery(useCallback(async signal => {
		const [rows, totals] = await Promise.all([
			Promise.all([...tables.rows].map(async ([id, fields]) => {
				const load = tables.cardLoaders.get(id);
				const rows = load ? await load(records, signal) : await records.list(tableFor(app, id), '', signal, [...fields]);
				return [id, rows] as const;
			})),
			Promise.all([...tables.counts].map(async id => [id, await records.count(tableFor(app, id), signal)] as const))
		]);
		return { rows: Object.fromEntries(rows), totals: Object.fromEntries(totals) };
	}, [app, records, tables, revision]), snapshot);
	const source: CollectionSource = {
		app, open, records, samples, revision, data: data?.rows, totals: data?.totals, preview: !!preview, signedIn: !!account,
		cardLoaders: samples ? undefined : tables.cardLoaders, error, refresh,
		allowed: (target, action) => can(account, target, action) && (action !== 'update' ||
			pageFor(app, target).fields.length > 0 && (!!samples || !editorial(target)))
	};
	const tree = <SafeRenderer schema={components} components={collectionComponents} {...bindings} />;
	return <main ref={content} className={binding ? 'site-content record-content' : 'site-content'} onClick={event => {
		// Canvas clicks come from another Window, so a parent-realm instanceof check would fail.
		const target = (event.target as Element).closest<HTMLButtonElement>('button[data-page],button[data-section-action]');
		if (preview?.mode !== 'design' && target?.dataset.sectionAction && !event.defaultPrevented) { sectionAction(event.currentTarget, target); }
		if (target?.dataset.page && !event.defaultPrevented) { selectPage(target.dataset.page); }
	}}>
		{page.meta.font && <style>{`@font-face{font-family:PageFont;src:url(data:font/woff2;base64,${page.meta.font}) format("woff2");font-weight:100 1000}.site-content{font-family:PageFont,sans-serif}`}</style>}
		<CollectionContext.Provider value={source}>
			{table ? <ListScope table={table} source={source} hasFilters={tables.parts.has('filters')}>
				{tree}
			</ListScope> : tree}
		</CollectionContext.Provider>
		{dialogs}
	</main>;
}

/**
 * Runtime and canvas own navigation separately but render the same page tree.
 * The canvas cannot supply a live record transport, even for a linked business page.
 */
export function ApplicationView({ app, forms, preview, navigation, records: supplied, account: session, login, logout }: ViewProps) {
	const account = preview?.identity?.account ?? session;
	const source = preview?.identity?.source ?? app;
	const { pageId, selectPage: navigate } = preview ?? navigation;
	const mode = preview?.mode;
	const designPage = mode === 'design' ? pageId : undefined;
	const { records: store, samples } = useMemo(() => {
		if (supplied) { return { records: supplied }; }
		const records = previewRecords(source, mode === 'empty', designPage);
		return { records, samples: mode === 'design' ? records.initialRows : undefined };
	}, [source, mode, designPage, supplied]);
	const actor = preview?.identity?.actor;
	const records = useMemo(() => actor ? { ...store, actor } : store, [store, actor]);
	const site = app.site;
	const reader = useMemo(() => app.tables.some(editorial) ? { ...records, reading: true } : records, [app, records]);
	// Record bindings also serve embedded cards. Only an explicit route grant opens management.
	const guest = account && 'guest' in account;
	const tableLinks = app.pages.filter(item => can(account, tableFor(app, item.tableId), 'open'));
	const links = [
		...(site?.pages ?? []).map(({ meta }) => ({ id: meta.id, title: meta.name, path: meta.path ?? meta.id, hidden: meta.hideNavigation })),
		...tableLinks.map(item => ({ id: tablePageId(item.tableId), title: item.title, path: item.path ?? tablePageId(item.tableId), hidden: false }))
	];
	const home = links[0]?.id;
	const current = !pageId ? home : preview ? pageId : links.find(link => link.path === pageId)?.id;
	const content = site?.pages.find(item => item.meta.id === current);
	const page = tableLinks.find(item => tablePageId(item.tableId) === current);
	function selectPage(id: string) {
		const link = links.find(item => item.id === id);
		if (link) { navigate(preview ? link.id : link.path); }
	}
	const frame = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		frame.current!.ownerDocument.defaultView!.scrollTo(0, 0);
	}, [current]);
	const controls = session && <div className="member">
		{'guest' in session ? <Button variant="outline" size="sm" onClick={login}>成员登录</Button> : <>
			<div>
				<strong>{session.member.name}</strong>
				<small>{session.member.organization} · {session.member.role}</small>
			</div>
			<Button variant="ghost" size="sm" onClick={logout}>退出登录</Button>
		</>}
	</div>;
	if (!home) {
		return <div className="entry" ref={frame}><section><h2>{account ? '当前角色没有可访问的页面' : '还没有页面'}</h2>{controls}</section></div>;
	}
	const body = <AccountContext.Provider value={account}>
		<ShoppingSession designing={mode === 'design'} key={mode + '/' + (preview?.identity?.id ?? '')} records={records} login={guest ? login : undefined}
			allowed={(table, action) => preview && !account ? action === 'order' || mode !== 'design' && !!app.access?.roles.some(role =>
				role.grants.some(grant => grant.pageId === tablePageId(table.id) && grant.actions.includes(action)))
				: !!account && 'member' in account && can(account, table, action)}>
			{/* Entering the form designer resets the dialog stack while preserving the preview records. */}
			{content || page ? <PageContent key={current + '/' + !!preview?.form} app={app} forms={forms} samples={samples}
				target={content ?? page!} records={content ? reader : records} preview={preview} selectPage={selectPage} />
				: <main className="empty"><h2>找不到该页面</h2><Button onClick={() => selectPage(home)}>返回首页</Button></main>}
		</ShoppingSession>
	</AccountContext.Provider>;

	const theme = site && { '--site-accent': site.accent } as CSSProperties;
	if (page?.hideNavigation) {
		return <div className="record-full" ref={frame} style={theme}>
			{body}
			{controls && <div className="site-section site-account">{controls}</div>}
		</div>;
	}
	if (site?.header?.sidebar && content && content.meta.header !== 'hidden') {
		return <div ref={frame} className="site" style={theme}>
			{/* Keep local records across routes but isolate preview sessions from design and other identities. */}
			<SiteShell key={mode + '/' + (preview?.identity?.id ?? '')} site={site} active={content.meta} navigate={selectPage} controls={controls}
				identity={session && 'member' in session ? session.member.name : undefined} designing={mode === 'design'}>
				{body}
			</SiteShell>
		</div>;
	}
	if (site) {
		return <div className="site" ref={frame} style={theme}>
			{content?.meta.header !== 'hidden' && <header className="site-header" data-sticky={site.header?.sticky} style={{
				backgroundColor: site.header?.background, color: site.header?.foreground
			}}>
				<div className="site-section">
					<button className="site-brand" onClick={() => selectPage(home)}>
						<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
							<path fill="currentColor" d="M2 26 13 5h6L8 26zM12 26l8-15 10 15z" />
						</svg>
						{site.header?.brand || app.name}
					</button>
					<nav aria-label="网站导航">
						{links.filter(link => !link.hidden).map(link => <a key={link.id} href={'#/' + link.path} aria-current={link.id === current ? 'page' : undefined}
							onClick={event => {
								if (!preview && (event.metaKey || event.ctrlKey || event.shiftKey)) { return; }
								event.preventDefault();
								selectPage(link.id);
							}}>{link.title}</a>)}
					</nav>
					{controls}
				</div>
			</header>}
			{body}
			{content?.meta.header === 'hidden' && controls && <div className="site-section site-account">{controls}</div>}
			{site.footer && <footer className="site-footer"><div className="site-section">{site.footer}</div></footer>}
		</div>;
	}

	return <div className="workspace" ref={frame}>
		<aside>
			<div className="brand"><span><Icon name="layers" /></span>{app.name}</div>
			<nav aria-label="业务页面">{tableLinks.map(item =>
				<button key={item.tableId} aria-current={item === page ? 'page' : undefined} onClick={() => selectPage(tablePageId(item.tableId))}>
					<Icon name={tableFor(app, item.tableId).fields.some(field => field.reference) ? 'note' : 'table'} />
					{item.title}
				</button>
			)}</nav>
			{controls}
		</aside>
		{body}
	</div>;
}
