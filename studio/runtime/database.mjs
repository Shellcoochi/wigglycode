/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
		(active ? ' DEFAULT 1' : '') + (field.unique ? ' UNIQUE' : '');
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
const historySql = `CREATE TABLE "_wiggly_history" (
	id INTEGER PRIMARY KEY, tableId TEXT NOT NULL, recordId INTEGER NOT NULL,
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	member TEXT NOT NULL, organizationId TEXT NOT NULL, organization TEXT NOT NULL, roleId TEXT NOT NULL, role TEXT NOT NULL,
	transitionId TEXT NOT NULL, action TEXT NOT NULL, "from" TEXT NOT NULL, "to" TEXT NOT NULL
) STRICT`;
const ordersSql = `CREATE TABLE "_wiggly_orders" (
	id INTEGER PRIMARY KEY, tableId TEXT NOT NULL, memberId TEXT NOT NULL, member TEXT NOT NULL, requestId TEXT NOT NULL,
	createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
	totalCents INTEGER NOT NULL CHECK (totalCents > 0), items TEXT NOT NULL, UNIQUE (tableId, memberId, requestId)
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
		{ name: '_wiggly_members', sql: membersSql, enabled: application.access },
		{ name: '_wiggly_history', sql: historySql, enabled: hasWorkflow },
		{ name: '_wiggly_orders', sql: ordersSql, enabled: hasCatalog },
		{ name: '_wiggly_favorites', sql: favoritesSql, enabled: hasCatalog }
	];
	for (const system of internal) {
		if (system.enabled && !existing.some(row => row.name === system.name)) {
			sql.push(system.sql + ';');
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
		for (const field of table.fields.filter(field => !columns.includes(field.id))) {
			if (field.required || field.unique || field.id === table.activeFieldId) {
				blocked.push('新增必填、唯一或状态字段需要手动迁移 · ' + table.id + '.' + field.id);
			} else {
				sql.push('ALTER TABLE ' + identifier(table.id) + ' ADD COLUMN ' + columnSql(table, field) + ';');
			}
		}
		if (table.workflow) {
			planWorkflow(database, table, columns, sql, blocked);
		}
	}
	return { sql, blocked };
}

/** Acquire the write lock before reading schema or evaluating a business rule. */
function transaction(database, run) {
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
		if (field.type === 'boolean' && row[field.id] !== null) {
			row[field.id] = row[field.id] === 1;
		}
	}
	return row;
}

export function detail(database, table, id) {
	return fromRow(table, database.prepare('SELECT * FROM ' + identifier(table.id) + ' WHERE id = ?').get(id));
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

export function list(database, table, search) {
	const filters = [];
	const values = [];
	const fields = [...table.fields, { id: 'id', type: 'reference' }, { id: 'createdAt', type: 'datetime' }];
	for (const [key, text] of search) {
		if (key === 'q') {
			// instr treats percent and underscore as literal user text.
			filters.push('(' + fields.map(field => 'instr(lower(' + identifier(field.id) + '), lower(?)) > 0').join(' OR ') + ')');
			values.push(...fields.map(() => text));
			continue;
		}
		const field = fields.find(field => field.id === key);
		if (!field) {
			throw new RequestError(400, '未知的筛选字段 · ' + key);
		}
		filters.push(identifier(field.id) + ' = ?');
		values.push(filterValue(field, text));
	}
	const where = filters.length ? ' WHERE ' + filters.join(' AND ') : '';
	const query = database.prepare('SELECT * FROM ' + identifier(table.id) + where + ' ORDER BY id DESC');
	return query.all(...values).map(row => fromRow(table, row));
}

/** Keep the foreign key check independent of optional, designer-configured status rules. */
function checkReferences(database, application, table, record, previous) {
	for (const field of table.fields) {
		if (field.type !== 'reference' || record[field.id] === null) {
			continue;
		}
		const target = database.prepare('SELECT * FROM ' + identifier(field.reference) + ' WHERE id = ?').get(record[field.id]);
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

/** Validate a complete candidate, including unchanged fields of a partial update. */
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

export function write(database, application, table, operation, id, changes, validate) {
	// Status changes must pass the dedicated permission and the custom "disable" validation hook.
	if (application.access && operation !== 'disable' && table.activeFieldId && Object.hasOwn(changes, table.activeFieldId)) {
		throw new RequestError(403, '请通过停用操作修改启用状态');
	}
	const flow = table.workflow;
	if (flow && Object.hasOwn(changes, flow.fieldId)) {
		throw new RequestError(403, '流程状态只能通过流转操作修改');
	}
	return transaction(database, () => {
		const previous = operation === 'create' ? undefined : Object.freeze(detail(database, table, id));
		if (flow && previous && previous[flow.fieldId] !== flow.initial) {
			throw new RequestError(409, '仅初始状态的记录可编辑或停用');
		}
		const input = flow && !previous ? { ...changes, [flow.fieldId]: flow.initial } : changes;
		const record = candidate(table, previous, input);
		if (table.catalog) { productAmounts(table.catalog, record); }
		checkReferences(database, application, table, record, previous);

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
				const sql = 'INSERT INTO ' + name + ' (' + fields.join(', ') + ') VALUES (' + fields.map(() => '?').join(', ') + ') RETURNING *';
				return fromRow(table, database.prepare(sql).get(...values));
			}
			const sql = 'UPDATE ' + name + ' SET ' + fields.map(column => column + ' = ?').join(', ') + ' WHERE id = ? RETURNING *';
			return fromRow(table, database.prepare(sql).get(...values, id));
		} catch (error) {
			if (error.errcode === 2067) { // SQLITE_CONSTRAINT_UNIQUE
				throw new RequestError(409, table.name + '的唯一字段值已存在');
			}
			throw error;
		}
	});
}

/** Read the state under the write lock. A concurrent or repeated submission sees the completed transition. */
export function transition(database, table, id, step, session, validate) {
	return transaction(database, () => {
		const previous = Object.freeze(detail(database, table, id));
		const { fieldId } = table.workflow;
		if (table.activeFieldId && !previous[table.activeFieldId]) {
			throw new RequestError(409, '已停用的记录不能流转');
		}
		if (previous[fieldId] !== step.from) {
			throw new RequestError(409, '当前状态不能执行该操作，请刷新后重试');
		}
		const record = candidate(table, previous, { [fieldId]: step.to });
		const { member, organizationId, roleId } = session;
		validateChange(validate, {
			tableId: table.id, operation: 'transition', previous, record,
			transition: Object.freeze({ ...step }), member: Object.freeze({ ...member })
		});
		const sql = 'UPDATE ' + identifier(table.id) + ' SET ' + identifier(fieldId) + ' = ? WHERE id = ? RETURNING *';
		const row = database.prepare(sql).get(step.to, id);
		// Snapshot display names so a subsequent role rename cannot rewrite the historical decision.
		database.prepare(`INSERT INTO _wiggly_history
			(tableId, recordId, member, organizationId, organization, roleId, role, transitionId, action, "from", "to")
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
			table.id, id, member.name, organizationId, member.organization, roleId, member.role, step.id, step.name, step.from, step.to
		);
		return fromRow(table, row);
	});
}

