/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { editionsSql, publishedSource, saveDraft } from './publication.mjs';
import { editorialRole, fieldIssue, shippingIssue } from './projection.mjs';

/** SQL parameters cannot stand for identifiers. Only interpolate checked design IDs, never labels or request values. */
function identifier(id) {
	if (typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(id)) {
		throw new Error('无效的数据库标识 · ' + id);
	}
	return '"' + id + '"';
}

function columnSql(table, field) {
	const name = identifier(field.id);
	const active = field.id === table.activeFieldId;
	let type;
	switch (field.type) {
		case 'text': type = 'TEXT'; break;
		case 'datetime': type = 'TEXT CHECK (' + name + ' IS NULL OR julianday(' + name + ') IS NOT NULL)'; break;
		case 'number': type = 'REAL'; break;
		case 'boolean': type = 'INTEGER CHECK (' + name + ' IN (0, 1))'; break;
		case 'reference': type = 'INTEGER REFERENCES ' + identifier(field.reference) + '("id")'; break;
		default: throw new Error('未知的字段类型 · ' + field.type);
	}
	return name + ' ' + type + (active || field.required ? ' NOT NULL' : '') +
		(active ? ' DEFAULT 1' : '') + (field.unique && !field.organizationUnique ? ' UNIQUE' : '');
}

function tableSql(table, fields) {
	const columns = [
		'"id" INTEGER PRIMARY KEY',
		'"createdAt" TEXT NOT NULL DEFAULT (strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\'))',
		...fields.map(field => columnSql(table, field))
	];
	return 'CREATE TABLE ' + identifier(table.id) + ' (' + columns.join(', ') + ') STRICT';
}

// Design table IDs must start with a letter. These tables cannot be routed as business data.
const membersSql = 'CREATE TABLE "_wiggly_members" (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, organizationId TEXT NOT NULL, roleId TEXT NOT NULL, tokenHash TEXT NOT NULL UNIQUE) STRICT';
// Ownership is a creation-time fact. Revoking or moving a member does not reassign old records,
// and an upgrade cannot invent an owner for data created before access control was enabled.
const ownershipSql = `CREATE TABLE "_wiggly_ownership" (
	tableId TEXT NOT NULL, recordId INTEGER NOT NULL, memberId TEXT NOT NULL, organizationId TEXT NOT NULL,
	PRIMARY KEY (tableId, recordId)
) STRICT`;
// Each visit to a claimable state has one owner. Leaving the state clears that assignment.
const assignmentSql = 'CREATE TABLE "_wiggly_assignments" (tableId TEXT NOT NULL, recordId INTEGER NOT NULL, memberId TEXT NOT NULL REFERENCES "_wiggly_members"(id) ON DELETE CASCADE, PRIMARY KEY(tableId, recordId)) STRICT';
const historySql = `CREATE TABLE "_wiggly_history" (
	id INTEGER PRIMARY KEY, tableId TEXT NOT NULL, recordId INTEGER NOT NULL,
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	member TEXT NOT NULL, organizationId TEXT NOT NULL, organization TEXT NOT NULL, roleId TEXT NOT NULL, role TEXT NOT NULL,
	transitionId TEXT NOT NULL, action TEXT NOT NULL, "from" TEXT NOT NULL, "to" TEXT NOT NULL
) STRICT`;
const historyFieldsSql = `CREATE TABLE "_wiggly_history_fields" (
	historyId INTEGER PRIMARY KEY REFERENCES "_wiggly_history"(id), changes TEXT NOT NULL
) STRICT`;
// Only lineage and outcomes are retained. Raw source records are never copied into audit storage.
const syncRunsSql = `CREATE TABLE "_wiggly_sync_runs" (
	id INTEGER PRIMARY KEY, tableId TEXT NOT NULL, memberId TEXT NOT NULL, sourceId TEXT NOT NULL,
	requestId TEXT NOT NULL, digest TEXT NOT NULL, definition TEXT NOT NULL, result TEXT NOT NULL,
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	UNIQUE (tableId, memberId, requestId)
) STRICT`;
const instancesSql = `CREATE TABLE "_wiggly_instances" (
	tableId TEXT NOT NULL, recordId INTEGER NOT NULL, revision TEXT NOT NULL, finished INTEGER NOT NULL,
	PRIMARY KEY (tableId, recordId)
) STRICT`;

/** Pin submitted instances to the workflow definition, independent of page and theme changes. */
function revisionOf(flow) {
	return createHash('sha256').update(JSON.stringify(flow)).digest('hex');
}

// An initial approval belongs to one submission version only.
const firstReviewSql = 'CREATE TABLE "_wiggly_first_review" (tableId TEXT NOT NULL, recordId INTEGER NOT NULL, version INTEGER NOT NULL, memberId TEXT NOT NULL, reviewer TEXT NOT NULL, PRIMARY KEY(tableId, recordId, version)) STRICT';
// Keep delivery snapshots separate so existing receipts need no synthetic addresses or table rebuild.
const shippingSql = 'CREATE TABLE "_wiggly_shipping" (orderId INTEGER PRIMARY KEY REFERENCES "_wiggly_orders"(id), destination TEXT NOT NULL) STRICT';
const ordersSql = `CREATE TABLE "_wiggly_orders" (
	id INTEGER PRIMARY KEY, tableId TEXT NOT NULL, memberId TEXT NOT NULL, member TEXT NOT NULL, requestId TEXT NOT NULL,
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	totalCents INTEGER NOT NULL CHECK (totalCents > 0), items TEXT NOT NULL, UNIQUE (tableId, memberId, requestId)
) STRICT`;
// A receipt has at most one payment, shipment and full refund. Carrier references can
// repeat across carriers, but a money movement must never be posted against two orders.
const orderEventsSql = `CREATE TABLE "_wiggly_order_events" (
	id INTEGER PRIMARY KEY, orderId INTEGER NOT NULL REFERENCES "_wiggly_orders"(id),
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	action TEXT NOT NULL CHECK (action IN ('pay', 'ship', 'refund', 'cancel')),
	channel TEXT NOT NULL, actorId TEXT, actor TEXT NOT NULL, reference TEXT,
	amountCents INTEGER NOT NULL CHECK (amountCents >= 0),
	moneyReference TEXT AS (CASE WHEN amountCents > 0 THEN reference END) UNIQUE,
	UNIQUE (orderId, action)
) STRICT`;
// Unlike order snapshots, favorites belong to the lifetime of a member identity.
const favoritesSql = `CREATE TABLE "_wiggly_favorites" (
	memberId TEXT NOT NULL REFERENCES "_wiggly_members"(id) ON DELETE CASCADE,
	tableId TEXT NOT NULL, productId INTEGER NOT NULL, PRIMARY KEY (memberId, tableId, productId)
) STRICT`;

/** The exported bootstrap script and live deployments share a single schema definition. */
export function schemaSql(application) {
	return ['PRAGMA foreign_keys = ON;', 'BEGIN IMMEDIATE;', ...migrationPlan(undefined, application).sql, 'COMMIT;', ''].join('\n');
}

/** Only missing states can be initialized automatically. Existing decisions cannot be reinterpreted on upgrade. */
function planWorkflow(database, table, columns, sql, blocked) {
	const { fieldId, initial, transitions } = table.workflow;
	const name = identifier(table.id);
	const field = identifier(fieldId);
	const present = columns.includes(fieldId);
	if (present) {
		const states = new Set([initial, ...transitions.flatMap(step => [step.from, step.to])]);
		const parameters = Array.from(states, () => '?').join(', ');
		const unknown = database.prepare('SELECT 1 FROM ' + name + ' WHERE ' + field + ' NOT IN (' + parameters + ') LIMIT 1').get(...states);
		if (unknown) {
			blocked.push(table.name + ' 存在流程之外的状态，请先迁移已有记录 · ' + fieldId);
			return;
		}
	}
	const missing = ' WHERE ' + field + ' IS NULL';
	if (database.prepare('SELECT 1 FROM ' + name + (present ? missing : '') + ' LIMIT 1').get()) {
		// The migration plan is also a standalone SQL script. Let SQLite escape the designer's label.
		const value = database.prepare('SELECT quote(?) AS literal').get(initial).literal;
		sql.push('UPDATE ' + name + ' SET ' + field + ' = ' + value + missing + ';');
	}
}

