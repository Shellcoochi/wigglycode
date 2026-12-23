/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { AccessAction } from '../../src/access';
import { tablePageId, visitPage, type Application, type AppPage, type Field, type Table } from '../../src/application';
import { deviceAt, layoutTree, type Device } from '../../src/pageLayout';
import type { PageSchema } from '../../src/pageModel';
import type { Account } from './applicationClient';
import { availableTransitions, editableRecord, previewRecords, useQuery, type HistoryEntry, type Records, type RecordTask as Task } from './applicationRecords';
import { CollectionContext, collectionComponents, collectionTables } from './Collections';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Toaster } from './components/ui/sonner';
import { Button as FormButton } from './components/web-designer/material/button/button';
import { TextInput } from './components/web-designer/material/text-input/text-input';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import { ProductAction, ShoppingSession } from './Shop';
import { ActionButton, Icon } from './studio/controls';
import { caption, dateFormat, fieldFor, FieldInput, pageFor, tableFor, valueOf, type Choices, type Value } from './studio/RecordFields';

type Design = { app: Application; forms: Record<string, PageSchema> };

interface Navigation {
	pageId: string;
	selectPage: (id: string) => void;
}

interface Preview extends Navigation {
	viewport?: number;
	mode: 'design' | 'preview';
	form?: boolean;
	closeForm?: () => void;
}

interface DataView {
	records: Records;
	preview?: Preview;
}

const AccountContext = createContext<Account | undefined>(undefined);

/** Studio and public deployments have no member. A signed-in member needs an explicit grant. */
function can(account: Account | undefined, table: Table, action: AccessAction) {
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

function referencedTables(table: Table) {
	return new Set(table.fields.flatMap(field => field.reference ? [field.reference] : []));
}

async function choicesFor(records: Records, app: Application, signal: AbortSignal, keys: ReadonlySet<string>): Promise<Choices> {
	return Object.fromEntries(await Promise.all([...keys].map(async id =>
		[id, await records.list(tableFor(app, id), '', signal)] as const
	)));
}

function Issue({ page, error }: { page: AppPage; error?: string }) {
	useEffect(() => {
		if (error && page.errorMode === 'toast') { toast.error(error); }
	}, [page, error]);
	return error && page.errorMode !== 'toast' ? <p className="issue" role="alert">{error}</p> : null;
}

function decode(field: Field, value: FormDataEntryValue | null, previous?: Value): Value {
	if (value === '' || value === null) { return null; }
	switch (field.type) {
		case 'reference':
		case 'number': return Number(value);
		case 'boolean': return value === 'true';
		case 'datetime':
			if (typeof previous === 'string' && Date.parse(previous) === Date.parse(String(value))) { return previous; }
			return String(value);
		default: return String(value);
	}
}

interface LayoutProps extends Design {
	table: Table;
	choices: Choices;
	initial?: Record<string, Value>;
	submit: (record: Record<string, Value>) => void;
	busy: boolean;
}

/** Only explicitly bound materials participate in the API request. Preserve the user's node layout and bindings. */
function RecordForm({ app, forms, table, initial, choices, submit, busy }: LayoutProps) {
	const schema = forms[table.id];
	const context = useMemo(() => getBindingContext(schema), [schema]);
	const components = useMemo(() => ({
		TextInput(props: ComponentProps<typeof TextInput> & { 'data-field'?: string }) {
			const id = props['data-field'];
			return id ? <FieldInput app={app} table={table} choices={choices} field={fieldFor(table, id)}
				props={props} initial={initial?.[id]} /> : <TextInput {...props} />;
		},
		Button(props: ComponentProps<typeof FormButton> & { 'data-action'?: string }) {
			return <FormButton {...props} type={props['data-action'] === 'submit' ? 'submit' : 'button'} />;
		}
	}), [app, table, choices, initial]);
	function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const data = new FormData(event.currentTarget);
		// The validated binding excludes both workflow and enablement fields.
		submit(Object.fromEntries(pageFor(app, table).fields.map(id => [id, decode(fieldFor(table, id), data.get(id), initial?.[id])])));
	}
	return <form className="record-form" onSubmit={save}>
		<fieldset disabled={busy}>
			<SafeRenderer schema={schema.components} components={components} {...context} />
		</fieldset>
	</form>;
}

interface TaskProps extends Design, DataView {
	task: Task;
	open: (task: Task) => void;
	close: (saved?: boolean) => void;
	refresh: () => void;
	revision: number;
}

