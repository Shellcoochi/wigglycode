/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { visitPage, type Application, type AppPage, type Table } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import { editableRecord, priceCents, useQuery, type Records, type RecordTask } from './applicationRecords';
import { DisplayData, Glyph } from './DisplayData';
import { DashboardChart } from './DashboardChart';
import type { AggregateQuery } from '../../src/dashboard';
import { Button } from './components/web-designer/material/button/button';
import { Container } from './components/web-designer/material/container/container';
import { Text } from './components/web-designer/material/text/text';
import { EmbeddedTable, RecordButton, RecordFilters, RecordTable } from './RecordParts';
import { money, ProductAction, Shop } from './Shop';
import { ActionButton } from './studio/controls';
import { caption, captionFields, fieldFor, pageFor, tableFor, valueOf, type Choices, type Row } from './studio/RecordFields';

const cardPageSize = 12;
type CardLoader = (records: Records, signal: AbortSignal, before?: number) => Promise<Row[]>;

/** Merge the fields used by cards on this page. Metrics never request rows.
 * A reference only adds its caption fields, without following references recursively. */
export function collectionQueries(app: Application, page: PageSchema, binding?: AppPage) {
	const rows = new Map<string, Set<string>>();
	const counts = new Set<string>();
	const fullTables = new Set<string>();
	const parts = new Set<string>();
	function columns(id: string) {
		if (!rows.has(id)) { rows.set(id, new Set(['id'])); }
		return rows.get(id)!;
	}
	/** Foreign keys used by a filter, the current page of records and a card share one lookup. */
	function includeReference(table: Table, id: string, filter = false) {
		const { reference } = fieldFor(table, id);
		if (reference) {
			fullTables.add(reference);
			const target = tableFor(app, reference);
			for (const key of captionFields(app, target)) { columns(reference).add(key); }
			if (filter && target.activeFieldId) { columns(reference).add(target.activeFieldId); }
		}
	}
	function include(table: Table, id: string) {
		columns(table.id).add(id);
		includeReference(table, id);
	}
	visitPage(page.components[0], (node, card) => {
		const props = node.props;
		const part = props?.['data-record-part'];
		if (typeof part === 'string') { parts.add(part); }
		if (card) {
			const table = tableFor(app, card.props!['data-collection'] as string);
			const field = props?.['data-field'];
			if (typeof field === 'string') { include(table, field); }
			if (props?.['data-edit'] && table.workflow) { columns(table.id).add(table.workflow.fieldId); }
		}
		const id = props?.['data-collection'];
		if (typeof id !== 'string') { return; }
		const view = props!['data-view'];
		if (view === 'metric') { counts.add(id); return; }
		// Charts fetch only aggregate buckets until a specific branch is opened.
		if (view === 'chart') { return; }
		const table = tableFor(app, id);
		// A table owns a paged query. Only its related labels and filter choices are shared.
		if (view === 'table') {
			const page = pageFor(app, table);
			page.columns.forEach(key => includeReference(table, key));
			page.filters.forEach(key => includeReference(table, key, true));
			return;
		}
		const fields = columns(id);
		if (view !== 'cards') { fullTables.add(id); }
		if (view === 'board') {
			for (const key of captionFields(app, table)) { fields.add(key); }
			for (const key of pageFor(app, table).columns) { include(table, key); }
			include(table, props!['data-group'] as string);
		}
		if (view === 'shop') {
			for (const key of Object.values(table.catalog!)) { fields.add(key); }
			if (table.activeFieldId) { fields.add(table.activeFieldId); }
		}
	});
	if (binding) {
		const table = tableFor(app, binding.tableId);
		if (parts.has('filters')) { binding.filters.forEach(id => includeReference(table, id, true)); }
		if (parts.has('table')) { binding.columns.forEach(id => includeReference(table, id)); }
	}
	// Resolve after visiting the entire page. A later board, shop or foreign key can
	// require every row of a table already encountered in an ordinary card list.
	const cardLoaders = new Map<string, CardLoader>();
	for (const [id, fields] of rows) {
		if (fullTables.has(id)) { continue; }
		const table = tableFor(app, id);
		cardLoaders.set(id, (records, signal, before) => {
			const params = new URLSearchParams({ $limit: String(cardPageSize + 1) });
			if (before !== undefined) { params.set('$before', String(before)); }
			return records.list(table, params.toString(), signal, [...fields]);
		});
	}
	return { rows, counts, cardLoaders, parts };
}

/** Shared page state for cards, dashboard views and independently paged table components. */
export interface CollectionSource {
	app: Application;
	records: Records;
	samples?: Choices;
	revision: number;
	data?: Choices;
	totals?: Record<string, number>;
	cardLoaders?: ReadonlyMap<string, CardLoader>;
	error?: string;
	preview: boolean;
	signedIn: boolean;
	allowed: (table: Table, action: 'create' | 'update' | 'disable' | 'enable' | 'export') => boolean;
	open: (task: RecordTask) => void;
	refresh: () => void;
}

