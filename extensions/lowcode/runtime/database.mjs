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

/** The exported bootstrap script and live deployments share a single schema definition. */
export function schemaSql(application) {
	return ['PRAGMA foreign_keys = ON;', 'BEGIN IMMEDIATE;', ...migrationPlan(undefined, application).sql, 'COMMIT;', ''].join('\n');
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
	for (const { name } of existing) {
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

export function write(database, application, table, operation, id, changes, validate) {
	return transaction(database, () => {
		const previous = operation === 'create' ? undefined : Object.freeze(detail(database, table, id));
		const record = candidate(table, previous, changes);
		checkReferences(database, application, table, record, previous);

		// Custom validation receives the original text, allowing a domain-specific blank-value message.
		const message = runValidation(validate, { tableId: table.id, operation, record, previous });
		if (message !== undefined) {
			throw new RequestError(422, message);
		}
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