/**
 * Compare the generated constraints in the physical column order stored by SQLite.
 * Moving fields on a canvas is harmless. A rename, removed column or changed constraint
 * requires an explicit data migration, never an automatic replacement of the table.
 */
export function migrationPlan(database, application) {
	const existing = database ? database.prepare("SELECT name, sql FROM sqlite_schema WHERE type='table' AND substr(name, 1, 7) <> 'sqlite_'").all() : [];
	const sql = [];
	const blocked = [];
	const hasWorkflow = application.tables.some(table => table.workflow);
	const hasCatalog = application.tables.some(table => table.catalog);
	if (hasWorkflow && !application.access) {
		blocked.push('流程操作需要启用角色权限');
	}
	if (hasCatalog && !application.access) {
		blocked.push('商品下单需要启用角色权限');
	}
	const internal = [
		{ name: '_wiggly_first_review', sql: firstReviewSql, enabled: application.tables.some(table => table.publication?.firstReviewerRoleId) },
		{ name: '_wiggly_editions', sql: editionsSql, enabled: application.tables.some(table => table.publication) },
		{ name: '_wiggly_members', sql: membersSql, enabled: application.access },
		{ name: '_wiggly_ownership', sql: ownershipSql, enabled: application.access },
		{ name: '_wiggly_sync_runs', sql: syncRunsSql, enabled: application.tables.some(table => table.sources) },
		{ name: '_wiggly_assignments', sql: assignmentSql, enabled: application.tables.some(table => table.workflow?.transitions.some(step => step.assignment)) },
		{ name: '_wiggly_history', sql: historySql, enabled: hasWorkflow },
		{ name: '_wiggly_history_fields', sql: historyFieldsSql, enabled: hasWorkflow },
		{ name: '_wiggly_instances', sql: instancesSql, enabled: hasWorkflow },
		{ name: '_wiggly_orders', sql: ordersSql, enabled: hasCatalog },
		{ name: '_wiggly_shipping', sql: shippingSql, enabled: hasCatalog },
		{ name: '_wiggly_order_events', sql: orderEventsSql, enabled: hasCatalog },
		{ name: '_wiggly_favorites', sql: favoritesSql, enabled: hasCatalog }
	];
	for (const system of internal) {
		if (system.enabled && !existing.some(row => row.name === system.name)) {
			sql.push(system.sql + ';');
		}
	}
	const hasEditions = existing.some(item => item.name === '_wiggly_editions' && item.sql === editionsSql);
	if (hasEditions) {
		for (const { tableId } of database.prepare('SELECT DISTINCT tableId FROM _wiggly_editions').all()) {
			if (!application.tables.some(item => item.id === tableId && item.publication)) {
				blocked.push(tableId + ' 包含未公开的版本，移除内容发布前须先迁移稿件');
			}
		}
	}
	const hasInstances = existing.some(item => item.name === '_wiggly_instances' && item.sql === instancesSql);
	if (hasInstances) {
		const pending = database.prepare('SELECT DISTINCT tableId, revision FROM _wiggly_instances WHERE finished = 0').all();
		for (const instance of pending) {
			const model = application.tables.find(table => table.id === instance.tableId);
			if (!model?.workflow || revisionOf(model.workflow) !== instance.revision) {
				blocked.push(instance.tableId + ' 存在办理中的旧版流程，请先按原版本办结或迁移流程实例');
			}
		}
	}
	for (const { name, sql: definition } of existing) {
		// Preserve system records even when the next release disables the corresponding feature.
		if (internal.some(system => system.name === name && system.sql === definition)) {
			continue;
		}
		if (!application.tables.some(table => table.id === name)) {
			blocked.push('不能自动删除或重命名表 · ' + name);
		}
	}
	for (const table of application.tables) {
		const current = existing.find(row => row.name === table.id);
		if (table.publication && !application.access) { blocked.push(table.name + ' · 内容发布需要角色权限'); }
		if (current && table.publication) {
			const hasOwners = existing.some(item => item.name === '_wiggly_ownership' && item.sql === ownershipSql);
			const missing = hasEditions && hasOwners ? database.prepare('SELECT 1 FROM ' + identifier(table.id) +
				' r WHERE NOT EXISTS (SELECT 1 FROM _wiggly_editions e WHERE e.tableId = ? AND e.recordId = r.id)' +
				' OR NOT EXISTS (SELECT 1 FROM _wiggly_ownership o WHERE o.tableId = ? AND o.recordId = r.id) LIMIT 1').get(table.id, table.id)
				: database.prepare('SELECT 1 FROM ' + identifier(table.id) + ' LIMIT 1').get();
			if (missing) { blocked.push(table.name + ' · 请先迁移已有记录的作者归属和内容版本'); }
		}
		if (!current) {
			sql.push(tableSql(table, table.fields) + ';');
			continue;
		}
		const columns = database.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(table.id).map(row => row.name);
		const fields = columns.slice(2).map(name => table.fields.find(field => field.id === name));
		if (fields.includes(undefined) || tableSql(table, fields) !== current.sql) {
			blocked.push('不能自动删除、重命名字段或修改字段类型和约束 · ' + table.id);
			continue;
		}
		// Organization keys are enforced by the write transaction, so SQL schema equality
		// alone cannot detect old duplicates or missing ownership when enabling this option.
		for (const field of fields.filter(item => item.organizationUnique)) {
			const owned = existing.some(item => item.name === '_wiggly_ownership' && item.sql === ownershipSql);
			const key = 'r.' + identifier(field.id);
			const invalid = owned ? database.prepare(`SELECT 1 FROM ${identifier(table.id)} r
				LEFT JOIN _wiggly_ownership o ON o.recordId=r.id AND o.tableId=?
				WHERE ${key} IS NOT NULL GROUP BY o.organizationId, ${key}
				HAVING o.organizationId IS NULL OR COUNT(*) > 1 LIMIT 1`).get(table.id)
				: database.prepare('SELECT 1 FROM ' + identifier(table.id) + ' r WHERE ' + key + ' IS NOT NULL LIMIT 1').get();
			if (invalid) { blocked.push(table.name + ' · 请先补齐记录归属并清理组织内重复值 · ' + field.label); }
		}
		for (const field of table.fields.filter(field => !columns.includes(field.id))) {
			if (field.required || field.unique || field.id === table.activeFieldId) {
				blocked.push('新增必填、唯一或状态字段需要手动迁移 · ' + table.id + '.' + field.id);
			} else {
				sql.push('ALTER TABLE ' + identifier(table.id) + ' ADD COLUMN ' + columnSql(table, field) + ';');
			}
		}
		if (table.workflow) {
			planWorkflow(database, table, columns, sql, blocked);
			// An old terminal state cannot silently become a writable draft or acquire outgoing actions.
			if (columns.includes(table.workflow.fieldId) && hasInstances) {
				const active = [...new Set(table.workflow.transitions.map(step => step.from))];
				const reopened = database.prepare(`SELECT 1 FROM _wiggly_instances i
					JOIN ${identifier(table.id)} r ON i.recordId = r.id WHERE i.tableId = ? AND i.finished = 1
					AND r.${identifier(table.workflow.fieldId)} IN (${active.map(() => '?').join(', ')}) LIMIT 1`).get(table.id, ...active);
				if (reopened) { blocked.push(table.name + ' · 新流程会重新打开已办结记录，请先迁移这些记录'); }
			}
		}
	}
	return { sql, blocked };
}

