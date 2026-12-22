/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, type ComponentProps } from 'react';
import { visitPage, type Application } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import type { RecordTask } from './applicationRecords';
import { Container } from './components/web-designer/material/container/container';
import { Shop } from './Shop';
import { ActionButton } from './studio/controls';
import { caption, fieldFor, pageFor, tableFor, valueOf, type Choices, type Row } from './studio/RecordFields';

/** Collect only the tables on the current page, once each, including displayed foreign keys. */
export function collectionTables(app: Application, page: PageSchema): Set<string> {
	const ids = new Set<string>();
	visitPage(page.components[0], node => {
		const id = node.props?.['data-collection'];
		if (typeof id === 'string') {
			ids.add(id);
			if (node.props?.['data-view'] !== 'metric') {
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
	if (view === 'shop') { return <Shop app={app} table={table} data={data} refresh={refresh} />; }
	const rows = data[table.id];
	if (view === 'metric') {
		return <div className="site-metric"><span>{table.name}</span><strong>{rows.length}</strong></div>;
	}
	if (!rows.length) { return <p className="muted">暂无{table.name}</p>; }
	const group = view === 'board' ? fieldFor(table, props['data-group']!) : undefined;
	const columns = pageFor(app, table).columns.filter(id => id !== group?.id).map(id => fieldFor(table, id));
	const cards = (items: Row[]) => items.map(row =>
		<button key={row.id} className="site-card" onClick={() => open({ action: 'detail', table, id: row.id })}>
			<strong>{caption(app, table, row)}</strong>
			{columns.map(field => <span key={field.id}>
				<span className="muted">{field.label}</span>
				<span>{valueOf(app, table, field, row, data)}</span>
			</span>)}
		</button>);
	if (!group) { return <div className="site-cards">{cards(rows)}</div>; }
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
	Container(props: ComponentProps<typeof Container> & Binding) {
		return props['data-collection'] ? <Container {...props}><Collection {...props} /></Container> : <Container {...props} />;
	}
};
