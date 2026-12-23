/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RequestError, detail, transaction } from './database.mjs';

// A saved revision owns its snapshot. Approval never replaces the working copy or the previous live text.
export const editionsSql = `CREATE TABLE "_wiggly_editions" (
	tableId TEXT NOT NULL, recordId INTEGER NOT NULL, version INTEGER NOT NULL,
	snapshot TEXT NOT NULL, author TEXT NOT NULL, createdAt TEXT NOT NULL,
	status TEXT NOT NULL, reviewer TEXT, reason TEXT, publishAt INTEGER, withdrawnBy TEXT,
	PRIMARY KEY (tableId, recordId, version)
) STRICT`;

/** Draft visibility belongs to the two assigned roles. A public grant never implies either. */
export function editorialRole(table, session) {
	if (!table.publication || !session?.member) { return; }
	if (session.roleId === table.publication.authorRoleId) { return 'author'; }
	if (session.roleId === table.publication.reviewerRoleId) { return 'reviewer'; }
}

/** Select the newest effective revision at read time. Scheduled releases need no timer or background worker. */
export function publishedSource(table, identifier, values) {
	values.push(table.id, Date.now());
	const columns = ['createdAt', ...table.fields.map(field => field.id)].map(id =>
		"json_extract(e.snapshot, '$." + id + "') AS " + identifier(id));
	return `(SELECT e.recordId AS id, ${columns.join(', ')}
		FROM _wiggly_editions e JOIN (
			SELECT tableId, recordId, max(version) AS version FROM _wiggly_editions
			WHERE tableId = ? AND status = 'approved' AND publishAt <= ? GROUP BY recordId
		) live USING (tableId, recordId, version))`;
}

/** This runs inside the record write transaction. A locked review must roll the entire edit back. */
export function saveDraft(database, table, id, session, base) {
	if (editorialRole(table, session) !== 'author') { throw new RequestError(403, '仅编辑能保存草稿'); }
	const latest = database.prepare('SELECT version, status FROM _wiggly_editions WHERE tableId = ? AND recordId = ? ORDER BY version DESC LIMIT 1').get(table.id, id);
	if (base !== latest?.version) { throw new RequestError(409, '内容已更新，请重新打开详情'); }
	if (latest?.status === 'pending') { throw new RequestError(409, '请先撤回审核或等待审核结果'); }
	const row = detail(database, table, id, session);
	database.prepare(`INSERT INTO _wiggly_editions (tableId, recordId, version, snapshot, author, createdAt, status)
		VALUES (?, ?, ?, ?, ?, ?, 'draft')`).run(table.id, id, (latest?.version ?? 0) + 1, JSON.stringify(row), session.member.name, new Date().toISOString());
	return row;
}

/** The ordinary detail query enforces row scope. Editorial history never returns raw foreign keys. */
export function versions(database, table, id, session, selected) {
	const role = editorialRole(table, session);
	if (!role) { throw new RequestError(403, '仅编辑与审核人可查看内容版本'); }
	const row = detail(database, table, id, session);
	const entries = database.prepare(`SELECT version, status, author, createdAt, reviewer, reason, publishAt, withdrawnBy
		FROM _wiggly_editions WHERE tableId = ? AND recordId = ? ORDER BY version DESC`).all(table.id, id);
	const version = selected ?? entries[0].version;
	const entry = database.prepare('SELECT snapshot FROM _wiggly_editions WHERE tableId = ? AND recordId = ? AND version = ?').get(table.id, id, version);
	if (!entry) { throw new RequestError(404, '内容版本不存在'); }
	const snapshot = JSON.parse(entry.snapshot);
	const record = Object.fromEntries(Object.keys(row).map(key => [key, snapshot[key] ?? null]));
	for (const field of table.fields) {
		if (field.reference && record[field.id] !== row[field.id]) { record[field.id] = null; }
	}
	return { role, entries, version, record };
}