/** Acquire the write lock before reading schema or evaluating a business rule. */
export function transaction(database, run) {
	database.exec('BEGIN IMMEDIATE');
	try {
		const result = run();
		database.exec('COMMIT');
		return result;
	} catch (error) {
		database.exec('ROLLBACK');
		throw error;
	}
}

export function migrate(database, application) {
	database.exec('PRAGMA foreign_keys = ON');
	transaction(database, () => {
		const plan = migrationPlan(database, application);
		if (plan.blocked.length) {
			throw new Error(plan.blocked.join('\n'));
		}
		for (const statement of plan.sql) {
			database.exec(statement);
		}
	});
}

export class RequestError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

function fromRow(table, row) {
	if (!row) {
		throw new RequestError(404, table.name + '记录不存在');
	}
	for (const field of table.fields) {
		if (field.type === 'boolean' && Object.hasOwn(row, field.id) && row[field.id] !== null) {
			row[field.id] = row[field.id] === 1;
		}
	}
	return row;
}

/** A scoped record may refer to a table whose own grant is more restrictive. */
function tableGrant(session, tableId) {
	if (!session?.required) { return; }
	const grant = session.grants.find(item => item.pageId === 'table:' + tableId && item.actions.includes('view'));
	if (!grant) { throw new RequestError(403, '当前角色没有数据查看权限'); }
	return grant;
}

/**
 * The caller supplies a qualified SQL expression for the record ID. All policy values come from
 * the authenticated session, never from a query parameter, form field or client-supplied header.
 */
function ownership(session, tableId, recordId, values) {
	const grant = tableGrant(session, tableId);
	const scope = grant?.scope;
	const queue = session?.queues?.get(tableId);
	if (grant?.pendingOnly && (!queue || scope !== 'organization')) { throw new RequestError(403, '待办范围配置无效'); }
	if (scope === undefined || scope === 'all') { return; }
	if (!session.member) { throw new RequestError(403, '当前数据范围需要登录成员'); }
	values.push(tableId);
	let condition;
	switch (scope) {
		case 'own':
			condition = 'owner.memberId = ?';
			values.push(session.memberId);
			break;
		case 'organization':
			condition = 'owner.organizationId = ?';
			values.push(session.organizationId);
			break;
		case 'subtree':
			condition = 'owner.organizationId IN (SELECT value FROM json_each(?))';
			values.push(JSON.stringify(session.allowedOrganizations));
			break;
		default: throw new RequestError(403, '未知的数据范围');
	}
	// Apply before search, aggregation and pagination. Ignore claims whose assignee has left the team.
	if (queue) {
		const states = queue.workflow.transitions.filter(step => step.assignment && step.roleId === session.roleId).map(step => step.from);
		condition += ` AND EXISTS (SELECT 1 FROM ${identifier(tableId)} q WHERE q.id = owner.recordId
			AND q.${identifier(queue.workflow.fieldId)} IN (SELECT value FROM json_each(?))
			${queue.activeFieldId ? 'AND q.' + identifier(queue.activeFieldId) + ' = 1' : ''})
			AND NOT EXISTS (SELECT 1 FROM _wiggly_assignments a JOIN _wiggly_members m ON m.id = a.memberId
				WHERE a.tableId = owner.tableId AND a.recordId = owner.recordId AND m.organizationId = owner.organizationId
				AND m.roleId = ? AND m.id <> ?)`;
		values.push(JSON.stringify(states), session.roleId, session.memberId);
	}
	return `EXISTS (SELECT 1 FROM _wiggly_ownership owner WHERE owner.tableId = ? AND owner.recordId = ${recordId} AND ${condition})`;
}

/** Look up an internal row under its own table's policy before evaluating any business rule. */
function scopedRow(database, tableId, id, session) {
	const values = [];
	const edition = session?.editions?.get(tableId);
	const source = edition ? publishedSource(edition, identifier, values) : identifier(tableId);
	values.push(id);
	const condition = ownership(session, tableId, 'r.id', values);
	const sql = 'SELECT r.* FROM ' + source + ' r WHERE r.id = ?' + (condition ? ' AND ' + condition : '');
	return database.prepare(sql).get(...values);
}

/** Read the complete candidate for server-side validation only. Never return it to the caller. */
function previousRow(database, table, id, session) {
	return Object.freeze(fromRow(table, scopedRow(database, table.id, id, session)));
}

function sqlValue(value) {
	return typeof value === 'boolean' ? Number(value) : value;
}

/** Accept browser-local and zoned ISO times. Date.parse alone accepts free text and rolls February 30 into March. */
function validDateTime(value) {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/.test(value)) {
		return false;
	}
	const day = value.slice(0, 10);
	return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day);
}

function validType(field, value) {
	switch (field.type) {
		case 'text': return typeof value === 'string';
		case 'datetime': return validDateTime(value);
		case 'number': return Number.isFinite(value);
		case 'boolean': return typeof value === 'boolean';
		case 'reference': return Number.isSafeInteger(value) && value > 0;
	}
}

/** Filters are URL strings, while JSON writes must use the declared scalar types. */
function filterValue(field, text) {
	if (field.type === 'boolean' && (text === 'true' || text === 'false')) {
		return Number(text === 'true');
	}
	const value = field.type === 'number' || field.type === 'reference' ? Number(text) : text;
	if (!validType(field, value)) {
		throw new RequestError(400, '筛选值类型错误 · ' + field.id);
	}
	return value;
}

const systemFields = [{ id: 'id', type: 'reference' }, { id: 'createdAt', type: 'datetime' }];

/**
 * First project readable columns and mask foreign keys pointing outside the target scope. All
 * downstream predicates, including free text and aggregate filters, see exactly this relation.
 * A caller may further narrow the response without losing the system identifiers.
 */