function Timeline({ entries }: { entries: HistoryEntry[] }) {
	return <section className="timeline">
		<h3>流转记录</h3>
		{!entries.length && <p className="muted">暂无流转记录</p>}
		<ol>{entries.map(entry => <li key={entry.id}>
			<strong>{entry.action}</strong>　{entry.from} → {entry.to}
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
	const title = action === 'detail' ? table.name + '详情' :
		({ create: '新增', update: '编辑', disable: '停用' })[action] + table.name;
	const { data, error } = useQuery(useCallback(async signal => {
		const links = task.action === 'detail' ? app.tables.filter(child => can(account, child, 'view')).flatMap(child => child.fields
			.filter(field => field.reference === table.id)
			.map(async field => ({ child, field, rows: await records.list(child, field.id + '=' + task.id, signal) }))) : [];
		const [row, choices, related, history] = await Promise.all([
			task.action === 'create' ? undefined : records.detail(table, task.id, signal),
			choicesFor(records, app, signal, referencedTables(table)), Promise.all(links),
			task.action === 'detail' && table.workflow && (!account || 'member' in account)
				? records.history(table, task.id, signal) : undefined
		]);
		return { row, choices, related, history };
	}, [app, task, table, records, account, revision]));
	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	const row = data?.row;
	// Resolve the action from the freshly loaded detail. Its state can differ from the list.
	const steps = row && data.history ? availableTransitions(table, row) : [];
	const selected = steps.find(step => step.id === transitionId);
	async function save(record?: Record<string, Value>) {
		setBusy(true);
		setIssue(undefined);
		try {
			if (task.action === 'detail') {
				await records.transition(table, task.id, selected!.id);
				choose(undefined);
				refresh();
				toast.success('已' + selected!.name);
			} else {
				await records.write(task, record);
				close(true);
				toast.success((action === 'disable' ? '已停用' : '已保存') + table.name);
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
				<RecordForm app={app} forms={forms} table={table} choices={data.choices}
					initial={task.action === 'create' ? task.initial : row} busy={busy} submit={save} />}
			{data && row && action === 'detail' && <fieldset disabled={busy}>
				<div className="identity"><h3>{caption(app, table, row)}</h3>
					{!selected && editableRecord(table, row) && can(account, table, 'update') &&
						<ActionButton icon="edit" onClick={() => open({ action: 'update', table, id: row.id })}>编辑</ActionButton>}
				</div>
				{steps.length > 0 && <div className="flow-actions">
					{selected ? <>
						<p>确认{selected.name}？<strong>{selected.from} → {selected.to}</strong></p>
						<Button size="sm" variant="outline" onClick={() => { choose(undefined); setIssue(undefined); }}>取消</Button>
						<Button size="sm" onClick={() => save()}>确认{selected.name}</Button>
					</> : steps.map(step =>
						<Button size="sm" key={step.id} onClick={() => choose(step.id)}>{step.name}</Button>)}
				</div>}
				<Issue page={page} error={issue} />
				<dl>{[...table.fields, fieldFor(table, 'createdAt')].map(field =>
					<div key={field.id} className={field.multiline ? 'paragraph' : undefined}>
						<dt>{field.label}</dt><dd>{valueOf(app, table, field, row, data.choices)}</dd>
					</div>
				)}</dl>
				{table.catalog && hasStorefront(app, table) && <ProductAction table={table} row={row} action="cart">加入购物车</ProductAction>}
				{data.history && <Timeline entries={data.history} />}
				{data.related.map(({ child, field, rows }) => <section className="related" key={child.id + '.' + field.id}>
					<header><h3>{child.name} <small>{rows.length}</small></h3>
						{can(account, child, 'create') && <ActionButton icon="add" onClick={() => open({ action: 'create', table: child, initial: { [field.id]: row.id } })}>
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

/** Related dialogs and page-level refresh follow the same policy for cards and tables. */
function useRecordDialogs({ app, forms, records, preview }: Design & DataView, table?: Table) {
	const [revision, setRevision] = useState(0);
	const [stack, setStack] = useState<Task[]>(() => preview?.form && table ? [{ table, action: 'create' }] : []);
	const current = stack.at(-1);
	const open = (task: Task) => setStack(items => [...items, task]);
	const refresh = () => setRevision(value => value + 1);
	const dialogs = current ? <RecordDialog key={stack.length} records={records} task={current} app={app} forms={forms}
		open={open} refresh={refresh} revision={revision} close={saved => {
		setStack(items => items.slice(0, -1));
		if (preview?.form && stack.length === 1) { preview.closeForm?.(); }
		if (saved && pageFor(app, current.table).refresh) { refresh(); }
	}} /> : <Toaster position="top-center" />;
	return { dialogs, open, refresh, revision };
}

function RecordList({ app, forms, records, preview, page }: Design & DataView & { page: AppPage }) {
	const table = tableFor(app, page.tableId);
	const account = useContext(AccountContext);
	const create = can(account, table, 'create');
	const update = can(account, table, 'update');
	const disable = can(account, table, 'disable');
	const [query, setQuery] = useState('');
	const { dialogs, open, refresh, revision } = useRecordDialogs({ app, forms, records, preview }, table);
	const { data, error } = useQuery(useCallback(async signal => {
		const [rows, choices] = await Promise.all([
			records.list(table, query, signal), choicesFor(records, app, signal, referencedTables(table))
		]);
		return { rows, choices };
	}, [app, table, records, query, revision]));
	const columns = page.columns.map(id => fieldFor(table, id));

	function search(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const params = new URLSearchParams();
		for (const [id, value] of new FormData(event.currentTarget)) {
			if (value !== '') {
				params.set(id, id === 'createdAt' ? new Date(String(value)).toISOString() : String(value));
			}
		}
		setQuery(params.toString());
	}

	return <main>
		<header className="page-heading">
			<h1>{page.title}</h1>
			{create && <ActionButton icon="add" variant="default" size="default" onClick={() => open({ table, action: 'create' })}>新增{table.name}</ActionButton>}
		</header>
		<section className="records" aria-label={page.title + '列表'}>
			<form className="toolbar" onSubmit={search} onReset={() => setQuery('')}>
				<label className="search"><Icon name="search" /><Input type="search" name="q" placeholder={'搜索' + table.name} aria-label="搜索" /></label>
				{data && page.filters.map(id => <FieldInput key={id} app={app} table={table} field={fieldFor(table, id)} filter choices={data.choices}
					initial={new URLSearchParams(query).get(id)} />)}
				<Button type="submit" variant="secondary">查询</Button>
				{query && <Button type="reset" variant="ghost">清除筛选</Button>}
				<ActionButton icon="refresh" title="刷新列表" variant="ghost" size="icon" onClick={refresh} />
			</form>
			<Issue page={page} error={error} />
			<div className="table-wrap">
				<table>
					<thead><tr>{page.display && <th>{table.name}</th>}{columns.map(field => <th key={field.id}>{field.label}</th>)}<th>操作</th></tr></thead>
					<tbody>{data?.rows.map(row => {
						const detail = () => open({ table, action: 'detail', id: row.id });
						const steps = availableTransitions(table, row);
						const editable = editableRecord(table, row);
						return <tr key={row.id}>
							{page.display && <td data-label={table.name}><button className="record-link" onClick={detail}>{caption(app, table, row)}</button></td>}
							{columns.map(field => <td key={field.id} data-label={field.label}>{valueOf(app, table, field, row, data.choices)}</td>)}
							<td><div className="actions">
								<button onClick={detail}>详情</button>
								{steps.length === 1 && <button onClick={() => open({ table, action: 'detail', id: row.id, transitionId: steps[0].id })}>
									{steps[0].name}
								</button>}
								{steps.length > 1 && <button onClick={detail}>处理</button>}
								{editable && update && <button onClick={() => open({ table, action: 'update', id: row.id })}>编辑</button>}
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
			{data && <footer>共 {data.rows.length} 条记录</footer>}
		</section>
		{dialogs}
	</main>;
}

type ViewProps = Design & (
	| { preview: Preview; navigation?: never; records?: never; account?: never; login?: never; logout?: never }
	| { preview?: never; navigation: Navigation; records: Records; account?: Account; login: () => void; logout: () => void }
);

/** Bind only declared page buttons. Never interpret design text as a URL or a script. */
function PortalPage({ page, selectPage, app, forms, records, samples, viewport }: Design & DataView & { page: PageSchema; samples?: Choices; viewport?: number } & Pick<Navigation, 'selectPage'>) {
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
	const tables = useMemo(() => collectionTables(app, page), [app, page]);
	const { dialogs, open, refresh, revision } = useRecordDialogs({ app, forms, records });
	const { data, error } = useQuery(useCallback(signal => choicesFor(records, app, signal, tables), [app, records, tables, revision]), samples);
	return <main className="site-content" onClick={event => {
		// Canvas clicks come from another Window, so a parent-realm instanceof check would fail.
		const target = (event.target as Element).closest<HTMLButtonElement>('button[data-page]');
		if (target?.dataset.page && !event.defaultPrevented) { selectPage(target.dataset.page); }
	}}>
		<CollectionContext.Provider value={{ app, open, data, error, refresh }}>
			<SafeRenderer schema={components} components={collectionComponents} {...bindings} />
		</CollectionContext.Provider>
		{tables.size > 0 && dialogs}
	</main>;
}

/**
 * Runtime and canvas own navigation separately but render the same page tree.
 * The canvas cannot supply a live record transport, even for a linked business page.
 */
export function ApplicationView({ app, forms, preview, navigation, records: supplied, account, login, logout }: ViewProps) {
	const { pageId, selectPage } = preview ?? navigation;
	const mode = preview?.mode;
	const { records, samples } = useMemo(() => {
		if (supplied) { return { records: supplied }; }
		const records = previewRecords(app);
		return { records, samples: mode === 'design' ? records.initialRows : undefined };
	}, [app, mode, supplied]);
	const site = app.site;
	// Guest cards still need the table schema and column bindings, without adding management links.
	const guest = account && 'guest' in account;
	const tableLinks = !account || !site?.pages.length ? app.pages : app.pages.filter(item => {
		if (guest) { return false; }
		const actions = account.grants.find(grant => grant.pageId === tablePageId(item.tableId))?.actions;
		return actions && (!actions.includes('order') || actions.some(action => action !== 'view' && action !== 'order'));
	});
	const links = [
		...(site?.pages ?? []).map(item => ({ id: item.meta.id, title: item.meta.name })),
		...tableLinks.map(item => ({ id: tablePageId(item.tableId), title: item.title }))
	];
	const home = links[0]?.id;
	const current = pageId || home;
	const content = site?.pages.find(item => item.meta.id === current);
	const page = app.pages.find(item => tablePageId(item.tableId) === current);
	const frame = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		frame.current!.ownerDocument.defaultView!.scrollTo(0, 0);
	}, [current]);
	const controls = account && <div className="member">
		{guest ? <Button variant="outline" size="sm" onClick={login}>成员登录</Button> : <>
			<div>
				<strong>{account.member.name}</strong>
				<small>{account.member.organization} · {account.member.role}</small>
			</div>
			<Button variant="ghost" size="sm" onClick={logout}>退出登录</Button>
		</>}
	</div>;
	if (!home) {
		return <div className="entry" ref={frame}><section><h2>还没有页面</h2>{controls}</section></div>;
	}
	const body = <AccountContext.Provider value={account}>
		<ShoppingSession designing={mode === 'design'} key={mode} records={records} login={guest ? login : undefined}
			allowed={(table, action) => preview ? action === 'order' : !!account && 'member' in account && can(account, table, action)}>
			{content ? <PortalPage viewport={preview?.viewport} key={current} app={app} forms={forms} records={records} samples={samples} page={content} selectPage={selectPage} />
				: page ? <RecordList key={current} app={app} page={page} forms={forms} records={records} preview={preview} />
					: <main className="empty"><h2>找不到该页面</h2><Button onClick={() => selectPage(home)}>返回首页</Button></main>}
		</ShoppingSession>
	</AccountContext.Provider>;

	if (site) {
		return <div className="site" ref={frame} style={{ '--site-accent': site.accent } as CSSProperties}>
			{content?.meta.header !== 'hidden' && <header className="site-header" style={{
				backgroundColor: site.header?.background, color: site.header?.foreground,
				position: site.header?.sticky ? 'sticky' : undefined
			}}>
				<div className="site-section">
					<button className="site-brand" onClick={() => selectPage(home)}>
						<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
							<path fill="currentColor" d="M2 26 13 5h6L8 26zM12 26l8-15 10 15z" />
						</svg>
						{site.header?.brand || app.name}
					</button>
					<nav aria-label="网站导航">
						{links.map(link => <a key={link.id} href={'#/' + link.id} aria-current={link.id === current ? 'page' : undefined}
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
			<nav aria-label="业务页面">{app.pages.map(item =>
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
