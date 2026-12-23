/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { visitPage, type Application, type Table } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import { editableRecord, priceCents, type Records, type RecordTask } from './applicationRecords';
import { DashboardChart } from './DashboardChart';
import type { AggregateQuery } from '../../src/dashboard';
import { Button } from './components/web-designer/material/button/button';
import { Container } from './components/web-designer/material/container/container';
import { Text } from './components/web-designer/material/text/text';
import { money, ProductAction, Shop } from './Shop';
import { ActionButton } from './studio/controls';
import { caption, captionFields, fieldFor, pageFor, tableFor, valueOf, type Choices, type Row } from './studio/RecordFields';

/** Merge the fields used by cards on this page. Metrics never request rows.
 * A reference only adds its caption fields, without following references recursively. */
export function collectionQueries(app: Application, page: PageSchema) {
	const rows = new Map<string, Set<string>>();
	const counts = new Set<string>();
	function columns(id: string) {
		if (!rows.has(id)) { rows.set(id, new Set(['id'])); }
		return rows.get(id)!;
	}
	function include(table: Table, id: string) {
		columns(table.id).add(id);
		const { reference } = fieldFor(table, id);
		if (reference) {
			for (const key of captionFields(app, tableFor(app, reference))) { columns(reference).add(key); }
		}
	}
	visitPage(page.components[0], (node, card) => {
		const props = node.props;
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
		const fields = columns(id);
		const table = tableFor(app, id);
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
	return { rows, counts };
}

interface CollectionSource {
	app: Application;
	records: Records;
	samples?: Choices;
	revision: number;
	data?: Choices;
	totals?: Record<string, number>;
	error?: string;
	allowed: (table: Table, action: 'create' | 'update') => boolean;
	open: (task: RecordTask) => void;
	refresh: () => void;
}

export const CollectionContext = createContext<CollectionSource | undefined>(undefined);

interface Binding {
	'data-collection': string;
	'data-view': 'metric' | 'cards' | 'board' | 'shop' | 'chart';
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
function CardText(props: ComponentProps<typeof Text> & { 'data-field'?: string; 'data-label'?: boolean; 'data-detail'?: boolean }) {
	const card = useContext(CardContext);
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
}) {
	const source = useContext(CollectionContext)!;
	const card = useContext(CardContext);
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

/** Keep record titles, dates, status labels and relation captions identical to the business list. */
function Collection(props: Binding) {
	const { app, data, totals, error, open, refresh, records, samples, revision } = useContext(CollectionContext)!;
	const table = tableFor(app, props['data-collection']);
	const view = props['data-view'];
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
		return <div className="site-metric"><span>{table.name}</span><strong>{totals![table.id]}</strong></div>;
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
	Text: CardText,
	Button: CardButton,
	Container(props: ComponentProps<typeof Container> & Binding) {
		return props['data-collection'] ? <Container {...props}><Collection {...props} /></Container> : <Container {...props} />;
	}
};
