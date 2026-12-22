/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { renderDisplay, type Application, type AppPage, type Field, type Table } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { Toaster } from './components/ui/sonner';
import { Button as FormButton } from './components/web-designer/material/button/button';
import { TextInput } from './components/web-designer/material/text-input/text-input';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import { ActionButton, Icon } from './studio/controls';
import './app.css';

type Value = string | number | boolean | null;
type Design = { app: Application; forms: Record<string, PageSchema> };
type Row = Record<string, Value> & { id: number; createdAt: string };
type Choices = Record<string, Row[]>;
type Task = { table: Table } & (
	| { action: 'create'; initial?: Record<string, number> }
	| { action: 'detail' | 'update' | 'disable'; id: number }
);

const pathFor = (table: Table) => '/api/' + table.id;
const pageFor = (app: Application, table: Table) => app.pages.find(page => page.tableId === table.id)!;
const tableFor = (app: Application, id: string) => app.tables.find(table => table.id === id)!;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function fieldFor(table: Table, id: string): Field {
	if (id === 'createdAt' || id === 'id') {
		return { id, type: id === 'id' ? 'number' : 'datetime', label: id === 'id' ? 'ID' : '创建时间', required: true, unique: false };
	}
	return table.fields.find(field => field.id === id)!;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
	const response = await fetch(path, options);
	const data = await response.json();
	if (!response.ok) {
		throw new Error(data.error);
	}
	return data;
}

/** Stop stale requests when a user changes a filter, navigates, or closes a record. */
function useQuery<T>(load: (signal: AbortSignal) => Promise<T>) {
	const [result, setResult] = useState<{ data?: T; error?: string }>({});
	useEffect(() => {
		const controller = new AbortController();
		setResult({});
		load(controller.signal).then(data => {
			if (!controller.signal.aborted) { setResult({ data }); }
		}, error => {
			if (!controller.signal.aborted) { setResult({ error: error.message }); }
		});
		return () => controller.abort();
	}, [load]);
	return result;
}

async function choicesFor(table: Table, signal: AbortSignal): Promise<Choices> {
	const keys = new Set(table.fields.flatMap(field => field.reference ? [field.reference] : []));
	return Object.fromEntries(await Promise.all([...keys].map(async id =>
		[id, await request<Row[]>('/api/' + id, { signal })] as const
	)));
}

/** The same expression identifies a row in the list, foreign-key picker and linked records. */
function caption(app: Application, table: Table, row: Row) {
	const { display } = pageFor(app, table);
	if (display) { return renderDisplay(display, row); }
	const text = table.fields.find(field => field.type === 'text' && row[field.id]);
	return text ? String(row[text.id]) : '#' + row.id;
}

function valueOf(app: Application, table: Table, field: Field, row: Row, choices: Choices) {
	const value = row[field.id];
	if (value === null || value === '') { return <span className="muted">—</span>; }
	if (field.reference) {
		const linked = choices[field.reference].find(record => record.id === value);
		return linked ? caption(app, tableFor(app, field.reference), linked) : '#' + value;
	}
	if (field.id === table.activeFieldId) {
		return <span className={value ? 'status active' : 'status'}>{value ? '启用中' : '已停用'}</span>;
	}
	if (typeof value === 'boolean') { return value ? '是' : '否'; }
	if (field.type === 'datetime') { return dateFormat.format(new Date(String(value))); }
	return value;
}

function Issue({ page, error }: { page: AppPage; error?: string }) {
	useEffect(() => {
		if (error && page.errorMode === 'toast') { toast.error(error); }
	}, [page, error]);
	return error && page.errorMode !== 'toast' ? <p className="issue" role="alert">{error}</p> : null;
}

interface InputSpec {
	app: Application;
	table: Table;
	field: Field;
	choices: Choices;
	filter?: boolean;
	initial?: Value;
	props?: ComponentProps<typeof TextInput>;
}

/** A datetime-local control cannot display a timezone suffix. Keep the server's instant across an unchanged edit. */
function localDateTime(value: string) {
	const date = new Date(value);
	return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
}

