/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from 'react';
import { visitPage, type Application, type Table } from '../../src/application';
import { sampleRows, type Choices, type Row, type Value } from './studio/RecordFields';

export type RecordTask = { table: Table } & (
	| { action: 'create'; initial?: Record<string, number> }
	| { action: 'detail'; id: number; transitionId?: string }
	| { action: 'update' | 'disable'; id: number }
);

export interface HistoryEntry {
	id: number;
	createdAt: string;
	member: string;
	organization: string;
	role: string;
	from: string;
	to: string;
	action: string;
}

export interface OrderItem {
	productId: number;
	quantity: number;
}

export interface Order {
	id: number;
	createdAt: string;
	member: string;
	totalCents: number;
	items: (OrderItem & { name: string; priceCents: number })[];
}

/** Parse decimal prices in yuan without multiplying a binary fraction by 100. */
export function priceCents(price: Value) {
	const [yuan, fraction = ''] = String(price).split('.');
	const cents = Number(yuan + fraction.padEnd(2, '0'));
	if (typeof price !== 'number' || !/^\d+(?:\.\d{1,2})?$/.test(String(price)) || !Number.isSafeInteger(cents) || cents <= 0) {
		throw new Error('商品单价须大于零，最多保留两位小数');
	}
	return cents;
}

/** The list, relationship picker and dialog share a single data source for a complete session. */
export interface Records {
	list(table: Table, query: string, signal: AbortSignal, fields?: readonly string[]): Promise<Row[]>;
	count(table: Table, signal: AbortSignal): Promise<number>;
	exportRows(table: Table, query: string, signal: AbortSignal): Promise<Row[]>;
	detail(table: Table, id: number, signal: AbortSignal): Promise<Row>;
	history(table: Table, id: number, signal: AbortSignal): Promise<HistoryEntry[]>;
	transition(table: Table, id: number, transitionId: string): Promise<Row>;
	orders(table: Table, signal: AbortSignal): Promise<Order[]>;
	favorites(table: Table, signal: AbortSignal): Promise<number[]>;
	setFavorite(table: Table, productId: number, favorite: boolean): Promise<number[]>;
	placeOrder(table: Table, order: { requestId: string; items: OrderItem[] }): Promise<Order>;
	write(task: Exclude<RecordTask, { action: 'detail' }>, record?: Record<string, Value>): Promise<Row>;
}

/** Ordinary edits and deactivation are locked after a record leaves its initial state. */
export function editableRecord({ workflow }: Table, row: Row) {
	return !workflow || row[workflow.fieldId] === workflow.initial;
}

/** The server already filters these transitions by role. Studio can walk the full design. */
export function availableTransitions({ workflow, activeFieldId }: Table, row: Row) {
	if (!workflow || (activeFieldId && !row[activeFieldId])) { return []; }
	return workflow.transitions.filter(step => step.from === row[workflow.fieldId]);
}

/** A design snapshot is already in memory. Never unmount the selected row for a loading state between edits. */
export function useQuery<T>(load: (signal: AbortSignal) => Promise<T>, snapshot?: T) {
	const [result, setResult] = useState<{ load: typeof load; data?: T; error?: string }>();
	useEffect(() => {
		if (snapshot !== undefined) { return; }
		const controller = new AbortController();
		load(controller.signal).then(data => {
			if (!controller.signal.aborted) { setResult({ load, data }); }
		}, error => {
			if (!controller.signal.aborted) { setResult({ load, error: error.message }); }
		});
		return () => controller.abort();
	}, [load, snapshot]);
	if (snapshot !== undefined) { return { data: snapshot, error: undefined }; }
	return result?.load === load ? result : { data: undefined, error: undefined };
}

/** Compare typed records with the same URL parameter strings used by the list and child links. */
function matches(row: Row, filters: URLSearchParams) {
	for (const [key, value] of filters) {
		if (key === 'q') {
			const text = value.toLowerCase();
			if (!Object.values(row).some(field => field !== null && String(typeof field === 'boolean' ? Number(field) : field).toLowerCase().includes(text))) {
				return false;
			}
		} else if (row[key] === null || String(row[key]) !== value) {
			return false;
		}
	}
	return true;
}

/**
 * Designer interaction stays in memory, including foreign-key lookups and mutations.
 * A new design or preview session discards these records. Server hooks never run in the designer.
 */