function queryRows(database, table, session, { search, fields, id, countOnly, summary, limit, before }) {
	const grant = tableGrant(session, table.id);
	const readable = [...systemFields, ...table.fields.filter(field => !grant?.readFields || grant.readFields.includes(field.id))];
	const requireField = key => {
		const field = readable.find(item => item.id === key);
		if (field) { return field; }
		if (table.fields.some(item => item.id === key)) { throw new RequestError(403, '当前角色不能读取此字段'); }
		throw new RequestError(400, '未知的查询字段 · ' + key);
	};
	// The review queue is a single query, not a version-history request per article.
	const queue = fields?.includes('$status') || search?.has('$status');
	if (queue && (!editorialRole(table, session) || session.live)) {
		throw new RequestError(403, '只有编辑和审核人能查看工作稿状态');
	}
	fields?.filter(key => key !== '$status').forEach(requireField);
	const values = [];
	const columns = readable.map(field => {
		const name = identifier(field.id);
		const column = 'r.' + name;
		const conditions = [];
		if (field.reference) {
			const target = session?.editions?.get(field.reference);
			if (target) {
				conditions.push('EXISTS (SELECT 1 FROM ' + publishedSource(target, identifier, values) + ' released WHERE released.id = ' + column + ')');
			}
			const scope = ownership(session, field.reference, column, values);
			if (scope) { conditions.push(scope); }
		}
		const visible = conditions.join(' AND ');
		return visible ? 'CASE WHEN ' + visible + ' THEN ' + column + ' END AS ' + name : column;
	});
	if (queue) {
		columns.push(`(SELECT CASE WHEN e.status = 'approved' AND e.publishAt > ? THEN 'scheduled' ELSE e.status END
			FROM _wiggly_editions e WHERE e.tableId = ? AND e.recordId = r.id ORDER BY version DESC LIMIT 1) AS "$status"`);
		values.push(Date.now(), table.id);
	}
	// Filter and aggregate live snapshots, never apply publication as a post-query display filter.
	const relation = table.publication && (session?.live || !editorialRole(table, session)) ? publishedSource(table, identifier, values) : identifier(table.id);
	const scope = ownership(session, table.id, 'r.id', values);
	const source = 'SELECT ' + columns.join(', ') + ' FROM ' + relation + ' r' + (scope ? ' WHERE ' + scope : '');
	const filters = [];
	if (id !== undefined) {
		filters.push('id = ?');
		values.push(id);
	}
	if (before !== undefined) {
		filters.push('id < ?');
		values.push(before);
	}
	for (const [key, text] of search ?? []) {
		if (key === '$status' && queue) {
			filters.push('"$status" = ?');
			values.push(text);
			continue;
		}
		if (key === '$null') {
			filters.push(identifier(requireField(text).id) + ' IS NULL');
			continue;
		}
		if (key === 'q') {
			// instr treats percent and underscore as literal user text.
			filters.push('(' + readable.map(field => 'instr(lower(' + identifier(field.id) + '), lower(?)) > 0').join(' OR ') + ')');
			values.push(...readable.map(() => text));
			continue;
		}
		const field = requireField(key);
		filters.push(identifier(field.id) + ' = ?');
		values.push(filterValue(field, text));
	}
	const where = filters.length ? ' WHERE ' + filters.join(' AND ') : '';
	const from = ' FROM (' + source + ')' + where;
	if (countOnly) { return database.prepare('SELECT count(*) AS total' + from).get(...values).total; }
	if (summary) {
		const dimension = requireField(summary.group);
		const metric = summary.field === null ? undefined : requireField(summary.field);
		if (systemFields.includes(dimension) || metric && metric.type !== 'number') {
			throw new RequestError(400, '请按业务字段分组，数值统计须使用数字字段');
		}
		const measure = metric ? summary.op + '(' + identifier(metric.id) + ')' : 'count(*)';
		// Positional grouping avoids collisions with business fields called key, count or value.
		const sql = 'SELECT ' + identifier(dimension.id) + ' AS key, count(*) AS count, ' + measure +
			' AS value' + from + ' GROUP BY 1 ORDER BY 3 DESC, 1 LIMIT 201';
		// Both drill keys travel in a GET URL. Check byte length before buffering further text groups.
		const rows = [];
		for (const row of database.prepare(sql).iterate(...values)) {
			if (rows.length === 200) { throw new RequestError(422, '分组超过 200 项，请缩小筛选范围或更换分组字段'); }
			if (typeof row.key === 'string' && Buffer.byteLength(row.key) > 1024) {
				throw new RequestError(422, '分组值超过 1024 字节，请改用较短的分组字段');
			}
			if (dimension.type === 'boolean' && row.key !== null) { row.key = row.key === 1; }
			if (row.value !== null && !Number.isFinite(row.value)) { throw new RequestError(422, '统计值超出数值范围'); }
			rows.push(row);
		}
		return rows;
	}
	const projected = readable.filter(field => !fields || systemFields.includes(field) || fields.includes(field.id));
	const names = projected.map(field => identifier(field.id));
	if (queue) { names.push('"$status"'); }
	const query = database.prepare('SELECT ' + names.join(', ') + from + ' ORDER BY id DESC' + (limit ? ' LIMIT ?' : ''));
	if (limit) { values.push(limit); }
	if (id !== undefined) { return fromRow(table, query.get(...values)); }
	return query.all(...values).map(row => fromRow(table, row));
}

/** Extract reserved controls once. Repeated business predicates remain valid filters. */
function option(search, key) {
	if (search.getAll(key).length > 1) { throw new RequestError(400, '查询参数重复 · ' + key); }
	const value = search.get(key);
	search.delete(key);
	return value;
}

/** Lists and downloads share projection and cursor semantics. Unpaged requests retain the full result. */
export function list(database, table, search, session, fields) {
	const filters = new URLSearchParams(search);
	function positive(key, max) {
		const value = option(filters, key);
		if (value === null) { return; }
		if (!/^[1-9]\d*$/.test(value) || Number(value) > max) { throw new RequestError(400, '分页参数无效 · ' + key); }
		return Number(value);
	}
	const limit = positive('$limit', 200);
	const before = positive('$before', Number.MAX_SAFE_INTEGER);
	return queryRows(database, table, session, { search: filters, fields, limit, before });
}

/** Count on the server so a metric never needs a full set of records. */
export function count(database, table, search, session) {
	return queryRows(database, table, session, { search, countOnly: true });
}

/** Only the fixed SQL operation names below may enter the aggregate expression. */
export function aggregate(database, table, search, session) {
	const filters = new URLSearchParams(search);
	const group = option(filters, '$group');
	const op = option(filters, '$op');
	const field = option(filters, '$field');
	if (!group || !['count', 'sum', 'avg', 'max', 'min'].includes(op) || (op === 'count' ? field !== null : !field)) {
		throw new RequestError(400, '请检查分组字段、统计方式和数值字段');
	}
	return queryRows(database, table, session, { search: filters, summary: { group, op, field } });
}

/** A missing record and one outside the caller's scope have the same response. */
export function detail(database, table, id, session, fields) {
	return queryRows(database, table, session, { id, fields });
}

/** Keep the foreign key check independent of optional, designer-configured status rules. */
function checkReferences(database, application, table, record, previous, changes, session) {
	for (const field of table.fields) {
		if (field.type !== 'reference' || !Object.hasOwn(changes, field.id) || record[field.id] === null) {
			continue;
		}
		const target = scopedRow(database, field.reference, record[field.id], session);
		if (!target) {
			throw new RequestError(400, '关联记录不存在 · ' + field.label);
		}
		// A disabled parent blocks new associations, not corrections to existing history.
		if (previous && previous[field.id] === record[field.id]) {
			continue;
		}
		for (const rule of application.rules) {
			if (rule.enabled && rule.tableId === table.id && rule.referenceId === field.id && target[rule.activeFieldId] !== 1) {
				throw new RequestError(409, rule.message);
			}
		}
	}
}

/** Resolve dependent fields under the same write lock as the destination record.
 * Only changes to a lookup's inputs cause a refresh. Unrelated edits retain historical values. */
function applyForm(database, application, table, previous, changes, session, submitting = false) {
	if (!table.form?.lookups.length) { return changes; }
	const result = { ...changes };
	const value = id => Object.hasOwn(changes, id) ? changes[id] : previous?.[id] ?? null;
	for (const rule of table.form.lookups) {
		if (rule.assign.some(pair => Object.hasOwn(changes, pair.target))) {
			throw new RequestError(403, '自动回填字段不能直接提交');
		}
		if (previous && !submitting && !Object.hasOwn(changes, rule.field) && !rule.checks.some(item => Object.hasOwn(changes, item.field))) { continue; }
		const key = value(rule.field);
		if (key === null || key === '') {
			for (const pair of rule.assign) { result[pair.target] = null; }
			continue;
		}
		const local = table.fields.find(field => field.id === rule.field);
		if (!validType(local, key)) { throw new RequestError(400, '字段类型错误 · ' + local.label); }
		const source = application.tables.find(item => item.id === rule.tableId);
		const filters = new URLSearchParams([[rule.match, String(key)]]);
		const columns = [...new Set([...rule.assign, ...rule.checks].map(pair => pair.source))];
		// A writer may have editorial access, but a copied value could be shown on a public page.
		const [row] = list(database, source, filters, source.publication ? { ...session, live: true } : session, columns);
		if (!row) { throw new RequestError(422, local.label + '没有匹配的可用记录'); }
		for (const pair of rule.assign) { result[pair.target] = row[pair.source]; }
		for (const check of rule.checks) {
			const input = value(check.field);
			if (input === null) { continue; }
			const expected = row[check.source];
			if (expected === null || (check.operator === 'eq' ? input !== expected :
				check.operator === 'lte' ? !(input <= expected) : !(input >= expected))) {
				throw new RequestError(422, check.message);
			}
		}
	}
	return result;
}

