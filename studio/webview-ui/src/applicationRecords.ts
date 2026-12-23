/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { organizationPath } from '../../src/access';
import { fieldIssue, shippingIssue, type Shipping } from '../../runtime/projection.mjs';
import { useEffect, useState } from 'react';
import { pageDocuments, tablePageId, visitPage, type Application, type Table } from '../../src/application';
import { autofillFields } from '../../src/formEvents';
import { editorial, previewEditions, type Decision, type Versions } from './publication';
import type { SyncRequest, SyncRun } from '../../src/syncFiles';
import { assignedValues, dependsOn, lookupProblem } from './formLookups';
import type { AggregateBucket, AggregateQuery } from '../../src/dashboard';
import { fieldFor, sampleRows, type Choices, type Row, type Value } from './studio/RecordFields';

export type RecordTask = { table: Table } & (
	| { action: 'create'; initial?: Record<string, number> }
	| { action: 'detail'; id: number; transitionId?: string }
	| { action: 'update' | 'disable' | 'enable'; id: number }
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
	changes?: Record<string, Value>;
}

export interface OrderItem {
	productId: number;
	quantity: number;
}

export type Fulfillment =
	| { action: 'pay' | 'refund'; reference: string; amountCents: number }
	| { action: 'ship'; reference: string }
	| { action: 'cancel' };

interface OrderEvent {
	action: Fulfillment['action'];
	amountCents: number;
	createdAt: string;
	reference?: string | null;
	actor?: string;
	channel?: 'staff' | 'callback';
}

export interface Order {
	shipping?: Shipping;
	id: number;
	createdAt: string;
	member: string;
	totalCents: number;
	items: (OrderItem & { name: string; priceCents: number })[];
	events: OrderEvent[];
}

/** Each full-order action is terminal for that operation, including stock reversal. */
export function nextOrderActions(order: Order): Fulfillment['action'][] {
	switch (order.events.at(-1)?.action) {
		case undefined: return ['pay', 'cancel'];
		case 'pay': return ['ship', 'refund'];
		case 'ship': return ['refund'];
		case 'refund': case 'cancel': return [];
	}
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

export interface Assignment { step: string; name: string | null; mine: boolean }
export interface PreviewActor { id: string; organization: string; role: string; name: string }

/** The list, relationship picker and dialog share a single data source for a complete session. */
export interface Records {
	actor?: PreviewActor;
	/** In a designer session site pages read live editions while the management page sees drafts. */
	reading?: boolean;
	versions(table: Table, id: number, signal: AbortSignal, selected?: number): Promise<Versions>;
	decide(table: Table, id: number, decision: Decision): Promise<Versions>;
	syncRuns(table: Table, signal: AbortSignal): Promise<SyncRun[]>;
	synchronize(table: Table, input: SyncRequest): Promise<SyncRun>;
	list(table: Table, query: string, signal: AbortSignal, fields?: readonly string[]): Promise<Row[]>;
	count(table: Table, signal: AbortSignal): Promise<number>;
	aggregate(table: Table, query: AggregateQuery, signal: AbortSignal): Promise<AggregateBucket[]>;
	exportRows(table: Table, query: string, signal: AbortSignal): Promise<Row[]>;
	detail(table: Table, id: number, signal: AbortSignal): Promise<Row>;
	history(table: Table, id: number, signal: AbortSignal): Promise<HistoryEntry[]>;
	assignment(table: Table, id: number, signal: AbortSignal): Promise<Assignment | null>;
	assign(table: Table, id: number, previous: Assignment, name: string): Promise<Assignment>;
	actions(table: Table, id: number, signal: AbortSignal): Promise<string[]>;
	transition(table: Table, id: number, transitionId: string, fields?: Record<string, Value>): Promise<Row>;
	orders(table: Table, signal: AbortSignal): Promise<Order[]>;
	fulfill(table: Table, orderId: number, operation: Fulfillment): Promise<void>;
	favorites(table: Table, signal: AbortSignal): Promise<number[]>;
	setFavorite(table: Table, productId: number, favorite: boolean): Promise<number[]>;
	placeOrder(table: Table, order: { requestId: string; items: OrderItem[]; shipping?: Shipping }): Promise<Order>;
	write(task: Exclude<RecordTask, { action: 'detail' }>, record?: Record<string, Value>): Promise<Row>;
}

/** Ordinary edits and deactivation are locked after a record leaves its initial state. */
export function editableRecord({ workflow }: Table, row: Row) {
	return !workflow || row[workflow.fieldId] === workflow.initial;
}

/** Only the server knows which member and organization own this record. */
export function requiresOwnership(step: NonNullable<Table['workflow']>['transitions'][number]) {
	return step.handler === 'owner' || step.handler === 'organization';
}

/** The projected workflow defines role actions. A live session may narrow these further per record. */
export function availableTransitions({ workflow, activeFieldId }: Table, row: Row, allowed?: string[]) {
	if (!workflow || (activeFieldId && !row[activeFieldId])) { return []; }
	return workflow.transitions.filter(step => step.from === row[workflow.fieldId] && (!allowed || allowed.includes(step.id)));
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
		} else if (key === '$null') {
			if (row[value] !== null) { return false; }
		} else if (row[key] === null || String(row[key]) !== value) {
			return false;
		}
	}
	return true;
}

