/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { AccessAction } from '../../src/access';
import { tablePageId, visitPage, type Application, type AppPage, type Table } from '../../src/application';
import { deviceAt, layoutTree, type Device } from '../../src/pageLayout';
import type { PageSchema } from '../../src/pageModel';
import type { Account } from './applicationClient';
import { availableTransitions, editableRecord, previewRecords, requiresOwnership, useQuery, type HistoryEntry, type Records, type RecordTask as Task } from './applicationRecords';
import { CollectionContext, collectionComponents, collectionQueries } from './Collections';
import { downloadJson } from './download';
import { SyncDialog } from './SyncDialog';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Toaster } from './components/ui/sonner';
import { RecordForm } from './RecordForm';
import { PublicationPanel } from './PublicationPanel';
import { editorial, publicationStates, type Decision } from './publication';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import { ProductAction, ShoppingSession } from './Shop';
import { ActionButton, Icon } from './studio/controls';
import { caption, captionFields, dateFormat, fieldFor, FieldInput, pageFor, tableFor, valueOf, type Choices, type Row, type Value } from './studio/RecordFields';

type Design = { app: Application; forms: Record<string, PageSchema> };

interface Navigation {
	pageId: string;
	selectPage: (id: string) => void;
}

/** The designer supplies capabilities without inventing a signed-in member or a token. */
type Viewer = Account | { grants: Account['grants']; member: true };

interface Preview extends Navigation {
	identity?: { source: Application; id: string; account: Viewer };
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
	return app.site?.pages.some(page => {
		let found = false;
		visitPage(page.components[0], node => {
			if (node.props?.['data-view'] === 'shop' && node.props['data-collection'] === table.id) { found = true; }
		});
		return found;
	});
}

function referencedTables(table: Table, fields?: string[]) {
	return new Set(table.fields.flatMap(field => field.reference && (!fields || fields.includes(field.id)) ? [field.reference] : []));
}

async function choicesFor(records: Records, app: Application, signal: AbortSignal, keys: ReadonlySet<string>): Promise<Choices> {
	return Object.fromEntries(await Promise.all([...keys].map(async id => {
		const table = tableFor(app, id);
		const fields = new Set(captionFields(app, table));
		if (table.activeFieldId) { fields.add(table.activeFieldId); }
		return [id, await records.list(table, '', signal, [...fields])] as const;
	})));
}