/** Check overlapping half-open intervals, or equal start instants when no end field is configured. */
function checkReservation(database, table, record, id) {
	const rule = table.workflow?.reservation;
	if (!rule) { return; }
	const { resource, start, end, state } = rule;
	const time = key => new Date(record[key]).getTime();
	if (end && time(end) <= time(start)) { throw new RequestError(400, '结束时间必须晚于开始时间'); }
	if (record[table.workflow.fieldId] !== state) { return; }
	// Inspect every organization under the same write lock, without disclosing another applicant's data.
	const sql = 'SELECT * FROM ' + identifier(table.id) + ' WHERE ' + identifier(table.workflow.fieldId) + '=? AND ' +
		identifier(resource) + '=? AND id<>?';
	for (const other of database.prepare(sql).iterate(state, record[resource], id ?? 0)) {
		const otherStart = new Date(other[start]).getTime();
		if (end ? otherStart < time(end) && new Date(other[end]).getTime() > time(start) : otherStart === time(start)) {
			throw new RequestError(409, '该资源在所选时间已被占用，请调整预约时间');
		}
	}
}

/** Match unique business keys against the original organization even when a parent edits the record. */
function checkOrganizationKeys(database, table, record, id, session) {
	const fields = table.fields.filter(field => field.organizationUnique && record[field.id] !== null);
	if (!fields.length) { return; }
	const organization = id ? recordOwner(database, table, id)?.organizationId : session.organizationId;
	if (!organization) { throw new RequestError(409, '请先确定记录所属组织'); }
	for (const field of fields) {
		// The enclosing immediate transaction serializes the ownership check and the write.
		const conflict = database.prepare('SELECT 1 FROM ' + identifier(table.id) + ' AS r JOIN _wiggly_ownership AS o ON o.recordId=r.id ' +
			'WHERE o.tableId=? AND o.organizationId=? AND r.id<>? AND r.' + identifier(field.id) + '=? LIMIT 1')
			.get(table.id, organization, id ?? 0, record[field.id]);
		if (conflict) { throw new RequestError(409, field.label + '在本组织内已存在'); }
	}
}

/** Resolve omitted inputs against the previous row before checking field types and bounds. */
function candidate(table, previous, changes) {
	const record = Object.assign(Object.create(null), previous);
	for (const key of Object.keys(changes)) {
		if (!table.fields.some(field => field.id === key)) {
			throw new RequestError(400, '不可写入的字段 · ' + key);
		}
	}
	for (const field of table.fields) {
		const active = field.id === table.activeFieldId;
		const value = Object.hasOwn(changes, field.id) ? changes[field.id] : previous ? previous[field.id] : active ? true : null;
		if ((field.required || active) && value === null) {
			throw new RequestError(400, '请填写' + field.label);
		}
		if (value !== null && !validType(field, value)) {
			throw new RequestError(400, '字段类型错误 · ' + field.label);
		}
		const problem = fieldIssue(field, value);
		if (problem) { throw new RequestError(400, problem); }
		record[field.id] = value;
	}
	return Object.freeze(record);
}

/** Both the offline debugger and the write transaction require an immediate, synchronous decision. */
export function runValidation(validate, change) {
	if (typeof validate !== 'function') {
		throw new TypeError('校验模块应导出 validate 函数');
	}
	const message = validate(change);
	if (message !== undefined && typeof message !== 'string') {
		// A rejected promise must not terminate the process after the transaction has already rolled back.
		if (message instanceof Promise) {
			message.catch(error => console.error('异步校验异常', error));
		}
		throw new TypeError('validate 必须同步返回错误字符串或 undefined');
	}
	return message;
}

/**
 * Resolve field bindings once when the application starts. A renamed field must not silently
 * disable its rule. Standalone samples without a schema check the submitted row instead.
 */
export function validationChain(validate, rules, application) {
	if (typeof validate !== 'function') { throw new TypeError('custom/validate.mjs 应导出 validate 函数'); }
	if (!Array.isArray(rules)) { throw new TypeError('custom/business.mts 应导出 rules 数组'); }
	const byTable = new Map();
	for (const [index, rule] of rules.entries()) {
		const at = 'custom/business.mts 第 ' + (index + 1) + ' 条规则';
		if (!rule || typeof rule.tableId !== 'string' || !rule.tableId || typeof rule.fieldId !== 'string' ||
			!rule.fieldId || typeof rule.check !== 'function') {
			throw new TypeError(at + '须指定 tableId、fieldId 和 check 函数');
		}
		const { tableId, fieldId, check } = rule;
		if (application && !application.tables.find(item => item.id === tableId)?.fields.some(item => item.id === fieldId)) {
			throw new Error(at + '引用的字段不存在 · ' + tableId + '.' + fieldId);
		}
		if (!byTable.has(tableId)) { byTable.set(tableId, []); }
		byTable.get(tableId).push(change => {
			if (!Object.hasOwn(change.record, fieldId)) { throw new Error(at + '的样例缺少字段 · ' + fieldId); }
			return check(change.record[fieldId], change);
		});
	}
	return change => {
		const checks = byTable.get(change.tableId);
		if (checks) {
			const snapshot = Object.freeze({ ...change });
			for (const check of checks) {
				const error = runValidation(check, snapshot);
				if (error !== undefined) { return error; }
			}
		}
		return validate(change);
	};
}

function validateChange(validate, change) {
	const message = runValidation(validate, change);
	if (message !== undefined) {
		throw new RequestError(422, message);
	}
}

/** Convert the decimal representation directly. Multiplying a floating-point price can lose a cent. */
function productAmounts(catalog, record) {
	const price = String(record[catalog.priceField]);
	if (!/^\d+(?:\.\d{1,2})?$/.test(price)) {
		throw new RequestError(400, '商品单价须大于零且最多保留两位小数');
	}
	const [whole, fraction = ''] = price.split('.');
	const priceCents = Number(whole + fraction.padEnd(2, '0'));
	if (!Number.isSafeInteger(priceCents) || priceCents <= 0) {
		throw new RequestError(400, '商品单价超出有效范围');
	}
	const stock = record[catalog.stockField];
	if (!Number.isSafeInteger(stock) || stock < 0) {
		throw new RequestError(400, '商品库存须为非负安全整数');
	}
	return { priceCents, stock };
}