/** Preview mirrors SQLite. COUNT includes every record, numeric functions skip null operands. */
export function previewSummary(rows: Row[], { group, op, field, filters }: AggregateQuery): AggregateBucket[] {
	const conditions = new URLSearchParams(filters);
	const buckets = Map.groupBy(rows.filter(row => matches(row, conditions)), row => row[group]);
	if (buckets.size > 200) { throw new Error('分组超过 200 项，请缩小筛选范围或更换分组字段'); }
	return [...buckets].map(([key, items]) => {
		if (typeof key === 'string' && new Blob([key]).size > 1024) {
			throw new Error('分组值超过 1024 字节，请改用较短的分组字段');
		}
		const count = items.length;
		if (op === 'count') { return { key, count, value: count }; }
		const values = items.map(row => row[field!]).filter(value => typeof value === 'number');
		if (!values.length) { return { key, count, value: null }; }
		const result = values.reduce((a, b) => op === 'max' ? Math.max(a, b) : op === 'min' ? Math.min(a, b) : a + b);
		const value = op === 'avg' ? result / values.length : result;
		if (!Number.isFinite(value)) { throw new Error('统计值超出数值范围'); }
		return { key, count, value };
	}).sort((a, b) => ((b.value ?? -Infinity) - (a.value ?? -Infinity)) ||
		(a.key === b.key ? 0 : a.key === null || b.key !== null && a.key < b.key ? -1 : 1));
}

/**
 * Designer interaction stays in memory, including foreign-key lookups and mutations.
 * A new design or preview session discards these records. Server hooks never run in the designer.
 */