function FieldInput({ app, table, field, choices, initial, filter, props }: InputSpec) {
	const required = field.required && !filter;
	const label = field.id === table.activeFieldId ? '状态' : field.label;
	const name = field.id;
	const value = String(initial ?? '');
	const common = { name, required, 'aria-label': label, style: props?.style, 'data-field': field.id };
	if (field.type === 'reference' || field.type === 'boolean') {
		const related = field.reference && tableFor(app, field.reference);
		const active = field.id === table.activeFieldId;
		return <select {...common} defaultValue={value}>
			<option value="">{filter ? '全部' : '请选择'}{label}</option>
			{related ? choices[related.id].map(row => {
				const disabled = related.activeFieldId && !row[related.activeFieldId];
				return <option key={row.id} value={row.id}>{caption(app, related, row)}{disabled && '（已停用）'}</option>;
			}) : <>
				<option value="true">{active ? '启用中' : '是'}</option>
				<option value="false">{active ? '已停用' : '否'}</option>
			</>}
		</select>;
	}
	const type = field.type === 'number' ? 'number' : field.type === 'datetime' ? 'datetime-local' : 'text';
	const initialText = type === 'datetime-local' && value ? localDateTime(value) : value;
	return <TextInput {...props} {...common} type={type} step={type !== 'text' ? 'any' : undefined}
		value={undefined} defaultValue={initial === undefined ? props?.value : initialText}
		placeholder={props?.placeholder ?? (filter ? label : '请输入' + label)} />;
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
		submit(Object.fromEntries(pageFor(app, table).fields.map(id => [id, decode(fieldFor(table, id), data.get(id), initial?.[id])])));
	}
	return <form className="record-form" onSubmit={save}>
		<fieldset disabled={busy}>
			<SafeRenderer schema={schema.components} components={components} {...context} />
		</fieldset>
	</form>;
}

interface TaskProps extends Design {
	task: Task;
	open: (task: Task) => void;
	close: (saved?: boolean) => void;
}

function RecordDialog({ app, forms, task, open, close }: TaskProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const { table, action } = task;
	const page = pageFor(app, table);
	const [busy, setBusy] = useState(false);
	const [issue, setIssue] = useState<string>();
	const title = action === 'detail' ? table.name + '详情' :
		({ create: '新增', update: '编辑', disable: '停用' })[action] + table.name;
	const url = pathFor(table) + (task.action === 'create' ? '' : '/' + task.id);
	const { data, error } = useQuery(useCallback(async signal => {
		const links = task.action === 'detail' ? app.tables.flatMap(child => child.fields
			.filter(field => field.reference === table.id)
			.map(async field => ({ child, field, rows: await request<Row[]>(pathFor(child) + '?' + field.id + '=' + task.id, { signal }) }))) : [];
		const [row, choices, related] = await Promise.all([
			task.action === 'create' ? undefined : request<Row>(url, { signal }),
			choicesFor(table, signal), Promise.all(links)
		]);
		return { row, choices, related };
	}, [app, task, table, url]));
	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	async function save(record?: Record<string, Value>) {
		setBusy(true);
		setIssue(undefined);
		try {
			await request<Row>(url + (action === 'disable' ? '/disable' : ''), {
				method: action === 'update' ? 'PATCH' : 'POST',
				headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record)
			});
			close(true);
			toast.success((action === 'disable' ? '已停用' : '已保存') + table.name);
		} catch (error) {
			setIssue(error.message);
			setBusy(false);
		}
	}

	const row = data?.row;
	return <dialog ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) { close(); } }}>
		<header><h2>{title}</h2><ActionButton icon="close" variant="ghost" title="关闭" disabled={busy} onClick={() => close()} /></header>
		<div className="dialog-body">
			{!data && !error && <p className="muted">正在加载…</p>}
			{data && (action === 'create' || action === 'update') &&
				<RecordForm app={app} forms={forms} table={table} choices={data.choices}
					initial={task.action === 'create' ? task.initial : row} busy={busy} submit={save} />}
			{data && row && action === 'detail' && <>
				<div className="identity"><h3>{caption(app, table, row)}</h3>
					<ActionButton icon="edit" onClick={() => open({ action: 'update', table, id: row.id })}>编辑</ActionButton>
				</div>
				<dl>{[...table.fields, fieldFor(table, 'createdAt')].map(field =>
					<div key={field.id}><dt>{field.label}</dt><dd>{valueOf(app, table, field, row, data.choices)}</dd></div>
				)}</dl>
				{data.related.map(({ child, field, rows }) => <section className="related" key={child.id + '.' + field.id}>
					<header><h3>{child.name} <small>{rows.length}</small></h3>
						<ActionButton icon="add" onClick={() => open({ action: 'create', table: child, initial: { [field.id]: row.id } })}>
							新增{child.name}
						</ActionButton>
					</header>
					{rows.length === 0 && <p className="muted">暂无{child.name}</p>}
					{rows.map(linked => <button key={linked.id} onClick={() => open({ action: 'detail', table: child, id: linked.id })}>
						<span>{caption(app, child, linked)}</span><small>{dateFormat.format(new Date(linked.createdAt))}</small>
					</button>)}
				</section>)}
			</>}
			{row && action === 'disable' && <>
				<p>确认停用「{caption(app, table, row)}」吗？已有记录将保留。</p>
				<footer><Button variant="outline" onClick={() => close()} disabled={busy}>取消</Button>
					<Button variant="destructive" onClick={() => save()} disabled={busy}>确认停用</Button></footer>
			</>}
			<Issue page={page} error={issue ?? error} />
		</div>
		<Toaster position="top-center" />
	</dialog>;
}

