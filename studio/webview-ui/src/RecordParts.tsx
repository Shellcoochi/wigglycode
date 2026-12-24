/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { AppPage, Table } from '../../src/application';
import { availableTransitions, editableRecord, requiresOwnership, useQuery, type Records } from './applicationRecords';
import type { CollectionSource } from './Collections';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { downloadJson } from './download';
import { editorial, publicationStates } from './publication';
import { ActionButton, Icon } from './studio/controls';
import { caption, captionFields, fieldFor, FieldInput, pageFor, valueOf } from './studio/RecordFields';
import { SyncDialog } from './SyncDialog';

/** Both the table and its dialogs obey the same error presentation setting. */
export function Issue({ page, error }: { page: AppPage; error?: string }) {
	useEffect(() => {
		if (error && page.errorMode === 'toast') { toast.error(error); }
	}, [page, error]);
	return error && page.errorMode !== 'toast' ? <p className="issue" role="alert">{error}</p> : null;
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

/** A single search and cursor history follows the page, independent of component nesting. */
interface ListOptions {
	source: CollectionSource;
	table: Table;
	hasFilters: boolean;
	embedded?: boolean;
	startFilter?: boolean;
}

/** A new filter invalidates the previous query's cursor history. */
function useListControls(options: ListOptions) {
	const formId = useId();
	// The initial filter is a view preference. It never changes the server's access policy.
	const workflow = options.table.workflow;
	const [query, setQuery] = useState(() => options.startFilter && workflow
		? new URLSearchParams({ [workflow.fieldId]: workflow.initial }).toString() : '');
	const [cursors, setCursors] = useState<number[]>([]);
	/** A cursor identifies a position only within the filter that produced it. */
	function applyFilters(filters: string) {
		setCursors([]);
		setQuery(filters);
	}
	const page = pageFor(options.source.app, options.table);
	return { ...options, page, formId, query, applyFilters, cursors, setCursors };
}

const ListContext = createContext<ReturnType<typeof useListControls> | undefined>(undefined);

/** Preserve the form and table instances while filters, dialogs and the current page change. */
export function ListScope({ children, ...options }: ListOptions & { children: ReactNode }) {
	const controls = useListControls(options);
	return <ListContext.Provider value={controls}>{children}</ListContext.Provider>;
}

/** The form owns every filter even when the submit and reset buttons are in another container. */
export function RecordFilters({ style, ...identity }: PartProps) {
	const { formId, page, table, query, applyFilters, source, embedded } = useContext(ListContext)!;
	const { app, records, data, refresh, preview, allowed } = source;
	const [syncing, showSync] = useState(false);
	const submitted = new URLSearchParams(query);
	// Embedded pages can lack a management route. Use only the role-visible workflow field.
	const filters = embedded && table.workflow && !page.filters.includes(table.workflow.fieldId)
		? [...page.filters, table.workflow.fieldId] : page.filters;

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

	return <>
		<form className="record-filters" id={formId} {...identity} style={style} onSubmit={search} onReset={() => applyFilters('')}>
			<label className="search"><Icon name="search" /><Input type="search" name="q" placeholder={'搜索' + table.name} aria-label="搜索" /></label>
			{!embedded && editorial(table) && <select name="$status" aria-label="发布状态">
				<option value="">全部发布状态</option>
				{Object.entries(publicationStates).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
			</select>}
			{data && filters.map(id => {
				// Lookup refreshes remount the fields. A reset must also clear a previously applied default.
				const initial = submitted.get(id) ?? '';
				return <FieldInput key={id + '/' + initial} app={app} table={table} field={fieldFor(table, id)} filter choices={data} initial={initial} />;
			})}
			{!embedded && !!table.sources?.length && <ActionButton icon="refresh" onClick={() => showSync(true)}>数据同步</ActionButton>}
			{(!preview || records.actor) && allowed(table, 'export') && <ExportRecords key={query} table={table} records={records} query={query} />}
		</form>
		{syncing && <SyncDialog table={table} records={records} refresh={refresh} close={() => showSync(false)} demo={preview} />}
	</>;
}

/** Column overrides use the field ID, so manual ordering and role filtering cannot shift a style to a neighbour. */
function columnStyle(id: string) {
	const width = 'var(--table-width-' + id + ')';
	return { '--column-width': width, '--column-align': 'var(--table-align-' + id + ', var(--table-align, left))' } as CSSProperties;
}

/** Only a mounted table reads paged records. Other data components keep their own query contracts. */
export function RecordTable({ style, ...identity }: PartProps) {
	const { page, table, cursors, setCursors, query, source, embedded } = useContext(ListContext)!;
	const { app, records, open, revision, data: choices, error: lookupError, allowed, signedIn, samples } = source;
	const disable = allowed(table, 'disable');
	const update = allowed(table, 'update');
	const editions = !embedded && editorial(table);
	const before = cursors.at(-1);
	const pageSize = 30;
	// A style change must not replace the canvas rows with a loading state. The editorial
	// queue still needs the revision store to compute each article's publication status.
	const snapshot = samples && !editions ? { rows: samples[table.id], next: undefined } : undefined;
	const list = useQuery(useCallback(async signal => {
		const fields = new Set(['id', ...page.columns]);
		if (page.display) { captionFields(app, table).forEach(id => fields.add(id)); }
		if (table.activeFieldId) { fields.add(table.activeFieldId); }
		if (table.workflow) { fields.add(table.workflow.fieldId); }
		if (editions) { fields.add('$status'); }
		// Read one extra row to detect the next page. Exports use only the applied filters.
		const params = new URLSearchParams(query);
		params.set('$limit', String(pageSize + 1));
		if (before !== undefined) { params.set('$before', String(before)); }
		const rows = await records.list(table, params.toString(), signal, [...fields]);
		return { rows: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].id : undefined };
	}, [app, table, page, records, query, before, revision, editions]), snapshot);
	const data = choices && list.data && { ...list.data, choices };
	const error = list.error ?? lookupError;
	// A workflow action can move the last matching row out of a filtered page.
	useLayoutEffect(() => {
		if (before !== undefined && list.data?.rows.length === 0) { setCursors([]); }
	}, [before, list.data, setCursors]);
	const columns = page.columns.map(id => fieldFor(table, id));
	const actionsFirst = (style as Record<string, string> | undefined)?.['--table-actions'] === 'left';
	const heading = <th className="record-actions">操作</th>;
	return <div className="record-table" {...identity} style={embedded ? undefined : style}>
		<Issue page={page} error={error} />
		<div className="table-wrap">
			<table aria-label={page.title + '列表'}>
				<thead><tr>
					{actionsFirst && heading}
					{page.display && <th>{table.name}</th>}
					{editions && <th>发布状态</th>}
					{columns.map(field => <th key={field.id} data-column={field.id} title={field.label} style={columnStyle(field.id)}>{field.label}</th>)}
					{!actionsFirst && heading}
				</tr></thead>
				<tbody>{data?.rows.map(row => {
					const detail = () => open({ table, action: 'detail', id: row.id });
					const steps = availableTransitions(table, row);
					const direct = steps.length === 1 && (!signedIn || !requiresOwnership(steps[0]));
					const editable = editableRecord(table, row);
					const actions = <td className="record-actions">
						<div className="actions">
							<button onClick={detail}>{editions ? '版本与发布' : '详情'}</button>
							{direct && <button onClick={() => open({ table, action: 'detail', id: row.id, transitionId: steps[0].id })}>
								{steps[0].name}
							</button>}
							{steps.length > 1 && (!signedIn || !steps.some(requiresOwnership)) && <button onClick={detail}>处理</button>}
							{editable && update && !editorial(table) && <button onClick={() => open({ table, action: 'update', id: row.id })}>编辑</button>}
							{editable && allowed(table, 'enable') && table.activeFieldId && row[table.activeFieldId] === false &&
								<button onClick={() => open({ table, action: 'enable', id: row.id })}>重新启用</button>}
							{editable && disable && table.activeFieldId && row[table.activeFieldId] &&
								<button className="danger" onClick={() => open({ table, action: 'disable', id: row.id })}>停用</button>}
						</div>
					</td>;
					return <tr key={row.id}>
						{actionsFirst && actions}
						{page.display && <td data-label={table.name}><button className="record-link" onClick={detail}>{caption(app, table, row)}</button></td>}
						{editions && <td data-label="发布状态"><span className="edition-status" data-state={row.$status}>
							{publicationStates[row.$status as keyof typeof publicationStates]}
						</span></td>}
						{columns.map(field => <td key={field.id} data-column={field.id} data-label={field.label} style={columnStyle(field.id)}>
							{valueOf(app, table, field, row, data.choices)}
						</td>)}
						{!actionsFirst && actions}
					</tr>;
				})}</tbody>
			</table>
		</div>
		{!error && !data && <div className="empty">正在加载…</div>}
		{data && data.rows.length === 0 && <div className="empty">
			<div className="empty-art"><Icon name={query ? 'search' : 'note'} /></div>
			<h3>{query ? '未找到匹配记录' : '暂无' + table.name}</h3>
			{query && <p>试试其他关键词或清除筛选条件</p>}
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
	</div>;
}

type PartProps = { 'data-renderer-id'?: string; 'data-record-part'?: 'filters' | 'table'; style?: CSSProperties };

/** Use native form association so moving a button does not change its keyboard or submit behaviour. */
export function RecordButton(props: ComponentProps<typeof Button> & { 'data-record-part': 'query' | 'reset' | 'refresh' }) {
	const { formId, hasFilters, setCursors, source } = useContext(ListContext)!;
	const { refresh, samples } = source;
	const part = props['data-record-part'];
	if (part === 'refresh') {
		return <Button {...props} title="刷新列表" type="button" onClick={() => { setCursors([]); refresh(); }}>
			<Icon name="refresh" />{props.children}
		</Button>;
	}
	if (!hasFilters && !samples) { return null; }
	return <Button {...props} type={part === 'query' ? 'submit' : 'reset'} form={formId} />;
}

/** A collection owns only its query and rows. Rendering another route's layout here would recurse. */
export function EmbeddedTable({ table, source, style, startFilter }: Pick<ListOptions, 'table' | 'source' | 'startFilter'> & { style?: CSSProperties }) {
	return <ListScope table={table} source={source} hasFilters embedded startFilter={startFilter}>
		<div className="records">
			<div className="toolbar">
				<RecordFilters />
				<RecordButton data-record-part="query" variant="secondary">查询</RecordButton>
				<RecordButton data-record-part="reset" variant="ghost">清除筛选</RecordButton>
				<RecordButton data-record-part="refresh" variant="ghost">刷新列表</RecordButton>
			</div>
			<RecordTable style={style} />
		</div>
	</ListScope>;
}