export function previewRecords(app: Application, startEmpty = false, designPage?: string): Records & { initialRows: Choices } {
	const repeated = new Set<string>();
	for (const { document, owner } of pageDocuments(app)) {
		const selected = designPage === (owner ? tablePageId(owner.tableId) : document.meta.id);
		visitPage(document.components[0], node => {
			const view = node.props?.['data-view'];
			if (view === 'cards' || view === 'chart' || view === 'table' && selected) {
				repeated.add(node.props!['data-collection'] as string);
			}
		});
	}
	// Match the runtime's descending record order before the canvas and paged cards share the samples.
	const tables = new Map(app.tables.map(table => {
		// Show alternating rows in the editor without changing the preview session's starting records.
		const repeat = repeated.has(table.id) || designPage === tablePageId(table.id);
		const rows = startEmpty ? [] : sampleRows(table, repeat);
		if (repeat && !table.catalog) { rows.reverse(); }
		return [table.id, rows];
	}));
	const editions = previewEditions(tables);
	const definitions = new Map(app.tables.map(table => [table.id, table]));
	// Sample rows are fixtures. Only rows created during the session have a simulated owner.
	const assigned = new Map<string, string>();
	function eligible(table: Table, id: number, actor: PreviewActor | undefined, step: NonNullable<Table['workflow']>['transitions'][number]) {
		const owner = ownerOf(table, id);
		return !actor || !owner || (step.handler === 'owner' ? owner.id === actor.id : step.handler !== 'organization' || owner.organization === actor.organization);
	}
	const owners = new Map<string, PreviewActor>();
	const ownerOf = (table: Table, id: number) => owners.get(table.id + '/' + id);
	function visible(table: Table, id: number, actor?: PreviewActor) {
		const owner = ownerOf(table, id);
		if (!actor) { return true; }
		const grant = app.access!.roles.find(role => role.id === actor.role)!.grants.find(grant => grant.pageId === tablePageId(table.id));
		if (grant?.pendingOnly) {
			const original = definitions.get(table.id)!;
			const row = tables.get(table.id)!.find(item => item.id === id)!;
			const handler = assigned.get(table.id + '/' + id);
			return owner?.organization === actor.organization && (!handler || handler === actor.name) &&
				availableTransitions(original, row).some(step => step.assignment && step.roleId === actor.role);
		}
		if (!owner) { return true; }
		const scope = grant?.scope;
		if (scope === 'own') { return owner.id === actor.id; }
		if (scope === 'organization') { return owner.organization === actor.organization; }
		if (scope === 'subtree') {
			const organizations = new Map(app.access!.organizations.map(org => [org.id, org]));
			return organizationPath(organizations, organizations.get(owner.organization)!).has(actor.organization);
		}
		return true;
	}
	/** All roles share sample rows, but only the projected fields may participate in searches and details.
	 * The public schema omits publication settings. Resolve live editions from the full design first. */
	function visibleRows(table: Table, reading?: boolean, actor?: PreviewActor): Row[] {
		const original = definitions.get(table.id)!;
		const rows = editions.rows(original, reading || !editorial(table)).filter(row => visible(table, row.id, actor));
		if (original.fields.length === table.fields.length) { return rows; }
		return rows.map(row => ({
			id: row.id, createdAt: row.createdAt,
			...Object.fromEntries(table.fields.map(field => [field.id, row[field.id]]))
		}));
	}
	// Seed dependent inputs from a real preview row so first-run edits have a valid match.
	for (const table of app.tables) {
		for (const lookup of table.form?.lookups ?? []) {
			const sources = tables.get(lookup.tableId)!;
			for (const row of tables.get(table.id)!) {
				const source = sources.find(item => item[lookup.match] === row[lookup.field]) ?? sources[0];
				row[lookup.field] = source[lookup.match];
				Object.assign(row, assignedValues(lookup, source));
			}
		}
	}
	const history = new Map<string, HistoryEntry[]>();
	const batches = new Map<string, SyncRun[]>();
	const buyers = new Map<Order, string>();
	const orders = new Map<string, Map<string, Order>>();
	const saved = new Map<string, Set<number>>();

	/** A workflow operation must pass the same record checks as an ordinary save.
	 * Only the uncommitted candidate is changed while these checks are running. */
	function validateRecord(table: Table, row: Row, changes: Record<string, Value>, previous?: Row, actor?: PreviewActor, submitDraft = false) {
		const rows = tables.get(table.id)!;
		const keys = Object.keys(changes);
		const rule = definitions.get(table.id)!.workflow?.reservation;
		if (rule) {
			const { resource, start, end, state } = rule;
			const time = (item: Row, key: string) => new Date(String(item[key])).getTime();
			if (end && time(row, end) <= time(row, start)) { throw new Error('结束时间必须晚于开始时间'); }
			const status = table.workflow!.fieldId;
			if (row[status] === state && rows.some(other => other !== previous && other[status] === state &&
				other[resource] === row[resource] && (end ? time(other, start) < time(row, end) && time(other, end) > time(row, start)
					: time(other, start) === time(row, start)))) {
				throw new Error('该资源在所选时间已被占用，请调整预约时间');
			}
		}
		const targets = autofillFields(table);
		if (keys.some(id => targets.has(id))) { throw new Error('回填字段不能直接修改'); }
		for (const rule of table.form?.lookups ?? []) {
			if (previous && !submitDraft && !keys.some(id => dependsOn(rule, id))) { continue; }
			const key = row[rule.field];
			const source = key === null ? undefined : editions.rows(app.tables.find(item => item.id === rule.tableId)!, true).find(item => item[rule.match] === key);
			const problem = lookupProblem(table, rule, row, source);
			if (problem) { throw new Error(problem.message); }
			Object.assign(row, assignedValues(rule, source));
		}
		if (table.catalog) {
			priceCents(row[table.catalog.priceField]);
			const stock = row[table.catalog.stockField];
			if (!Number.isSafeInteger(stock) || Number(stock) < 0) { throw new Error('库存必须为非负整数'); }
		}
		for (const field of table.fields) {
			const value = row[field.id];
			const issue = fieldIssue(field, value);
			if (issue) { throw new Error(issue); }
			if (field.required && (value === null || typeof value === 'string' && !value.trim())) {
				throw new Error('请填写' + field.label);
			}
			if (value !== null && field.unique && rows.some(other => other !== previous && other[field.id] === value && (!field.organizationUnique ||
				ownerOf(table, other.id)?.organization === (ownerOf(table, row.id) ?? actor)?.organization))) {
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
	}

	/** The preview member sees only active products in the current table, just like the API. */
	function favoriteIds(table: Table, actor?: PreviewActor) {
		const selected = saved.get(table.id + '/' + (actor?.id ?? ''));
		return tables.get(table.id)!
			.filter(row => selected?.has(row.id) && (!table.activeFieldId || row[table.activeFieldId]))
			.map(row => row.id).sort((a, b) => a - b);
	}
	return {
		initialRows: Object.fromEntries(tables),
		async versions(table, id, _signal, selected) { return editions.view(table, id, selected); },
		async decide(table, id, decision) { return editions.decide(table, id, decision); },
		async syncRuns(table) {
			// A role change can remove a source while retaining the sample rows from its import.
			const sources = new Set(table.sources!.map(source => source.id));
			return (batches.get(table.id + '/' + (this.actor?.id ?? '')) ?? []).filter(batch => sources.has(batch.sourceId));
		},
		async synchronize(table, input) {
			const source = table.sources!.find(item => item.id === input.sourceId)!;
			const rows = tables.get(table.id)!;
			// Preview writes replace whole rows. Restoring the original row references undoes the batch.
			const before = rows.slice();
			const entries = batches.get(table.id + '/' + (this.actor?.id ?? '')) ?? [];
			const result: SyncRun = {
				id: (entries[0]?.id ?? 0) + 1, sourceId: source.id, createdAt: new Date().toISOString(),
				total: input.rows.length, inserted: 0, updated: 0, unchanged: 0, retryOf: input.retryOf
			};
			const seen = new Set<Value>();
			let index = 0;
			try {
				for (; index < input.rows.length; index++) {
					const values = Object.fromEntries(source.mappings.map(pair => [pair.field, input.rows[index][pair.column]]));
					if (seen.has(values[source.key])) { throw new Error('文件内的匹配键重复'); }
					seen.add(values[source.key]);
					const previous = rows.find(row => row[source.key] === values[source.key] && visible(table, row.id, this.actor) &&
						(!fieldFor(table, source.key).organizationUnique || ownerOf(table, row.id)?.organization === this.actor?.organization));
					if (previous && Object.keys(values).every(key => previous[key] === values[key])) { result.unchanged++; }
					else if (previous) {
						await this.write({ table, action: 'update', id: previous.id }, values);
						result.updated++;
					} else {
						await this.write({ table, action: 'create' }, values);
						result.inserted++;
					}
				}
			} catch (error) {
				for (const row of rows) {
					if (!before.some(item => item.id === row.id)) { owners.delete(table.id + '/' + row.id); }
				}
				rows.splice(0, rows.length, ...before);
				result.inserted = result.updated = result.unchanged = 0;
				result.failure = { row: index + 1, message: error.message };
			}
			batches.set(table.id + '/' + (this.actor?.id ?? ''), [result, ...entries.slice(0, 19)]);
			return result;
		},
		async list(table, query, _signal, fields) {
			const filters = new URLSearchParams(query);
			const before = filters.get('$before');
			const limit = filters.get('$limit');
			filters.delete('$before');
			filters.delete('$limit');
			const source = visibleRows(table, this.reading, this.actor);
			const queue = editorial(table) && !this.reading && fields?.includes('$status');
			let rows = (queue ? source.map(row => editions.queue(table, row)) : source)
				.filter(row => (!before || row.id < Number(before)) && matches(row, filters));
			if (limit) { rows = rows.sort((a, b) => b.id - a.id).slice(0, Number(limit)); }
			if (!fields) { return rows; }
			return rows.map(row => ({
				id: row.id, createdAt: row.createdAt, ...Object.fromEntries(fields.map(id => [id, row[id]]))
			}));
		},
		async count(table) { return visibleRows(table, this.reading, this.actor).length; },
		async aggregate(table, query) { return previewSummary(visibleRows(table, this.reading, this.actor), query); },
		exportRows(table, query, signal) { return this.list(table, query, signal); },
		async detail(table, id) {
			return visibleRows(table, this.reading, this.actor).find(row => row.id === id)!;
		},
		async history(table, id) {
			const entries = history.get(table.id + '/' + id) ?? [];
			const allowed = new Set(table.fields.map(field => field.id));
			return entries.map(entry => entry.changes ? {
				...entry, changes: Object.fromEntries(Object.entries(entry.changes).filter(([key]) => allowed.has(key)))
			} : entry);
		},
		async orders(table) {
			const actor = this.actor;
			const grant = actor && app.access!.roles.find(role => role.id === actor.role)!.grants.find(item => item.pageId === tablePageId(table.id));
			return [...orders.get(table.id)?.values() ?? []].filter(order => !actor || buyers.get(order) === actor.id ||
				grant?.actions.includes('manageOrders') && order.items.every(item => visible(table, item.productId, actor))).reverse().map(order =>
				actor && buyers.get(order) !== actor.id && !grant?.actions.includes('fulfill') ? { ...order, shipping: undefined } : order);
		},
		async fulfill(table, id, input) {
			const receipts = [...orders.values()].flatMap(store => [...store.values()]);
			const order = [...orders.get(table.id)?.values() ?? []].find(item => item.id === id);
			if (!order) { throw new Error('订单不存在'); }
			const { action } = input;
			const reference = 'reference' in input ? input.reference : null;
			const amountCents = 'amountCents' in input ? input.amountCents : 0;
			const prior = order.events.find(event => event.action === action);
			if (prior && prior.reference === reference && prior.amountCents === amountCents) { return; }
			if (!nextOrderActions(order).includes(action)) { throw new Error('当前订单状态不支持该操作，请刷新订单'); }
			if ('amountCents' in input) {
				if (amountCents !== order.totalCents) { throw new Error('收退款金额与订单不一致'); }
				if (receipts.some(item => item.events.some(event => event.amountCents && event.reference === reference))) {
					throw new Error('收退款流水号已经使用');
				}
			}
			if (action === 'refund' || action === 'cancel') {
				const { stockField } = table.catalog!;
				const quantities = new Map(order.items.map(item => [item.productId, item.quantity]));
				const returned = tables.get(table.id)!.map(row => {
					const amount = quantities.get(row.id);
					if (!amount) { return row; }
					const stock = Number(row[stockField]) + amount;
					if (!Number.isSafeInteger(stock)) { throw new Error('退回后库存超过有效范围'); }
					return { ...row, [stockField]: stock };
				});
				tables.set(table.id, returned);
			}
			order.events.push({ action, reference, amountCents, actor: '店员', channel: 'staff', createdAt: new Date().toISOString() });
		},
		async favorites(table) {
			return favoriteIds(table, this.actor);
		},
		async setFavorite(table, productId, favorite) {
			const selected = saved.get(table.id + '/' + (this.actor?.id ?? '')) ?? new Set<number>();
			if (favorite) {
				const row = tables.get(table.id)!.find(product => product.id === productId);
				if (!row || (table.activeFieldId && !row[table.activeFieldId])) { throw new Error('商品已下架'); }
				selected.add(productId);
			} else {
				selected.delete(productId);
			}
			saved.set(table.id + '/' + (this.actor?.id ?? ''), selected);
			return favoriteIds(table, this.actor);
		},
		async placeOrder(table, { requestId, items, shipping }) {
			if (!table.shipping && shipping) { throw new Error('当前商品表未开启收货信息'); }
			if (table.shipping) {
				const issue = shippingIssue(shipping);
				if (issue) { throw new Error(issue); }
			}
			const submitted = orders.get(table.id) ?? new Map<string, Order>();
			const previous = submitted.get(requestId);
			const quantities = new Map(items.map(item => [item.productId, item.quantity]));
			if (!items.length || quantities.size !== items.length) { throw new Error('请选择商品，同一件商品仅可提交一次'); }
			if (previous) {
				if (JSON.stringify(previous.shipping) !== JSON.stringify(shipping) || previous.items.length !== items.length || previous.items.some(item => quantities.get(item.productId) !== item.quantity)) {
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
			const order: Order = { ...(shipping && { shipping }), id: submitted.size + 1, createdAt: new Date().toISOString(), member: this.actor?.name ?? '预览', totalCents, items: lines, events: [] };
			tables.set(table.id, rows.map(row => quantities.has(row.id)
				? { ...row, [stockField]: Number(row[stockField]) - quantities.get(row.id)! } : row));
			submitted.set(requestId, order);
			if (this.actor) { buyers.set(order, this.actor.id); }
			orders.set(table.id, submitted);
			return order;
		},
		async assignment(table, id, signal) {
			const step = availableTransitions(table, await this.detail(table, id, signal)).find(item => item.assignment && eligible(table, id, this.actor, item));
			if (!step || !this.actor) { return null; }
			const name = assigned.get(table.id + '/' + id) ?? null;
			return { name, step: step.id, mine: name === this.actor.name };
		},
		async assign(table, id, previous, target) {
			const actor = this.actor!;
			const current = assigned.get(table.id + '/' + id) ?? null;
			if (current !== previous.name || current && current !== actor.name) { throw new Error('办理人已变化，请刷新工单'); }
			const name = target.trim() || actor.name;
			const team = app.access!.organizations.find(org => org.id === actor.organization)!;
			if (![team.name + ' · 甲', team.name + ' · 乙'].includes(name)) { throw new Error('请填写预览成员的完整名称'); }
			assigned.set(table.id + '/' + id, name);
			return { name, step: previous.step, mine: name === actor.name };
		},
		async actions(table, id, signal) {
			return availableTransitions(table, await this.detail(table, id, signal)).filter(step =>
				eligible(table, id, this.actor, step) && (!step.assignment || !this.actor || assigned.get(table.id + '/' + id) === this.actor.name)).map(step => step.id);
		},
		async transition(table, id, transitionId, fields = {}) {
			const rows = tables.get(table.id)!;
			const index = rows.findIndex(row => row.id === id);
			const row = rows[index];
			const step = availableTransitions(table, row).find(item => item.id === transitionId);
			if (!step) { throw new Error('当前状态无法执行该流转操作'); }
			if (this.actor && (!eligible(table, id, this.actor, step) || step.roleId !== this.actor.role ||
				step.assignment && assigned.get(table.id + '/' + id) !== this.actor.name)) {
				throw new Error('当前成员不是这条记录的处理人');
			}
			if (Object.keys(fields).some(key => !step.fields?.includes(key))) { throw new Error('只能填写当前操作开放的字段'); }
			const next = { ...row, ...fields, [table.workflow!.fieldId]: step.to };
			for (const field of step.required ?? []) {
				const value = next[field];
				if (value === null || typeof value === 'string' && !value.trim()) { throw new Error('请填写' + fieldFor(table, field).label); }
			}
			validateRecord(table, next, fields, row, this.actor, step.from === table.workflow!.initial);
			const role = app.access!.roles.find(item => item.id === step.roleId)!;
			const key = table.id + '/' + id;
			const entries = history.get(key) ?? [];
			// The runtime history excludes references whose future visibility can change.
			const changes = table.fields.filter(field => !field.reference && field.id !== table.workflow!.fieldId &&
				row[field.id] !== next[field.id]).map(field => [field.id, next[field.id]]);
			history.set(key, [{
				id: entries.length + 1, createdAt: new Date().toISOString(),
				// Preview member labels already include the organization name.
				member: this.actor?.name ?? '预览', organization: '', role: role.name,
				from: step.from, to: step.to, action: step.name,
				...(changes.length > 0 && { changes: Object.fromEntries(changes) })
			}, ...entries]);
			if (step.assignment) { assigned.delete(key); }
			rows[index] = next;
			return rows[index];
		},
		async write(task, record) {
			const table = definitions.get(task.table.id)!;
			if (editorial(table) && task.action === 'update') {
				const { $version, ...fields } = record!;
				if ($version !== editions.view(table, task.id).version) { throw new Error('内容已更新，请重新打开详情'); }
				record = fields;
			}
			const rows = tables.get(table.id)!;
			const previous = task.action === 'create' ? undefined : rows.find(row => row.id === task.id)!;
			if (previous && !editableRecord(table, previous)) { throw new Error('仅初始状态允许编辑或停用'); }
			if (table.workflow && record && Object.hasOwn(record, table.workflow.fieldId)) {
				throw new Error('请通过流转操作改变流程状态');
			}
			if (table.workflow?.nodeOnly?.some(key => record && Object.hasOwn(record, key))) {
				throw new Error('仅流程处理人可在指定节点填写这些字段');
			}
			const values = task.action === 'disable' || task.action === 'enable' ? { [table.activeFieldId!]: task.action === 'enable' } : record!;
			const row: Row = previous ? { ...previous, ...values } : {
				id: rows.length + 1,
				createdAt: new Date().toISOString(),
				...Object.fromEntries(table.fields.map(field => [field.id, field.id === table.activeFieldId ? true : null])),
				...values
			};
			if (!previous && table.workflow) { row[table.workflow.fieldId] = table.workflow.initial; }
			validateRecord(table, row, values, previous, this.actor);
			if (editorial(table)) { editions.save(table, row, previous); }
			if (previous) { rows[rows.indexOf(previous)] = row; }
			else {
				rows.unshift(row);
				if (this.actor) { owners.set(table.id + '/' + row.id, this.actor); }
			}
			return row;
		}
	};
}