/** Editing a draft can free a unique key in the base table while a reader still sees it in print. */
function checkPublishedKeys(database, table, record, now) {
	for (const field of table.fields) {
		if (!field.unique || record[field.id] === null) { continue; }
		const conflict = database.prepare(`SELECT 1 FROM _wiggly_editions e
			WHERE tableId = ? AND recordId != ? AND status = 'approved'
			AND json_extract(snapshot, ?) = ?
			AND NOT EXISTS (SELECT 1 FROM _wiggly_editions later
				WHERE later.tableId = e.tableId AND later.recordId = e.recordId
				AND later.version > e.version AND later.status = 'approved' AND later.publishAt <= max(?, e.publishAt))
			LIMIT 1`).get(table.id, record.id, '$.' + field.id, field.type === 'boolean' ? Number(record[field.id]) : record[field.id], now);
		if (conflict) { throw new RequestError(409, field.label + '已用于其他公开或定时版本'); }
	}
}

/** Review the exact revision displayed to the operator. Do not allow an old tab to approve a newer draft. */
export function decidePublication(database, table, id, session, input) {
	const { action, version, reason, publishAt } = input;
	const allowed = ['action', 'version'];
	if (action === 'approve') { allowed.push('publishAt'); }
	if (action === 'reject') { allowed.push('reason'); }
	if (!['submit', 'cancel', 'approve', 'reject', 'unpublish'].includes(action) || !Number.isSafeInteger(version) ||
		version < 1 || Object.keys(input).some(key => !allowed.includes(key))) {
		throw new RequestError(400, '请指定发布操作、版本号和相应参数');
	}
	return transaction(database, () => {
		const { entries, role, record } = versions(database, table, id, session);
		const authorAction = action === 'submit' || action === 'cancel';
		if (role !== (authorAction ? 'author' : 'reviewer')) { throw new RequestError(403, '没有这项发布权限'); }
		const current = entries[0];
		if (current.version !== version) { throw new RequestError(409, '内容已更新，请重新打开详情'); }
		const keys = [table.id, id, version];
		if (action === 'unpublish') {
			// Remove every approved edition so withdrawing the newest cannot expose an older one.
			const result = database.prepare(`UPDATE _wiggly_editions SET status = 'withdrawn', withdrawnBy = ?
				WHERE tableId = ? AND recordId = ? AND status = 'approved'`).run(session.member.name, table.id, id);
			if (!result.changes) { throw new RequestError(409, '没有可以下线的版本'); }
		} else {
			if (current.status !== (action === 'submit' ? 'draft' : 'pending')) {
				throw new RequestError(409, '当前版本状态已变化，请刷新后重试');
			}
			if (action === 'approve' || action === 'reject') {
				const owner = database.prepare('SELECT memberId FROM _wiggly_ownership WHERE tableId = ? AND recordId = ?').get(table.id, id);
				if (!owner) { throw new RequestError(409, '请先确认稿件的作者归属'); }
				if (owner.memberId === session.memberId) { throw new RequestError(403, '不能审核自己创建的内容'); }
			}
			if (action === 'approve') {
				const now = Date.now();
				checkPublishedKeys(database, table, record, now);
				if (publishAt !== undefined && (!Number.isSafeInteger(publishAt) || publishAt <= now || publishAt > 8640000000000000)) {
					throw new RequestError(400, '请选择未来的发布时间');
				}
				database.prepare(`UPDATE _wiggly_editions SET status = 'approved', reviewer = ?, publishAt = ?
					WHERE tableId = ? AND recordId = ? AND version = ?`).run(session.member.name, publishAt ?? now, ...keys);
			} else if (action === 'reject') {
				if (typeof reason !== 'string' || !reason.trim()) { throw new RequestError(400, '请填写退回原因'); }
				database.prepare(`UPDATE _wiggly_editions SET status = 'rejected', reviewer = ?, reason = ?
					WHERE tableId = ? AND recordId = ? AND version = ?`).run(session.member.name, reason.trim(), ...keys);
			} else {
				database.prepare('UPDATE _wiggly_editions SET status = ? WHERE tableId = ? AND recordId = ? AND version = ?')
					.run(action === 'submit' ? 'pending' : 'draft', ...keys);
			}
		}
		return versions(database, table, id, session);
	});
}
