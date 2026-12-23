/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Table } from '../../src/application';
import type { Row } from './studio/RecordFields';

export const publicationStates = { draft: '草稿', pending: '待审核', approved: '已发布', scheduled: '定时发布', rejected: '已退回', withdrawn: '已下线' };

export interface Edition {
	version: number;
	createdAt: string;
	author: string;
	status: 'draft' | 'pending' | 'approved' | 'rejected' | 'withdrawn';
	firstReviewer?: string | null;
	reviewer?: string;
	publishAt?: number;
	reason?: string;
	withdrawnBy?: string;
}

export interface Versions {
	role: 'author' | 'firstReviewer' | 'reviewer' | 'preview';
	entries: Edition[];
	version: number;
	record: Row;
}

export interface Decision {
	version: number;
	action: 'submit' | 'cancel' | 'approve' | 'reject' | 'unpublish';
	reason?: string;
	publishAt?: number;
}

/** The projected schema exposes the signed-in role's capabilities, not the IDs from the design. */
export function editorial(table: Table) {
	return !!table.publication || 'editorialRole' in table;
}

/** The same effective-time rule drives the reader preview and the badge in the version history. */
export function liveVersion(entries: Edition[]) {
	return entries.find(item => item.status === 'approved' && item.publishAt! <= Date.now());
}

/** Drafts and published snapshots share an ID but never share mutable row objects. */
export function previewEditions(tables: Map<string, Row[]>) {
	const saved = new Map<string, { entry: Edition; record: Row }[]>();
	function revisions(table: Table, record: Row) {
		const key = table.id + '/' + record.id;
		if (!saved.has(key)) {
			const seed: Edition = { version: 1, createdAt: record.createdAt, author: '编辑', status: 'approved', reviewer: '审核人', publishAt: 0 };
			saved.set(key, [{ entry: seed, record: { ...record } }]);
		}
		return saved.get(key)!;
	}
	function find(table: Table, id: number) {
		return revisions(table, tables.get(table.id)!.find(row => row.id === id)!);
	}
	function view(table: Table, id: number, selected?: number): Versions {
		const items = find(table, id);
		const item = selected === undefined ? items[0] : items.find(item => item.entry.version === selected)!;
		const role = 'editorialRole' in table && (table.editorialRole === 'author' || table.editorialRole === 'firstReviewer' || table.editorialRole === 'reviewer')
			? table.editorialRole : 'preview';
		return { role, version: item.entry.version, record: { ...item.record }, entries: items.map(({ entry }) => ({
			...(('twoStage' in table || table.publication?.firstReviewerRoleId) && { firstReviewer: null }), ...entry
		})) };
	}
	return {
		view,
		queue(table: Table, record: Row): Row {
			const { entry } = revisions(table, record)[0];
			const status = entry.status === 'approved' && entry.publishAt! > Date.now() ? 'scheduled' : entry.status;
			return { ...record, $status: status };
		},
		rows(table: Table, reading?: boolean) {
			const rows = tables.get(table.id)!;
			if (!reading || !table.publication) { return rows; }
			return rows.flatMap(row => {
				const items = revisions(table, row);
				const live = liveVersion(items.map(item => item.entry));
				return live ? [items.find(item => item.entry === live)!.record] : [];
			});
		},
		save(table: Table, record: Row, previous?: Row) {
			const items = previous ? revisions(table, previous) : [];
			if (items[0]?.entry.status === 'pending') { throw new Error('请先撤回审核或等待审核结果'); }
			const entry: Edition = { version: items.length + 1, createdAt: new Date().toISOString(), author: '编辑', status: 'draft' };
			items.unshift({ entry, record: { ...record } });
			saved.set(table.id + '/' + record.id, items);
		},
		decide(table: Table, id: number, decision: Decision) {
			const items = find(table, id);
			const { action, publishAt, version, reason } = decision;
			const entry = items[0].entry;
			if (version !== entry.version) { throw new Error('内容已更新，请重新打开详情'); }
			if (action === 'unpublish') {
				for (const { entry } of items) {
					if (entry.status === 'approved') { entry.status = 'withdrawn'; entry.withdrawnBy = '审核人'; }
				}
			} else {
				if (entry.status !== (action === 'submit' ? 'draft' : 'pending')) { throw new Error('当前版本状态已变化'); }
				if (action === 'cancel') { delete entry.firstReviewer; }
				if (action === 'approve' && ('twoStage' in table || table.publication?.firstReviewerRoleId) && !entry.firstReviewer) {
					entry.firstReviewer = '初审人';
					return view(table, id);
				}
				if (action === 'approve') {
					if (publishAt !== undefined && !(publishAt > Date.now())) { throw new Error('请选择未来的发布时间'); }
					Object.assign(entry, { status: 'approved', publishAt: publishAt ?? Date.now(), reviewer: '审核人' });
				} else if (action === 'reject') {
					if (!reason?.trim()) { throw new Error('请填写退回原因'); }
					Object.assign(entry, { status: 'rejected', reason: reason.trim(), reviewer: '审核人' });
				} else { entry.status = action === 'submit' ? 'pending' : 'draft'; }
			}
			return view(table, id);
		}
	};
}