export const CollectionContext = createContext<CollectionSource | undefined>(undefined);

interface Binding {
	'data-collection': string;
	'data-start-filter'?: boolean;
	'data-view': 'metric' | 'cards' | 'board' | 'shop' | 'chart' | 'table';
	style?: CSSProperties;
	'data-chart'?: 'bars' | 'table';
	'data-operation'?: AggregateQuery['op'];
	'data-drill'?: string;
	'data-measure'?: string;
	'data-group'?: string;
	'data-columns'?: number;
	'data-favorites'?: boolean;
	children?: ReactNode;
}

/** The same design nodes repeat for every record. Only values and action targets vary by row. */
interface CardRecord {
	app: Application;
	table: Table;
	row: Row;
	data: Choices;
	open: CollectionSource['open'];
	product: boolean;
}

const CardContext = createContext<CardRecord | undefined>(undefined);

/** Both entry points use the enclosing row, never the value displayed by a bound field. */
function openCardDetail({ open, table, row }: CardRecord) {
	open({ action: 'detail', table, id: row.id });
}

/** Preserve the heading or paragraph and its node ID. The native button handles Enter and Space. */
function CardText(props: ComponentProps<typeof Text> & {
	'data-field'?: string; 'data-label'?: boolean; 'data-detail'?: boolean;
	'data-renderer-id': string; 'data-record-part'?: 'filters' | 'table';
}) {
	const card = useContext(CardContext);
	const part = props['data-record-part'];
	if (part) {
		const Component = part === 'filters' ? RecordFilters : RecordTable;
		return <Component data-record-part={part} data-renderer-id={props['data-renderer-id']} style={props.style} />;
	}
	const id = props['data-field'];
	const detail = props['data-detail'];
	if (!id && !detail) { return <Text {...props} />; }
	const { app, table, row, data } = card!;
	const field = id && fieldFor(table, id);
	const content = field && card!.product && field.id === table.catalog!.priceField
		? money(priceCents(row[field.id])) : field ? valueOf(app, table, field, row, data) : props.children;
	return <Text {...props}>
		{field && props['data-label'] && <span className="muted">{field.label}</span>}
		{detail
			? <button type="button" className="site-text-detail" aria-haspopup="dialog" onClick={() => openCardDetail(card!)}>{content}</button>
			: <span>{content}</span>}
	</Text>;
}

/** A create button can stand alone. Edit and detail always use this copy's record, never the first row. */
function CardButton(props: ComponentProps<typeof Button> & {
	'data-detail'?: boolean; 'data-shop-action'?: 'cart' | 'favorite'; 'data-create'?: string; 'data-edit'?: boolean;
	'data-record-part'?: 'query' | 'reset' | 'refresh';
}) {
	const source = useContext(CollectionContext)!;
	const card = useContext(CardContext);
	const part = props['data-record-part'];
	if (part) { return <RecordButton {...props} data-record-part={part} />; }
	const create = props['data-create'];
	if (create) {
		const table = tableFor(source.app, create);
		if (!source.allowed(table, 'create')) { return null; }
		return <Button {...props} type="button" aria-haspopup="dialog" onClick={() => source.open({ action: 'create', table })} />;
	}
	if (props['data-edit']) {
		const { table, row, open } = card!;
		if (!source.allowed(table, 'update') || !editableRecord(table, row)) { return null; }
		return <Button {...props} type="button" aria-haspopup="dialog" onClick={() => open({ action: 'update', table, id: row.id })} />;
	}
	const action = props['data-shop-action'];
	if (action) { return <ProductAction {...props} table={card!.table} row={card!.row} action={action} />; }
	if (!props['data-detail']) { return <Button {...props} />; }
	return <Button {...props} type="button" aria-haspopup="dialog" onClick={() => openCardDetail(card!)} />;
}

/** Lists sharing a table reuse its first page. A later cursor belongs to this list only.
 * Store cursor IDs instead of accumulating every visited set of cards. */