function Issue({ page, error }: { page: AppPage; error?: string }) {
	useEffect(() => {
		if (error && page.errorMode === 'toast') { toast.error(error); }
	}, [page, error]);
	return error && page.errorMode !== 'toast' ? <p className="issue" role="alert">{error}</p> : null;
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
		({ create: '新增', update: '编辑', disable: '停用' })[action] + table.name;
	const { data, error } = useQuery(useCallback(async signal => {
		const links = task.action === 'detail' ? app.tables.filter(child => can(account, child, 'view')).flatMap(child => child.fields
			.filter(field => field.reference === table.id)
			.map(async field => ({ child, field, rows: await records.list(child, field.id + '=' + task.id, signal, captionFields(app, child)) }))) : [];
		const editions = (task.action === 'detail' || task.action === 'update') && editorial(table) && !records.reading
			? records.versions(table, task.id, signal, version) : undefined;
		const [record, choices, related, history, actions, publication] = await Promise.all([
			task.action === 'create' || editions ? undefined : records.detail(table, task.id, signal),
			choicesFor(records, app, signal, referencedTables(table)), Promise.all(links),
			task.action === 'detail' && table.workflow && (!account || 'member' in account)
				? records.history(table, task.id, signal) : undefined,
			task.action === 'detail' && account && 'member' in account && table.workflow?.transitions.some(requiresOwnership)
				? records.actions(table, task.id, signal) : undefined,
			editions
		]);
		return { row: publication?.record ?? record, choices, related, history, actions, publication };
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
				toast.success('已' + selected!.name);
			} else {
				const saved = await records.write(task, data?.publication ? { ...record, $version: data.publication.version } : record);
				close(saved);
				toast.success(action === 'disable' ? '已停用' + table.name : table.form?.success?.message || '已保存' + table.name);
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
			{row && action === 'disable' && <>
				<p>确认停用「{caption(app, table, row)}」吗？已有记录将保留。</p>
				<footer><Button variant="outline" onClick={() => close()} disabled={busy}>取消</Button>
					<Button variant="destructive" onClick={() => save()} disabled={busy}>确认停用</Button></footer>
			</>}
			<Issue page={page} error={action === 'detail' ? error : issue ?? error} />
		</div>
		<Toaster position="top-center" />
	</dialog>;
}

/** Refresh all blocks in a composition together. Only a standalone list can opt out of auto-refresh. */
function useRecordDialogs({ app, forms, records, preview }: Design & DataView, table?: Table) {
	const [revision, setRevision] = useState(0);
	const [stack, setStack] = useState<Task[]>(() => preview?.form && table ? [{ table, action: 'create' }] : []);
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

/** Export the applied filters. A page change or a new search cancels a pending download. */
function ExportRecords({ table, records, query }: { table: Table; records: Records; query: string }) {
	const [busy, setBusy] = useState(false);
	const pending = useRef<AbortController | undefined>(undefined);
	useEffect(() => () => pending.current?.abort(), []);
	async function save() {
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		try {
			const rows = await records.exportRows(table, query, controller.signal);
			if (!controller.signal.aborted) { downloadJson(table.name + '.json', rows); }
		} catch (error) {
			if (!controller.signal.aborted) { toast.error(error.message); }
		} finally {
			if (!controller.signal.aborted) { setBusy(false); }
		}
	}
	return <ActionButton icon="cloud-download" variant="ghost" title="按当前筛选导出可读字段（JSON）" disabled={busy}
		onClick={save}>{busy ? '导出中…' : '导出数据'}</ActionButton>;
}

function RecordList({ app, forms, records, preview, page }: Design & DataView & { page: AppPage }) {
	const table = tableFor(app, page.tableId);
	const account = useContext(AccountContext);
	const create = can(account, table, 'create');
	const update = page.fields.length > 0 && can(account, table, 'update');
	const disable = can(account, table, 'disable');
	const [syncing, showSync] = useState(false);
	const [query, setQuery] = useState('');
	const [cursors, setCursors] = useState<number[]>([]);
	const before = cursors.at(-1);
	const pageSize = 30;
	const { dialogs, open, refresh, revision } = useRecordDialogs({ app, forms, records, preview }, table);
	// Related labels and filter options belong to the whole table, not the current page.
	const choices = useQuery(useCallback(signal =>
		choicesFor(records, app, signal, referencedTables(table, [...page.columns, ...page.filters])),
	[app, table, page, records, revision]));
	const list = useQuery(useCallback(async signal => {
		const fields = new Set(['id', ...page.columns]);
		if (page.display) { captionFields(app, table).forEach(id => fields.add(id)); }
		if (table.activeFieldId) { fields.add(table.activeFieldId); }
		if (table.workflow) { fields.add(table.workflow.fieldId); }
		if (editorial(table)) { fields.add('$status'); }
		// Read one extra row to detect the next page. Exports use only the applied filters.
		const params = new URLSearchParams(query);
		params.set('$limit', String(pageSize + 1));
		if (before !== undefined) { params.set('$before', String(before)); }
		const rows = await records.list(table, params.toString(), signal, [...fields]);
		return { rows: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].id : undefined };
	}, [app, table, page, records, query, before, revision]));
	const data = list.data && choices.data && { ...list.data, choices: choices.data };
	const error = list.error ?? choices.error;
	// A workflow action can move the last matching row out of a filtered page.
	useLayoutEffect(() => {
		if (before !== undefined && list.data?.rows.length === 0) { setCursors([]); }
	}, [before, list.data]);
	const columns = page.columns.map(id => fieldFor(table, id));

	/** A cursor identifies a position only within the filter that produced it. */
	function applyFilters(filters: string) {
		setCursors([]);
		setQuery(filters);
	}

	/** Keep the submitted filter separate from any unsubmitted toolbar edits. */
	function search(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const params = new URLSearchParams();
		for (const [id, value] of new FormData(event.currentTarget)) {
			if (value !== '') {
				params.set(id, id === 'createdAt' ? new Date(String(value)).toISOString() : String(value));
			}
		}
		applyFilters(params.toString());
	}

	return <main>
		<header className="page-heading">
			<h1>{page.title}</h1>
			{create && <ActionButton icon="add" variant="default" size="default" onClick={() => open({ table, action: 'create' })}>新增{table.name}</ActionButton>}
		</header>
		<section className="records" aria-label={page.title + '列表'}>
			<form className="toolbar" onSubmit={search} onReset={() => applyFilters('')}>
				<label className="search"><Icon name="search" /><Input type="search" name="q" placeholder={'搜索' + table.name} aria-label="搜索" /></label>
				{editorial(table) && <select name="$status" aria-label="发布状态">
					<option value="">全部发布状态</option>
					{Object.entries(publicationStates).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
				</select>}
				{data && page.filters.map(id => <FieldInput key={id} app={app} table={table} field={fieldFor(table, id)} filter choices={data.choices}
					initial={new URLSearchParams(query).get(id)} />)}
				<Button type="submit" variant="secondary">查询</Button>
				{!!table.sources?.length && <ActionButton icon="refresh" onClick={() => showSync(true)}>数据同步</ActionButton>}
				{!preview && can(account, table, 'export') && <ExportRecords key={query} table={table} records={records} query={query} />}
				{query && <Button type="reset" variant="ghost">清除筛选</Button>}
				<ActionButton icon="refresh" title="刷新列表" variant="ghost" size="icon" onClick={() => { setCursors([]); refresh(); }} />
			</form>
			<Issue page={page} error={error} />
			<div className="table-wrap">
				<table>
					<thead><tr>{page.display && <th>{table.name}</th>}{editorial(table) && <th>发布状态</th>}{columns.map(field => <th key={field.id}>{field.label}</th>)}<th>操作</th></tr></thead>
					<tbody>{data?.rows.map(row => {
						const detail = () => open({ table, action: 'detail', id: row.id });
						const steps = availableTransitions(table, row);
						const direct = steps.length === 1 && (!account || !requiresOwnership(steps[0]));
						const editable = editableRecord(table, row);
						return <tr key={row.id}>
							{page.display && <td data-label={table.name}><button className="record-link" onClick={detail}>{caption(app, table, row)}</button></td>}
							{editorial(table) && <td data-label="发布状态"><span className="edition-status" data-state={row.$status}>
								{publicationStates[row.$status as keyof typeof publicationStates]}
							</span></td>}
							{columns.map(field => <td key={field.id} data-label={field.label}>{valueOf(app, table, field, row, data.choices)}</td>)}
							<td><div className="actions">
								<button onClick={detail}>{editorial(table) ? '版本与发布' : '详情'}</button>
								{direct && <button onClick={() => open({ table, action: 'detail', id: row.id, transitionId: steps[0].id })}>
									{steps[0].name}
								</button>}
								{steps.length > 1 && (!account || !steps.some(requiresOwnership)) && <button onClick={detail}>处理</button>}
								{editable && update && !editorial(table) && <button onClick={() => open({ table, action: 'update', id: row.id })}>编辑</button>}
								{editable && disable && table.activeFieldId && row[table.activeFieldId] &&
									<button className="danger" onClick={() => open({ table, action: 'disable', id: row.id })}>停用</button>}
							</div></td>
						</tr>;
					})}</tbody>
				</table>
			</div>
			{!error && !data && <div className="empty">正在加载…</div>}
			{data && data.rows.length === 0 && <div className="empty">
				<div className="empty-art"><Icon name={query ? 'search' : 'note'} /></div>
				<h3>{query ? '未找到匹配记录' : '暂无' + table.name}</h3>
				{(query || create) && <p>{query ? '试试其他关键词或清除筛选条件' : '点击「新增' + table.name + '」创建第一条记录'}</p>}
			</div>}
			{data && <footer>
				{before === undefined && data.next === undefined ? <span>共 {data.rows.length} 条记录</span> : <>
					<span role="status">第 {cursors.length + 1} 页 · 本页 {data.rows.length} 条</span>
					<div className="record-pager" role="group" aria-label="列表翻页">
						<Button type="button" size="sm" variant="ghost" disabled={!cursors.length} onClick={() => setCursors([])}>首页</Button>
						<Button type="button" size="sm" variant="outline" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</Button>
						<Button type="button" size="sm" variant="outline" disabled={data.next === undefined} onClick={() => setCursors([...cursors, data.next!])}>下一页</Button>
					</div>
				</>}
			</footer>}
		</section>
		{syncing && <SyncDialog table={table} records={records} refresh={refresh} close={() => showSync(false)} demo={!!preview} />}
		{dialogs}
	</main>;
}

type ViewProps = Design & (
	| { preview: Preview; navigation?: never; records?: never; account?: never; login?: never; logout?: never }
	| { preview?: never; navigation: Navigation; records: Records; account?: Account; login: () => void; logout: () => void }
);

/** Bind only declared page buttons. Never interpret design text as a URL or a script. */
function PortalPage({ page, selectPage, app, forms, records, samples, viewport }: Design & DataView & { page: PageSchema; samples?: Choices; viewport?: number } & Pick<Navigation, 'selectPage'>) {
	const account = useContext(AccountContext);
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
	const components = useMemo(() => layoutTree(page.components, active), [page, active]);
	const bindings = useMemo(() => getBindingContext(page), [page]);
	const tables = useMemo(() => collectionQueries(app, page), [app, page]);
	const { dialogs, open, refresh, revision } = useRecordDialogs({ app, forms, records });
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
	return <main className="site-content" onClick={event => {
		// Canvas clicks come from another Window, so a parent-realm instanceof check would fail.
		const target = (event.target as Element).closest<HTMLButtonElement>('button[data-page]');
		if (target?.dataset.page && !event.defaultPrevented) { selectPage(target.dataset.page); }
	}}>
		<CollectionContext.Provider value={{ app, open, records, samples, revision, data: data?.rows, totals: data?.totals,
			cardLoaders: samples ? undefined : tables.cardLoaders, error, refresh, allowed: (target, action) => can(account, target, action) && (action !== 'update' ||
				pageFor(app, target).fields.length > 0 && (!!samples || !editorial(target))) }}>
			<SafeRenderer schema={components} components={collectionComponents} {...bindings} />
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
	const { records, samples } = useMemo(() => {
		if (supplied) { return { records: supplied }; }
		const records = previewRecords(source, mode === 'empty');
		return { records, samples: mode === 'design' ? records.initialRows : undefined };
	}, [source, mode, supplied]);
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
			{content ? <PortalPage viewport={preview?.viewport} key={current} app={app} forms={forms} records={reader} samples={samples} page={content} selectPage={selectPage} />
				// Reset the list dialog when switching form mode, keeping the preview's records alive.
				: page ? <RecordList key={current + '/' + !!preview?.form} app={app} page={page} forms={forms} records={records} preview={preview} />
					: <main className="empty"><h2>找不到该页面</h2><Button onClick={() => selectPage(home)}>返回首页</Button></main>}
		</ShoppingSession>
	</AccountContext.Provider>;

	if (site) {
		return <div className="site" ref={frame} style={{ '--site-accent': site.accent } as CSSProperties}>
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
