/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { authorize } from './access.mjs';
import { allowedSources } from './projection.mjs';
import { list, RequestError, transaction, write } from './database.mjs';

/** Both execution and history require current authorization for the complete mapping. */
function sourcesFor(table, session) {
	const sources = allowedSources(table, session, authorize(session, table, 'view'));
	if (!sources.length) { throw new RequestError(403, '无权同步这张表'); }
	return sources;
}

function receipt({ id, sourceId, createdAt, result }) {
	return { id, sourceId, createdAt, ...JSON.parse(result) };
}

/** A removed mapping must not expose old column names to a newly assigned role. */
export function syncRuns(database, table, session) {
	const definitions = sourcesFor(table, session).map(source => JSON.stringify(source));
	return database.prepare(`SELECT id, sourceId, createdAt, result FROM _wiggly_sync_runs
		WHERE tableId = ? AND memberId = ? AND definition IN (SELECT value FROM json_each(?))
		ORDER BY id DESC LIMIT 20`).all(table.id, session.memberId, JSON.stringify(definitions)).map(receipt);
}

/** Bind only server-defined columns. Lookup uses the ordinary scoped, projected query. */
function upsert(database, app, table, session, source, item, seen, validate) {
	if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== source.mappings.length ||
		!source.mappings.every(pair => Object.hasOwn(item, pair.column))) {
		throw new RequestError(400, '来源列与映射不符');
	}
	const data = Object.fromEntries(source.mappings.map(pair => [pair.field, item[pair.column]]));
	const value = data[source.key];
	const key = table.fields.find(field => field.id === source.key);
	if (!key?.unique || !(key.type === 'text' && typeof value === 'string' && value.trim() ||
		key.type === 'number' && Number.isFinite(value))) {
		throw new RequestError(400, '匹配键不能为空，且须为对应的文本或数字');
	}
	if (seen.has(value)) { throw new RequestError(400, '文件内的匹配键重复'); }
	seen.add(value);
	const filters = new URLSearchParams([[source.key, String(value)]]);
	const [row] = list(database, table, filters, key.organizationUnique ? {
		...session, grants: session.grants.map(grant => grant.pageId === 'table:' + table.id && grant.scope !== 'own'
			? { ...grant, scope: 'organization' } : grant)
	} : session, Object.keys(data));
	if (row && Object.keys(data).every(field => row[field] === data[field])) { return 'unchanged'; }
	write(database, app, table, row ? 'update' : 'create', row?.id, data, validate, session);
	return row ? 'updated' : 'inserted';
}

/** Roll back the entire batch on a business error while retaining its failed receipt.
 * Transport retries reuse requestId. A deliberate retry gets a new ID and links to the failed run. */
export function synchronize(database, app, table, session, input, validate) {
	const { sourceId, requestId, retryOf, rows } = input;
	const source = sourcesFor(table, session).find(item => item.id === sourceId);
	if (!source) { throw new RequestError(403, '未授权的数据源'); }
	if (Object.keys(input).some(key => !['sourceId', 'requestId', 'retryOf', 'rows'].includes(key)) ||
		typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId) ||
		retryOf !== undefined && (!Number.isSafeInteger(retryOf) || retryOf < 1) ||
		!Array.isArray(rows) || !rows.length || rows.length > 1000) {
		throw new RequestError(400, '请提供批次标识、有效的重跑编号和 1 至 1000 条记录');
	}
	const definition = JSON.stringify(source);
	const digest = createHash('sha256').update(JSON.stringify([definition, retryOf, rows])).digest('hex');
	return transaction(database, () => {
		const current = database.prepare('SELECT * FROM _wiggly_sync_runs WHERE tableId = ? AND memberId = ? AND requestId = ?')
			.get(table.id, session.memberId, requestId);
		if (current) {
			if (current.digest !== digest) { throw new RequestError(409, '批次内容已变更，请重新核对数据'); }
			return receipt(current);
		}
		if (retryOf !== undefined) {
			const failed = database.prepare(`SELECT result FROM _wiggly_sync_runs
				WHERE id = ? AND tableId = ? AND memberId = ? AND definition = ?`).get(retryOf, table.id, session.memberId, definition);
			if (!failed || !JSON.parse(failed.result).failure) { throw new RequestError(409, '请从本数据源的失败批次重跑'); }
		}
		const seen = new Set();
		const empty = { inserted: 0, updated: 0, unchanged: 0, total: rows.length, retryOf };
		const result = { ...empty };
		let index = 0;
		database.exec('SAVEPOINT sync_rows');
		try {
			for (; index < rows.length; index++) {
				result[upsert(database, app, table, session, source, rows[index], seen, validate)]++;
			}
		} catch (error) {
			if (!(error instanceof RequestError)) { throw error; }
			database.exec('ROLLBACK TO sync_rows');
			Object.assign(result, empty, { failure: { row: index + 1, message: error.message } });
		}
		database.exec('RELEASE sync_rows');
		return receipt(database.prepare(`INSERT INTO _wiggly_sync_runs (tableId, memberId, sourceId, requestId, digest, definition, result)
			VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, sourceId, createdAt, result`)
			.get(table.id, session.memberId, sourceId, requestId, digest, definition, JSON.stringify(result)));
	});
}