/** Store owner and record in one transaction. Return only the same projection a fresh detail read would allow. */
export function write(database, application, table, operation, id, changes, validate, session) {
	let base;
	if (table.publication && operation === 'update') {
		const { $version, ...fields } = changes;
		if (!Number.isSafeInteger($version) || $version < 1) { throw new RequestError(400, '请指定编辑时的版本号'); }
		base = $version;
		changes = fields;
	}
	if (application.access) {
		if (!session?.member) { throw new RequestError(403, '写入记录需要登录成员'); }
		const grant = tableGrant(session, table.id);
		for (const key of Object.keys(changes)) {
			if ((operation === 'disable' || operation === 'enable') && key === table.activeFieldId) { continue; }
			if (grant.readFields && !grant.readFields.includes(key) || grant.writeFields && !grant.writeFields.includes(key)) {
				throw new RequestError(403, '当前角色不能写入此字段');
			}
		}
	}
	// Status changes must pass the dedicated permission and their own validation hook.
	if (application.access && operation !== 'disable' && operation !== 'enable' && table.activeFieldId && Object.hasOwn(changes, table.activeFieldId)) {
		throw new RequestError(403, '请通过停用操作修改启用状态');
	}
	const flow = table.workflow;
	if (flow?.nodeOnly?.some(key => Object.hasOwn(changes, key))) {
		throw new RequestError(403, '流程专属字段仅允许在指定操作中填写');
	}
	if (flow && Object.hasOwn(changes, flow.fieldId)) {
		throw new RequestError(403, '流程状态只能通过流转操作修改');
	}
	const commit = () => {
		const previous = operation === 'create' ? undefined : previousRow(database, table, id, session);
		if (flow && previous && (previous[flow.fieldId] !== flow.initial || lockedInstance(database, table, id))) {
			throw new RequestError(409, '仅初始状态的记录可编辑或停用');
		}
		const input = flow && !previous ? { ...changes, [flow.fieldId]: flow.initial } : changes;
		const record = candidate(table, previous, applyForm(database, application, table, previous, input, session));
		if (table.catalog) { productAmounts(table.catalog, record); }
		checkReservation(database, table, record, id);
		checkOrganizationKeys(database, table, record, id, session);
		checkReferences(database, application, table, record, previous, changes, session);

		// Custom validation receives the original text, allowing a domain-specific blank-value message.
		validateChange(validate, { tableId: table.id, operation, record, previous });
		for (const field of table.fields) {
			if (field.required && field.type === 'text' && !record[field.id].trim()) {
				throw new RequestError(400, '请填写' + field.label);
			}
		}
		const name = identifier(table.id);
		const fields = table.fields.map(field => identifier(field.id));
		const values = table.fields.map(field => sqlValue(record[field.id]));
		try {
			if (operation === 'create') {
				const sql = 'INSERT INTO ' + name + ' (' + fields.join(', ') + ') VALUES (' + fields.map(() => '?').join(', ') + ') RETURNING id';
				const created = database.prepare(sql).get(...values);
				if (application.access) {
					database.prepare('INSERT INTO _wiggly_ownership (tableId, recordId, memberId, organizationId) VALUES (?, ?, ?, ?)')
						.run(table.id, created.id, session.memberId, session.organizationId);
				}
				return table.publication ? saveDraft(database, table, created.id, session) : detail(database, table, created.id, session);
			}
			const sql = 'UPDATE ' + name + ' SET ' + fields.map(column => column + ' = ?').join(', ') + ' WHERE id = ?';
			database.prepare(sql).run(...values, id);
			return table.publication ? saveDraft(database, table, id, session, base) : detail(database, table, id, session);
		} catch (error) {
			if (error.errcode === 2067) { // SQLITE_CONSTRAINT_UNIQUE
				throw new RequestError(409, table.name + '的唯一字段值已存在');
			}
			throw error;
		}
	};
	// Synchronization takes the write lock once for all rows, including ownership and the run receipt.
	return database.isTransaction ? commit() : transaction(database, commit);
}

/** The role determines eligible actions. Ownership can further restrict the handler of a specific record. */
function canHandle(step, owner, session) {
	if (step.roleId !== session.roleId) { return false; }
	switch (step.handler) {
		case 'owner': return owner?.memberId === session.memberId;
		case 'organization': return owner?.organizationId === session.organizationId;
		case 'role': case undefined: return true;
		default: return false;
	}
}

/** Never expose internal owner identifiers through the public action picker. */
function recordOwner(database, table, id) {
	return database.prepare('SELECT memberId, organizationId FROM _wiggly_ownership WHERE tableId = ? AND recordId = ?').get(table.id, id);
}

/** Completed instances and those bound to a different workflow version are immutable. */
function lockedInstance(database, table, id) {
	const instance = database.prepare('SELECT revision, finished FROM _wiggly_instances WHERE tableId = ? AND recordId = ?').get(table.id, id);
	return instance && (instance.finished || instance.revision !== revisionOf(table.workflow));
}

/**
 * Return the current handler only to eligible colleagues. Rotation preserves member IDs,
 * while a revoked or reassigned handler must not leave a permanently locked work item.
 */
export function assignment(database, table, id, session, input) {
	const resolve = () => {
		const row = previousRow(database, table, id, session);
		const owner = recordOwner(database, table, id);
		const step = table.workflow.transitions.find(item => item.assignment && item.from === row[table.workflow.fieldId] && canHandle(item, owner, session));
		if (!step || lockedInstance(database, table, id) || table.activeFieldId && !row[table.activeFieldId]) {
			if (input === undefined) { return null; }
			throw new RequestError(409, '当前工单不可领取');
		}
		const team = [session.organizationId, session.roleId];
		const current = database.prepare('SELECT m.name, m.id FROM _wiggly_assignments a JOIN _wiggly_members m ON m.id=a.memberId WHERE a.tableId=? AND a.recordId=? AND m.organizationId=? AND m.roleId=?')
			.get(table.id, id, ...team);
		if (input === undefined) { return { name: current?.name ?? null, mine: current?.id === session.memberId, step: step.id }; }
		if (input.step !== step.id || input.previous !== (current?.name ?? null)) { throw new RequestError(409, '办理人已变化，请刷新工单'); }
		if (current && current.id !== session.memberId) { throw new RequestError(403, '只有当前领单人可转交'); }
		if (typeof input.name !== 'string') { throw new RequestError(400, '请填写成员名称'); }
		const target = input.name.trim() ? database.prepare('SELECT id, name FROM _wiggly_members WHERE name=? AND organizationId=? AND roleId=?')
			.get(input.name.trim(), ...team) : { id: session.memberId, name: session.member.name };
		if (!target) { throw new RequestError(400, '请选择本组织同角色成员'); }
		database.prepare('INSERT INTO _wiggly_assignments VALUES (?,?,?) ON CONFLICT(tableId, recordId) DO UPDATE SET memberId=excluded.memberId')
			.run(table.id, id, target.id);
		return { name: target.name, mine: target.id === session.memberId, step: step.id };
	};
	return input === undefined ? resolve() : transaction(database, resolve);
}

/** Resolve action availability from the scoped row and authenticated member, not the page. */
export function actions(database, table, id, session) {
	const row = previousRow(database, table, id, session);
	if (table.activeFieldId && !row[table.activeFieldId] || lockedInstance(database, table, id)) { return []; }
	const owner = recordOwner(database, table, id);
	return table.workflow.transitions.filter(step =>
		step.from === row[table.workflow.fieldId] && canHandle(step, owner, session) &&
		(!step.assignment || assignment(database, table, id, session)?.mine)).map(step => step.id);
}

/** Check table grants as well as node rights. A handler never acquires general PATCH access. */
function checkStep(table, step, changes, session) {
	const grant = tableGrant(session, table.id);
	for (const key of Object.keys(changes)) {
		if (!step.fields?.includes(key) || key === table.activeFieldId || key === table.workflow.fieldId ||
			(grant.readFields && !grant.readFields.includes(key)) || (grant.writeFields && !grant.writeFields.includes(key))) {
			throw new RequestError(403, '当前操作不允许填写该字段');
		}
	}
}