function RecordList({ app, forms, page }: Design & { page: AppPage }) {
	const table = tableFor(app, page.tableId);
	const [query, setQuery] = useState('');
	const [revision, setRevision] = useState(0);
	const [stack, setStack] = useState<Task[]>([]);
	const current = stack.at(-1);
	const open = (task: Task) => setStack(items => [...items, task]);
	const refresh = () => setRevision(value => value + 1);
	const { data, error } = useQuery(useCallback(async signal => {
		const [rows, choices] = await Promise.all([
			request<Row[]>(pathFor(table) + '?' + query, { signal }), choicesFor(table, signal)
		]);
		return { rows, choices };
	}, [table, query, revision]));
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
			<ActionButton icon="add" variant="default" size="default" onClick={() => open({ table, action: 'create' })}>新增{table.name}</ActionButton>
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
						return <tr key={row.id}>
							{page.display && <td data-label={table.name}><button className="record-link" onClick={detail}>{caption(app, table, row)}</button></td>}
							{columns.map(field => <td key={field.id} data-label={field.label}>{valueOf(app, table, field, row, data.choices)}</td>)}
							<td><div className="actions">
								<button onClick={detail}>详情</button>
								<button onClick={() => open({ table, action: 'update', id: row.id })}>编辑</button>
								{table.activeFieldId && row[table.activeFieldId] &&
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
				<p>{query ? '试试其他关键词或清除筛选条件' : '点击「新增' + table.name + '」创建第一条记录'}</p>
			</div>}
			{data && <footer>共 {data.rows.length} 条记录</footer>}
		</section>
		{current ? <RecordDialog key={stack.length} task={current} app={app} forms={forms} open={open} close={saved => {
			setStack(items => items.slice(0, -1));
			if (saved && pageFor(app, current.table).refresh) { refresh(); }
		}} /> : <Toaster position="top-center" />}
	</main>;
}

function ApplicationView({ app, forms }: Design) {
	const [page, setPage] = useState(app.pages[0]);
	return <div className="workspace">
		<aside>
			<div className="brand"><span><Icon name="layers" /></span>{app.name}</div>
			<nav aria-label="业务页面">{app.pages.map(item =>
				<button key={item.tableId} aria-current={item === page ? 'page' : undefined} onClick={() => setPage(item)}>
					<Icon name={tableFor(app, item.tableId).fields.some(field => field.reference) ? 'note' : 'table'} />
					{item.title}
				</button>
			)}</nav>
		</aside>
		{page && <RecordList key={page.tableId} app={app} forms={forms} page={page} />}
	</div>;
}

const root = createRoot(document.getElementById('root')!);
Promise.all([request<Application>('/api/schema'), request<Design['forms']>('/forms.json')]).then(
	([app, forms]) => {
		document.title = app.name;
		root.render(<ApplicationView app={app} forms={forms} />);
	},
	error => root.render(<p role="alert" className="issue">应用加载失败 · {error.message}</p>)
);