export function previewRecords(app: Application): Records & { initialRows: Choices } {
	const repeated = new Set<string>();
	for (const page of app.site?.pages ?? []) {
		visitPage(page.components[0], node => {
			if (node.props?.['data-view'] === 'cards') { repeated.add(node.props['data-collection'] as string); }
		});
	}
	const tables = new Map(app.tables.map(table => [table.id, sampleRows(table, repeated.has(table.id))]));
	const history = new Map<string, HistoryEntry[]>();
	const orders = new Map<string, Map<string, Order>>();
	const saved = new Map<string, Set<number>>();

	/** The preview member sees only active products in the current table, just like the API. */
	function favoriteIds(table: Table) {
		const selected = saved.get(table.id);
		return tables.get(table.id)!
			.filter(row => selected?.has(row.id) && (!table.activeFieldId || row[table.activeFieldId]))
			.map(row => row.id).sort((a, b) => a - b);
	}
	return {
		initialRows: Object.fromEntries(tables),
		async list(table, query, _signal, fields) {
			const filters = new URLSearchParams(query);
			const rows = tables.get(table.id)!.filter(row => matches(row, filters));
			if (!fields) { return rows; }
			return rows.map(row => ({
				id: row.id, createdAt: row.createdAt, ...Object.fromEntries(fields.map(id => [id, row[id]]))
			}));
		},
		async count(table) { return tables.get(table.id)!.length; },
		exportRows(table, query, signal) { return this.list(table, query, signal); },
		async detail(table, id) {
			return tables.get(table.id)!.find(row => row.id === id)!;
		},
		async history(table, id) {
			return history.get(table.id + '/' + id) ?? [];
		},
		async orders(table) {
			return [...orders.get(table.id)?.values() ?? []].reverse();
		},
		async favorites(table) {
			return favoriteIds(table);
		},
		async setFavorite(table, productId, favorite) {
			const selected = saved.get(table.id) ?? new Set<number>();
			if (favorite) {
				const row = tables.get(table.id)!.find(product => product.id === productId);
				if (!row || (table.activeFieldId && !row[table.activeFieldId])) { throw new Error('商品已下架'); }
				selected.add(productId);
			} else {
				selected.delete(productId);
			}
			saved.set(table.id, selected);
			return favoriteIds(table);
		},
		async placeOrder(table, { requestId, items }) {
			const submitted = orders.get(table.id) ?? new Map<string, Order>();
			const previous = submitted.get(requestId);
			const quantities = new Map(items.map(item => [item.productId, item.quantity]));
			if (!items.length || quantities.size !== items.length) { throw new Error('请选择商品，同一件商品仅可提交一次'); }
			if (previous) {
				if (previous.items.length !== items.length || previous.items.some(item => quantities.get(item.productId) !== item.quantity)) {
					throw new Error('订单明细已变更，请重新下单');
				}
				return previous;
			}

			// Check every line and build the receipt before changing any stock.
			const { nameField, priceField, stockField } = table.catalog!;
			const rows = tables.get(table.id)!;
			const products = new Map(rows.map(row => [row.id, row]));
			const lines = items.map(({ productId, quantity }) => {
				const row = products.get(productId);
				if (!row || (table.activeFieldId && !row[table.activeFieldId])) { throw new Error('商品已下架'); }
				if (!Number.isSafeInteger(quantity) || quantity < 1) { throw new Error('购买数量必须为正整数'); }
				const name = String(row[nameField]);
				if (quantity > Number(row[stockField])) { throw new Error(name + '库存不足'); }
				return { productId, quantity, name, priceCents: priceCents(row[priceField]) };
			});
			const totalCents = lines.reduce((sum, item) => sum + item.quantity * item.priceCents, 0);
			if (!Number.isSafeInteger(totalCents)) { throw new Error('订单金额超出范围'); }
			const order = { id: submitted.size + 1, createdAt: new Date().toISOString(), member: '预览', totalCents, items: lines };
			tables.set(table.id, rows.map(row => quantities.has(row.id)
				? { ...row, [stockField]: Number(row[stockField]) - quantities.get(row.id)! } : row));
			submitted.set(requestId, order);
			orders.set(table.id, submitted);
			return order;
		},
		async transition(table, id, transitionId) {
			const rows = tables.get(table.id)!;
			const index = rows.findIndex(row => row.id === id);
			const row = rows[index];
			const step = availableTransitions(table, row).find(item => item.id === transitionId);
			if (!step) { throw new Error('当前状态无法执行该流转操作'); }
			const role = app.access!.roles.find(item => item.id === step.roleId)!;
			const key = table.id + '/' + id;
			const entries = history.get(key) ?? [];
			history.set(key, [{
				id: entries.length + 1, createdAt: new Date().toISOString(),
				member: '预览', organization: '', role: role.name,
				from: step.from, to: step.to, action: step.name
			}, ...entries]);
			rows[index] = { ...row, [table.workflow!.fieldId]: step.to };
			return rows[index];
		},
		async write(task, record) {
			const { table } = task;
			const rows = tables.get(table.id)!;
			const previous = task.action === 'create' ? undefined : rows.find(row => row.id === task.id)!;
			if (previous && !editableRecord(table, previous)) { throw new Error('仅初始状态允许编辑或停用'); }
			if (table.workflow && record && Object.hasOwn(record, table.workflow.fieldId)) {
				throw new Error('请通过流转操作改变流程状态');
			}
			const values = task.action === 'disable' ? { [table.activeFieldId!]: false } : record!;
			const row: Row = previous ? { ...previous, ...values } : {
				id: rows.length + 1,
				createdAt: new Date().toISOString(),
				...Object.fromEntries(table.fields.map(field => [field.id, field.id === table.activeFieldId ? true : null])),
				...values
			};
			if (!previous && table.workflow) { row[table.workflow.fieldId] = table.workflow.initial; }
			if (table.catalog) {
				priceCents(row[table.catalog.priceField]);
				const stock = row[table.catalog.stockField];
				if (!Number.isSafeInteger(stock) || Number(stock) < 0) { throw new Error('库存必须为非负整数'); }
			}
			for (const field of table.fields) {
				const value = row[field.id];
				if (value !== null && field.unique && rows.some(other => other !== previous && other[field.id] === value)) {
					throw new Error(table.name + '的唯一字段值已存在');
				}
				if (field.reference && value !== null && value !== previous?.[field.id]) {
					const parent = tables.get(field.reference)!.find(item => item.id === value);
					if (!parent) { throw new Error('关联记录不存在 · ' + field.label); }
					for (const rule of app.rules) {
						if (rule.enabled && rule.tableId === table.id && rule.referenceId === field.id && !parent[rule.activeFieldId]) {
							throw new Error(rule.message);
						}
					}
				}
			}
			if (previous) { rows[rows.indexOf(previous)] = row; }
			else { rows.unshift(row); }
			return row;
		}
	};
}
