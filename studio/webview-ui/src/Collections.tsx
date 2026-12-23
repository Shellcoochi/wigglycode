/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { visitPage, type Application, type Table } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import { priceCents, type RecordTask } from './applicationRecords';
import { Button } from './components/web-designer/material/button/button';
import { Container } from './components/web-designer/material/container/container';
import { Text } from './components/web-designer/material/text/text';
import { money, ProductAction, Shop } from './Shop';
import { ActionButton } from './studio/controls';
import { caption, fieldFor, pageFor, tableFor, valueOf, type Choices, type Row } from './studio/RecordFields';

/** Collect only the tables on the current page, once each, including displayed foreign keys. */
export function collectionTables(app: Application, page: PageSchema): Set<string> {
	const ids = new Set<string>();
	visitPage(page.components[0], (node, card) => {
		// Cards own their field selection, including fields nested inside layout containers.
		const field = node.props?.['data-field'];
		if (card && typeof field === 'string') {
			const table = tableFor(app, card.props!['data-collection'] as string);
			const { reference } = fieldFor(table, field);
			if (reference) { ids.add(reference); }
		}
		const id = node.props?.['data-collection'];
		if (typeof id === 'string') {
			ids.add(id);
			if (node.props?.['data-view'] === 'board') {
				const table = tableFor(app, id);
				const visible = new Set([...pageFor(app, table).columns, node.props?.['data-group']]);
				for (const field of table.fields) {
					if (field.reference && visible.has(field.id)) { ids.add(field.reference); }
				}
			}
		}
	});
	return ids;
}

interface CollectionSource {
	app: Application;
	data?: Choices;
	error?: string;
	open: (task: RecordTask) => void;
	refresh: () => void;
}

export const CollectionContext = createContext<CollectionSource | undefined>(undefined);

interface Binding {
	'data-collection': string;
	'data-view': 'metric' | 'cards' | 'board' | 'shop';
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

/** A detail action is local to this instance. Ordinary page links keep their delegated navigation. */
function CardButton(props: ComponentProps<typeof Button> & { 'data-detail'?: boolean; 'data-shop-action'?: 'cart' | 'favorite' }) {
	const card = useContext(CardContext);
	const action = props['data-shop-action'];
	if (action) { return <ProductAction {...props} table={card!.table} row={card!.row} action={action} />; }
	if (!props['data-detail']) { return <Button {...props} />; }
	return <Button {...props} type="button" onClick={() => openCardDetail(card!)} />;
}

/** Keep record titles, dates, status labels and relation captions identical to the business list. */
function Collection(props: Binding) {
	const { app, data, error, open, refresh } = useContext(CollectionContext)!;
	const table = tableFor(app, props['data-collection']);
	const view = props['data-view'];
	if (error) {
		return <div role="alert" className="issue">{error} <ActionButton icon="refresh" onClick={refresh}>重新加载</ActionButton></div>;
	}
	if (!data) { return <p className="muted">正在加载{table.name}…</p>; }
	const rows = data[table.id];
	if (view === 'metric') {
		return <div className="site-metric"><span>{table.name}</span><strong>{rows.length}</strong></div>;
	}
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