function PagedCards({ table, first, load, children }: {
	table: Table;
	first: Row[];
	load: CardLoader;
	children: (rows: Row[]) => ReactNode;
}) {
	const { records } = useContext(CollectionContext)!;
	const [cursors, setCursors] = useState<number[]>([]);
	const [retry, setRetry] = useState(0);
	const before = cursors.at(-1);
	const { data, error } = useQuery(useCallback(signal => load(records, signal, before),
		[load, records, before, retry]), before === undefined ? first : undefined);
	const next = data && data.length > cardPageSize ? data[cardPageSize - 1].id : undefined;
	return <>
		{error ? <p className="issue" role="alert">{error} <ActionButton icon="refresh" onClick={() => setRetry(retry + 1)}>重试</ActionButton></p>
			: !data ? <p className="muted" role="status">正在加载{table.name}…</p>
				: data.length ? children(data.slice(0, cardPageSize)) : <p className="muted">本页暂无{table.name}</p>}
		<div className="record-pager" role="group" aria-label={table.name + '翻页'}>
			<span role="status">第 {cursors.length + 1} 页</span>
			<Button type="button" size="sm" variant="ghost" disabled={!cursors.length} onClick={() => setCursors([])}>首页</Button>
			<Button type="button" size="sm" variant="outline" disabled={!cursors.length} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</Button>
			<Button type="button" size="sm" variant="outline" disabled={next === undefined} onClick={() => setCursors([...cursors, next!])}>下一页</Button>
		</div>
	</>;
}

/** Keep record titles, dates, status labels and relation captions identical to the business list. */
function Collection(props: Binding) {
	const source = useContext(CollectionContext)!;
	const { app, data, totals, cardLoaders, error, open, refresh, records, samples, revision } = source;
	const table = tableFor(app, props['data-collection']);
	const view = props['data-view'];
	if (view === 'table') {
		return <EmbeddedTable key={table.id} startFilter={props['data-start-filter']} source={source} table={table} style={props.style} />;
	}
	if (view === 'chart') {
		return <DashboardChart key={JSON.stringify([table.id, props['data-group'], props['data-drill'], props['data-measure'], props['data-operation']])}
			app={app} table={table} open={open} records={records} sample={samples?.[table.id]} revision={revision}
			group={props['data-group']!} drill={props['data-drill']} field={props['data-measure']}
			op={props['data-operation']!} bars={props['data-chart'] === 'bars'} />;
	}
	if (error) {
		return <div role="alert" className="issue">{error} <ActionButton icon="refresh" onClick={refresh}>重新加载</ActionButton></div>;
	}
	if (!data) { return <p className="muted">正在加载{table.name}…</p>; }
	if (view === 'metric') {
		return <div className="site-metric"><span>{table.name} · 总记录数</span><strong>{totals![table.id]}</strong></div>;
	}
	const rows = data[table.id];
	if (view === 'cards' || view === 'shop') {
		const style = { '--card-columns': props['data-columns'] } as CSSProperties;
		// The shop controls visibility and checkout. Its item tree is identical to every other card.
		const items = (visible: Row[]) => <ul className="site-cards" style={style} aria-label={table.name}>
			{visible.map(row => <li key={row.id} className="site-card-item" data-record-id={row.id}>
				<CardContext.Provider value={{ app, table, row, data, open, product: view === 'shop' }}>{props.children}</CardContext.Provider>
			</li>)}
		</ul>;
		if (view === 'shop') {
			return <Shop table={table} rows={rows} refresh={refresh} columns={props['data-columns']} favoritesOnly={props['data-favorites']}>
				{items}
			</Shop>;
		}
		const load = cardLoaders?.get(table.id);
		if (load && rows.length > cardPageSize) {
			return <PagedCards table={table} first={rows} load={load}>{items}</PagedCards>;
		}
		return rows.length ? items(rows) : <p className="muted">暂无{table.name}</p>;
	}
	if (!rows.length) { return <p className="muted">暂无{table.name}</p>; }
	const group = fieldFor(table, props['data-group']!);
	const columns = pageFor(app, table).columns.filter(id => id !== group.id).map(id => fieldFor(table, id));
	const cards = (items: Row[]) => items.map(row =>
		<button key={row.id} className="site-card" onClick={() => open({ action: 'detail', table, id: row.id })}>
			<strong>{caption(app, table, row)}</strong>
			{columns.map(field => <span key={field.id}>
				<span className="muted">{field.label}</span>
				<span>{valueOf(app, table, field, row, data)}</span>
			</span>)}
		</button>);
	return <div className="site-board" aria-label={table.name + ' · ' + group.label}>
		{[...Map.groupBy(rows, row => row[group.id])].map(([key, items]) =>
			<section key={JSON.stringify(key)}>
				<h3>{key === null ? '未分组' : valueOf(app, table, group, items[0], data)} <small>{items.length}</small></h3>
				{cards(items)}
			</section>)}
	</div>;
}

/** Maintain the original Container and renderer ID, including through loading and errors. */
export const collectionComponents = {
	DisplayData, Glyph,
	Text: CardText,
	Button: CardButton,
	Container(props: ComponentProps<typeof Container> & Binding) {
		return props['data-collection'] ? <Container {...props}><Collection {...props} /></Container> : <Container {...props} />;
	}
};