export function history(database, table, id) {
	detail(database, table, id);
	return database.prepare(`SELECT id, createdAt, member, organization, role, action, "from", "to"
		FROM _wiggly_history WHERE tableId = ? AND recordId = ? ORDER BY id DESC`).all(table.id, id);
}

/** Read only this member's visible IDs. A disabled item disappears without exposing its data. */
export function favorites(database, table, session) {
	const active = table.activeFieldId ? ' AND p.' + identifier(table.activeFieldId) + ' = 1' : '';
	return database.prepare(`SELECT p.id FROM _wiggly_favorites f
		JOIN ${identifier(table.id)} p ON p.id = f.productId
		WHERE f.memberId = ? AND f.tableId = ?${active} ORDER BY p.id`)
		.all(session.memberId, table.id).map(row => row.id);
}

/** Set the desired state, never toggle on retry. Availability and the resulting set share one transaction. */
export function setFavorite(database, table, session, input) {
	const { productId, favorite } = input;
	if (Object.keys(input).length !== 2 || !Number.isSafeInteger(productId) || productId < 1 || typeof favorite !== 'boolean') {
		throw new RequestError(400, '只允许提交正整数商品标识和布尔值收藏状态');
	}
	return transaction(database, () => {
		if (favorite) {
			const product = detail(database, table, productId);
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
	if (Object.keys(input).length !== 2 || typeof requestId !== 'string'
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

function orderSnapshot(row) {
	return { ...row, items: JSON.parse(row.items) };
}

export function orders(database, table, session, scope) {
	const query = 'SELECT ' + orderColumns + ' FROM _wiggly_orders WHERE tableId = ?';
	const rows = scope === 'all'
		? database.prepare(query + ' ORDER BY id DESC').all(table.id)
		: database.prepare(query + ' AND memberId = ? ORDER BY id DESC').all(table.id, session.memberId);
	return rows.map(orderSnapshot);
}

/** Serialize retries, stock deductions and the immutable order snapshot under one SQLite write lock. */
export function placeOrder(database, table, session, input, validate) {
	const lines = orderLines(input);
	const requestId = input.requestId.toLowerCase();
	return transaction(database, () => {
		const existing = database.prepare('SELECT ' + orderColumns + ' FROM _wiggly_orders WHERE tableId = ? AND memberId = ? AND requestId = ?')
			.get(table.id, session.memberId, requestId);
		if (existing) {
			const order = orderSnapshot(existing);
			if (order.items.length !== lines.size || order.items.some(item => lines.get(item.productId) !== item.quantity)) {
				throw new RequestError(409, '该请求标识已用于其他订单明细');
			}
			return { created: false, order };
		}
		const { stockField, nameField } = table.catalog;
		const update = database.prepare('UPDATE ' + identifier(table.id) + ' SET ' + identifier(stockField) + ' = ? WHERE id = ?');
		const items = [];
		let totalCents = 0;
		for (const [productId, quantity] of lines) {
			const previous = Object.freeze(detail(database, table, productId));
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
		return { created: true, order: orderSnapshot(saved) };
	});
}
