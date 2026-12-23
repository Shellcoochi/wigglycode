/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Grant } from '../../src/access';
import type { SyncRun } from '../../src/syncFiles';
import type { Application, Table } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import type { HistoryEntry, Order, Records } from './applicationRecords';
import type { Row } from './studio/RecordFields';
import { editorial, type Versions } from './publication';
import type { AggregateBucket } from '../../src/dashboard';

export type Account = { grants: Grant[] } & (
	| { guest: true }
	| { member: { name: string; organization: string; role: string } }
);

type Session = { required: false } | { required: true } | ({ required: true } & Account);

export interface Client {
	app: Application;
	forms: Record<string, PageSchema>;
	records: Records;
	account?: Account;
}

const pathFor = (table: Table) => '/api/' + table.id;

/**
 * Probe for access requirements before fetching any design or business data. The credential
 * belongs only to this transport. Logout aborts every active request, including open dialogs.
 */
export async function openSession(token: string, lifetime: AbortSignal, expired: (reason: string) => void, send = fetch): Promise<Client | undefined> {
	async function request<T>(path: string, options?: RequestInit): Promise<T> {
		const headers = new Headers(options?.headers);
		if (token) { headers.set('Authorization', 'Bearer ' + token); }
		const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
		const response = await send(path, { ...options, headers, signal, cache: 'no-store', redirect: 'error' });
		const data = await response.json();
		if (!response.ok) {
			if (response.status === 401 && !signal.aborted) { expired(data.error); }
			throw new Error(data.error);
		}
		return data;
	}

	const session = await request<Session>('/auth/session');
	if (session.required && !('grants' in session)) { return; }
	if (session.required && session.grants.length === 0) {
		throw new Error('暂无可访问的页面，请联系管理员为你的角色分配页面权限。');
	}
	const [app, forms] = await Promise.all([
		request<Application>('/api/schema'), request<Record<string, PageSchema>>('/forms.json')
	]);
	const records: Records = {
		versions: (table, id, signal, selected) => request<Versions>(pathFor(table) + '/' + id + '/versions' +
			(selected === undefined ? '' : '?version=' + selected), { signal }),
		decide: (table, id, decision) => request<Versions>(pathFor(table) + '/' + id + '/versions', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision)
		}),
		syncRuns: (table, signal) => request<SyncRun[]>(pathFor(table) + '/sync', { signal }),
		synchronize: (table, input) => request<SyncRun>(pathFor(table) + '/sync', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
		}),
		list(table, query, signal, fields) {
			const params = new URLSearchParams(query);
			if (this.reading && editorial(table)) { params.set('$live', '1'); }
			if (fields) { params.set('$select', fields.join(',')); }
			return request<Row[]>(pathFor(table) + (params.size ? '?' + params : ''), { signal });
		},
		async count(table, signal) {
			return (await request<{ count: number }>(pathFor(table) + '/count' + (this.reading && editorial(table) ? '?$live=1' : ''), { signal })).count;
		},
		aggregate(table, { group, op, field, filters }, signal) {
			const params = new URLSearchParams(filters);
			if (this.reading && editorial(table)) { params.set('$live', '1'); }
			params.set('$group', group);
			params.set('$op', op);
			if (field) { params.set('$field', field); }
			return request<AggregateBucket[]>(pathFor(table) + '/aggregate?' + params, { signal });
		},
		exportRows: (table, query, signal) => request<Row[]>(pathFor(table) + '/export' + (query ? '?' + query : ''), { signal }),
		detail(table, id, signal) {
			return request<Row>(pathFor(table) + '/' + id + (this.reading && editorial(table) ? '?$live=1' : ''), { signal });
		},
		history: (table, id, signal) => request<HistoryEntry[]>(pathFor(table) + '/' + id + '/history', { signal }),
		assignment: (table, id, signal) => request<import('./applicationRecords').Assignment | null>(pathFor(table) + '/' + id + '/assignment', { signal }),
		assign: (table, id, previous, name) => request<import('./applicationRecords').Assignment>(pathFor(table) + '/' + id + '/assignment', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ previous: previous.name, step: previous.step, name })
		}),
		actions: (table, id, signal) => request<string[]>(pathFor(table) + '/' + id + '/actions', { signal }),
		transition: (table, id, transitionId, fields) => request<Row>(pathFor(table) + '/' + id + '/transitions/' + transitionId, {
			method: 'POST',
			...(fields && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) })
		}),
		orders: (table, signal) => request<Order[]>(pathFor(table) + '/orders', { signal }),
		fulfill: (table, id, operation) => request<void>(pathFor(table) + '/orders/' + id + '/fulfill', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(operation)
		}),
		favorites: (table, signal) => request<number[]>(pathFor(table) + '/favorites', { signal }),
		setFavorite: (table, productId, favorite) => request<number[]>(pathFor(table) + '/favorites', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId, favorite })
		}),
		placeOrder: (table, order) => request<Order>(pathFor(table) + '/orders', {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order)
		}),
		write(task, record) {
			const url = pathFor(task.table) + (task.action === 'create' ? '' : '/' + task.id);
			return request<Row>(url + (task.action === 'disable' || task.action === 'enable' ? '/' + task.action : ''), {
				method: task.action === 'update' ? 'PATCH' : 'POST',
				headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record)
			});
		}
	};
	return { app, forms, records, account: session.required ? session : undefined };
}