/** Validate fields, run the application hook, persist the next state and log the decision atomically. */
export function transition(database, application, table, id, step, session, validate, changes = {}) {
	return transaction(database, () => {
		const previous = previousRow(database, table, id, session);
		const flow = table.workflow;
		if (!canHandle(step, recordOwner(database, table, id), session)) {
			throw new RequestError(403, '当前成员不是这条记录的处理人');
		}
		if (table.activeFieldId && !previous[table.activeFieldId]) {
			throw new RequestError(409, '已停用的记录不能流转');
		}
		const revision = revisionOf(flow);
		if (lockedInstance(database, table, id) || previous[flow.fieldId] !== step.from) {
			throw new RequestError(409, '当前状态不能执行该操作，请刷新后重试');
		}
		if (step.assignment) {
			if (!assignment(database, table, id, session)?.mine) { throw new RequestError(403, '请由领单人办理'); }
			database.prepare('DELETE FROM _wiggly_assignments WHERE tableId=? AND recordId=?').run(table.id, id);
		}
		checkStep(table, step, changes, session);
		const input = applyForm(database, application, table, previous, changes, session, step.from === flow.initial);
		const record = candidate(table, previous, { ...input, [flow.fieldId]: step.to });
		for (const field of table.fields) {
			if ((field.required || step.required?.includes(field.id)) &&
				(record[field.id] === null || (field.type === 'text' && !record[field.id].trim()))) {
				throw new RequestError(400, '请填写' + field.label);
			}
		}
		checkReservation(database, table, record, id);
		checkOrganizationKeys(database, table, record, id, session);
		checkReferences(database, application, table, record, previous, changes, session);
		const { member, organizationId, roleId } = session;
		validateChange(validate, {
			tableId: table.id, operation: 'transition', previous, record,
			transition: Object.freeze({ ...step }), member: Object.freeze({ ...member })
		});
		const keys = [...Object.keys(input), flow.fieldId];
		const sql = 'UPDATE ' + identifier(table.id) + ' SET ' + keys.map(key => identifier(key) + ' = ?').join(', ') + ' WHERE id = ?';
		try {
			database.prepare(sql).run(...keys.map(key => sqlValue(record[key])), id);
		} catch (error) {
			if (error.errcode === 2067) { throw new RequestError(409, table.name + '的唯一字段值已存在'); }
			throw error;
		}
		const finished = !flow.transitions.some(item => item.from === step.to);
		database.prepare(`INSERT INTO _wiggly_instances (tableId, recordId, revision, finished) VALUES (?, ?, ?, ?)
			ON CONFLICT(tableId, recordId) DO UPDATE SET finished = excluded.finished`).run(table.id, id, revision, Number(finished));
		const entry = database.prepare(`INSERT INTO _wiggly_history
			(tableId, recordId, member, organizationId, organization, roleId, role, transitionId, action, "from", "to")
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
			table.id, id, member.name, organizationId, member.organization, roleId, member.role, step.id, step.name, step.from, step.to
		);
		const changed = Object.entries(input).filter(([key, value]) => previous[key] !== value);
		if (changed.length) {
			database.prepare('INSERT INTO _wiggly_history_fields (historyId, changes) VALUES (?, ?)')
				.run(entry.lastInsertRowid, JSON.stringify(Object.fromEntries(changed)));
		}
		// Completing a task can remove its read grant in the same transaction.
		if (tableGrant(session, table.id)?.pendingOnly) { return { id }; }
		return detail(database, table, id, session);
	});
}

/** Reapply today's role on historical values. A historical reference must never reveal an out-of-scope ID. */
export function history(database, table, id, session) {
	detail(database, table, id, session, []);
	const grant = tableGrant(session, table.id);
	const visible = new Set(table.fields.filter(field => !field.reference && (!grant.readFields || grant.readFields.includes(field.id))).map(field => field.id));
	const entries = database.prepare(`SELECT h.id, h.createdAt, h.member, h.organization, h.role, h.action, h."from", h."to", f.changes
		FROM _wiggly_history h LEFT JOIN _wiggly_history_fields f ON f.historyId = h.id
		WHERE h.tableId = ? AND h.recordId = ? ORDER BY h.id DESC`).all(table.id, id);
	return entries.map(({ changes, ...entry }) => {
		if (!changes) { return entry; }
		const fields = Object.entries(JSON.parse(changes)).filter(([key]) => visible.has(key));
		return fields.length ? { ...entry, changes: Object.fromEntries(fields) } : entry;
	});
}

/** Read only this member's visible IDs. A disabled item disappears without exposing its data. */
export function favorites(database, table, session) {
	const active = table.activeFieldId ? ' AND p.' + identifier(table.activeFieldId) + ' = 1' : '';
	const values = [session.memberId, table.id];
	const scope = ownership(session, table.id, 'p.id', values);
	return database.prepare(`SELECT p.id FROM _wiggly_favorites f
		JOIN ${identifier(table.id)} p ON p.id = f.productId
		WHERE f.memberId = ? AND f.tableId = ?${active}${scope ? ' AND ' + scope : ''} ORDER BY p.id`)
		.all(...values).map(row => row.id);
}

/** Set the desired state, never toggle on retry. Availability and the resulting set share one transaction. */
export function setFavorite(database, table, session, input) {
	const { productId, favorite } = input;
	if (Object.keys(input).length !== 2 || !Number.isSafeInteger(productId) || productId < 1 || typeof favorite !== 'boolean') {
		throw new RequestError(400, '只允许提交正整数商品标识和布尔值收藏状态');
	}
	return transaction(database, () => {
		const product = previousRow(database, table, productId, session);
		if (favorite) {
			if (table.activeFieldId && !product[table.activeFieldId]) {
				throw new RequestError(409, '商品已停用');
			}
			database.prepare(`INSERT INTO _wiggly_favorites (memberId, tableId, productId)
				VALUES (?, ?, ?) ON CONFLICT (memberId, tableId, productId) DO NOTHING`)
				.run(session.memberId, table.id, productId);
		} else {
			database.prepare('DELETE FROM _wiggly_favorites WHERE memberId = ? AND tableId = ? AND productId = ?')
				.run(session.memberId, table.id, productId);
		}
		return favorites(database, table, session);
	});
}

/** The client supplies product IDs and quantities only. Prices and buyer identity are server-owned. */
function orderLines(input) {
	const { requestId, items } = input;
	if (Object.keys(input).some(key => !['requestId', 'items', 'shipping'].includes(key)) || typeof requestId !== 'string'
		|| !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
		|| !Array.isArray(items) || !items.length) {
		throw new RequestError(400, '请提交有效的下单请求标识和非空商品明细');
	}
	const lines = new Map();
	for (const item of items) {
		if (!item || Object.keys(item).length !== 2 || !Number.isSafeInteger(item.productId) || item.productId < 1
			|| !Number.isSafeInteger(item.quantity) || item.quantity < 1) {
			throw new RequestError(400, '每项只允许填写商品标识和数量，且均须为正整数');
		}
		if (lines.has(item.productId)) {
			throw new RequestError(400, '订单中不能重复添加同一商品');
		}
		lines.set(item.productId, item.quantity);
	}
	return lines;
}

const orderColumns = 'id, createdAt, member, totalCents, items';

/** Members see logistics and progress, but never staff names or transfer references. */
function orderSnapshot({ items, events, destination, ...row }, manager, includeAddress = true) {
	return {
		...row, items: JSON.parse(items), ...(destination && includeAddress && { shipping: JSON.parse(destination) }),
		events: JSON.parse(events).map(event => {
			const { action, amountCents, createdAt, reference } = event;
			return manager ? event : { action, amountCents, createdAt, ...(action === 'ship' && { reference }) };
		})
	};
}

const receiptColumns = `${orderColumns}, (SELECT destination FROM _wiggly_shipping WHERE orderId = _wiggly_orders.id) AS destination, (
	SELECT json_group_array(json_object('action', e.action, 'amountCents', e.amountCents, 'createdAt', e.createdAt,
		'actor', e.actor, 'channel', e.channel, 'reference', e.reference) ORDER BY e.id)
	FROM _wiggly_order_events e WHERE e.orderId = _wiggly_orders.id
) AS events`;

/** A cart is one immutable receipt. Never expose a partial order or a total for invisible lines. */
export function orders(database, table, session, scope) {
	const values = [table.id];
	const filters = ['tableId = ?'];
	if (scope !== 'all') {
		filters.push('memberId = ?');
		values.push(session.memberId);
	}
	const allowed = ownership(session, table.id, "json_extract(line.value, '$.productId')", values);
	if (allowed) { filters.push('NOT EXISTS (SELECT 1 FROM json_each(items) line WHERE NOT ' + allowed + ')'); }
	const sql = 'SELECT ' + receiptColumns + ' FROM _wiggly_orders WHERE ' + filters.join(' AND ') + ' ORDER BY id DESC';
	return database.prepare(sql).all(...values).map(row => orderSnapshot(row, scope === 'all', scope !== 'all' || session.grants.some(grant => grant.pageId === 'table:' + table.id && grant.actions.includes('fulfill'))));
}

/** Only explicit cash movements accept an amount. A carrier reference is not a receipt. */
function orderEvent(input) {
	const { action, reference, amountCents } = input;
	const monetary = action === 'pay' || action === 'refund';
	if (!monetary && action !== 'ship' && action !== 'cancel') {
		throw new RequestError(400, '请选择收款、发货、全额退款或取消订单');
	}
	if (Object.keys(input).length !== (monetary ? 3 : action === 'ship' ? 2 : 1)) {
		throw new RequestError(400, '请仅提交当前订单操作需要的字段');
	}
	if (action !== 'cancel' && (typeof reference !== 'string' || !/^[^\s\x00-\x1F\x7F]{1,96}$/u.test(reference))) {
		throw new RequestError(400, '请输入有效的流水号或物流单号，不含空白，最多 96 个字符');
	}
	if (monetary && (!Number.isSafeInteger(amountCents) || amountCents < 1)) {
		throw new RequestError(400, '收退款金额须为以分为单位的正整数');
	}
	return { action, reference: action === 'cancel' ? null : reference, amountCents: monetary ? amountCents : 0 };
}

/** Reverse checkout against the current stock, including products taken off sale after checkout. */
function returnStock(database, table, rows, validate) {
	const { stockField } = table.catalog;
	const update = database.prepare('UPDATE ' + identifier(table.id) + ' SET ' + identifier(stockField) + ' = ? WHERE id = ?');
	for (const { previous, quantity } of rows) {
		const stock = previous[stockField] + quantity;
		if (!Number.isSafeInteger(stock)) { throw new RequestError(409, '退回后库存超过有效范围'); }
		const record = candidate(table, previous, { [stockField]: stock });
		validateChange(validate, { tableId: table.id, operation: 'update', previous, record });
		update.run(stock, previous.id);
	}
}

/** Serialize the state check, stock reversal and one ledger entry under the checkout write lock.
 * An exact retry returns the original acknowledgment even after a later shipment or refund. */
export function fulfillOrder(database, table, id, input, validate, { channel, staff }) {
	const { action, reference, amountCents } = orderEvent(input);
	return transaction(database, () => {
		const order = database.prepare('SELECT totalCents, items FROM _wiggly_orders WHERE tableId = ? AND id = ?').get(table.id, id);
		if (!order) { throw new RequestError(404, '订单不存在'); }
		// An adapter may only attest a payment. Staff must still see every line of the receipt.
		if (channel === 'callback' && action !== 'pay') { throw new RequestError(403, '回调只能确认收款'); }
		const rows = channel === 'callback' ? [] : JSON.parse(order.items).map(item => ({
			quantity: item.quantity, previous: previousRow(database, table, item.productId, staff)
		}));
		if (amountCents && amountCents !== order.totalCents) { throw new RequestError(409, '收退款金额与订单不一致'); }
		const events = database.prepare('SELECT * FROM _wiggly_order_events WHERE orderId = ? ORDER BY id').all(id);
		const prior = events.find(event => event.action === action);
		const actorId = channel === 'callback' ? null : staff.memberId;
		const actor = channel === 'callback' ? '支付回调' : staff.member.name;
		if (prior) {
			if (prior.reference !== reference || prior.channel !== channel || prior.actorId !== actorId || prior.amountCents !== amountCents) {
				throw new RequestError(409, '该操作已由其他凭据或流水完成，请先核对订单');
			}
			return { orderId: id, action, reference, amountCents, createdAt: prior.createdAt };
		}
		const last = events.at(-1)?.action;
		const allowed = !last ? ['pay', 'cancel'] : last === 'pay' ? ['ship', 'refund'] : last === 'ship' ? ['refund'] : [];
		if (!allowed.includes(action)) { throw new RequestError(409, '当前订单状态不支持该操作，请刷新订单'); }
		if (amountCents && database.prepare('SELECT 1 FROM _wiggly_order_events WHERE moneyReference = ?').get(reference)) {
			throw new RequestError(409, '收退款流水号已经使用');
		}
		if (action === 'refund' || action === 'cancel') { returnStock(database, table, rows, validate); }
		return database.prepare(`INSERT INTO _wiggly_order_events (orderId, action, channel, actorId, actor, reference, amountCents)
			VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING orderId, action, reference, amountCents, createdAt`)
			.get(id, action, channel, actorId, actor, reference, amountCents);
	});
}

/** Serialize retries, stock deductions and the immutable order snapshot under one SQLite write lock. */
export function placeOrder(database, table, session, input, validate) {
	const lines = orderLines(input);
	let destination;
	if (input.shipping !== undefined) {
		const problem = shippingIssue(input.shipping);
		if (problem) { throw new RequestError(400, problem); }
		const { recipient, phone, address } = input.shipping;
		destination = JSON.stringify({ recipient: recipient.trim(), phone: phone.trim(), address: address.trim() });
	}

	const requestId = input.requestId.toLowerCase();
	return transaction(database, () => {
		const existing = database.prepare('SELECT ' + receiptColumns + ' FROM _wiggly_orders WHERE tableId = ? AND memberId = ? AND requestId = ?')
			.get(table.id, session.memberId, requestId);
		if (existing) {
			const order = orderSnapshot(existing);
			// A role change can narrow the catalog between submission and retry.
			for (const item of order.items) { previousRow(database, table, item.productId, session); }
			if (JSON.stringify(order.shipping) !== destination) { throw new RequestError(409, '该订单的收货信息已变更'); }
			if (order.items.length !== lines.size || order.items.some(item => lines.get(item.productId) !== item.quantity)) {
				throw new RequestError(409, '该请求标识已用于其他订单明细');
			}
			return { created: false, order };
		}
		if (!table.shipping && destination) { throw new RequestError(400, '当前商品表未开启收货信息'); }
		if (table.shipping && !destination) { throw new RequestError(400, '请填写收货信息'); }
		const { stockField, nameField } = table.catalog;
		const update = database.prepare('UPDATE ' + identifier(table.id) + ' SET ' + identifier(stockField) + ' = ? WHERE id = ?');
		const items = [];
		let totalCents = 0;
		for (const [productId, quantity] of lines) {
			const previous = previousRow(database, table, productId, session);
			const name = previous[nameField];
			if (table.activeFieldId && !previous[table.activeFieldId]) {
				throw new RequestError(409, '商品已停用 · ' + name);
			}
			const { stock, priceCents } = productAmounts(table.catalog, previous);
			if (stock < quantity) {
				throw new RequestError(409, '商品库存不足 · ' + name);
			}
			totalCents += quantity * priceCents;
			if (!Number.isSafeInteger(totalCents)) {
				throw new RequestError(400, '订单总金额超出有效范围');
			}
			const record = candidate(table, previous, { [stockField]: stock - quantity });
			validateChange(validate, { tableId: table.id, operation: 'update', previous, record });
			update.run(record[stockField], productId);
			items.push({ productId, name, priceCents, quantity });
		}
		const saved = database.prepare(`INSERT INTO _wiggly_orders (tableId, memberId, member, requestId, totalCents, items)
			VALUES (?, ?, ?, ?, ?, ?) RETURNING ${orderColumns}`).get(
			table.id, session.memberId, session.member.name, requestId, totalCents, JSON.stringify(items)
		);
		if (destination) {
			database.prepare('INSERT INTO _wiggly_shipping (orderId, destination) VALUES (?, ?)').run(saved.id, destination);
		}
		return { created: true, order: orderSnapshot({ ...saved, destination, events: '[]' }) };
	});
}
