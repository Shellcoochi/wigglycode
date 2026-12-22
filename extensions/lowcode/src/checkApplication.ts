/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Application, Field, Table } from './application';
import { ApplicationCheckError } from './applicationCheckError';
import { Delivery } from './delivery';
import { buildSource } from './generation';
import type { Design } from './forms';

type Value = string | number | boolean | null;
type Fields = Record<string, Value>;
type Row = Fields & { id: number; createdAt: string };

/** Local failures are safe to display but cannot be corrected by changing a design. */
class ServiceError extends Error { }

function expect(condition: boolean, step: string): asserts condition {
	if (!condition) {
		throw new ApplicationCheckError(step + ' · 返回结果不符');
	}
}

function sample(field: Field, changed = false): Value {
	switch (field.type) {
		case 'text': return changed ? '修改样例' : '验证样例';
		case 'number': return changed ? 1 : 0;
		case 'datetime': return changed ? '2026-01-02T09:00' : '2026-01-01T09:00';
		case 'boolean': return !changed;
		case 'reference': return null;
	}
}

function writable(table: Table, row: Row): Fields {
	return Object.fromEntries(table.fields.map(field => [field.id, row[field.id]]));
}

/** When seeding stalls, every remaining table depends on another pending table. Exclude any acyclic prefix. */
function requiredCycle(pending: Set<Table>): string {
	const remaining = new Map([...pending].map(table => [table.id, table]));
	const seen = new Map<string, number>();
	const path: string[] = [];
	let current = pending.values().next().value!;
	while (!seen.has(current.id)) {
		seen.set(current.id, path.length);
		const field = current.fields.find(field => field.required && field.reference && remaining.has(field.reference))!;
		path.push(current.id + '.' + field.id);
		current = remaining.get(field.reference!)!;
	}
	return [...path.slice(seen.get(current.id)), current.id].join(' → ');
}

/** One isolated row per reachable table makes unexpected inserts and lost history observable in list responses. */
class BusinessChecks {
	private readonly rows = new Map<string, Row>();
	private readonly skipped: string[] = [];
	private edited = 0;
	private filtered = 0;
	private unique = 0;
	private invalidReferences = 0;
	private disabled = 0;
	private rejected = 0;

	constructor(private readonly app: Application, private readonly url: string, private readonly signal: AbortSignal) { }

	private async request(step: string, path: string, status = 200, method = 'GET', fields?: Fields): Promise<unknown> {
		this.signal.throwIfAborted();
		let response: Response;
		try {
			response = await fetch(this.url + path, {
				redirect: 'error', signal: AbortSignal.any([this.signal, AbortSignal.timeout(5000)]),
				method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields)
			});
		} catch {
			throw new ServiceError(step + ' · 无法连接隔离服务或请求超时');
		}
		if (response.status !== status) {
			const message = step + ' · HTTP ' + response.status + '，预期 ' + status;
			if (![200, 201, 400, 409, 422].includes(response.status)) { throw new ServiceError(message); }
			throw new ApplicationCheckError(message);
		}
		try {
			return await response.json();
		} catch {
			throw new ServiceError(step + ' · 无法读取接口返回的 JSON');
		}
	}

	async run(files: Record<string, string>): Promise<string[]> {
		expect(isDeepStrictEqual(await this.request('应用结构', '/api/schema'), JSON.parse(files['application.json'])), '应用结构');
		expect(isDeepStrictEqual(await this.request('表单布局', '/forms.json'), JSON.parse(files['public/forms.json'])), '表单布局');
		for (const table of this.app.tables) {
			const step = table.id + ' 初始列表';
			expect(isDeepStrictEqual(await this.request(step, '/api/' + table.id), []), step);
		}
		await this.seed();
		const tables = this.app.tables.filter(table => this.rows.has(table.id));
		for (const table of tables) {
			await this.checkRecord(table);
		}
		// Change status only after all successful associations have been verified.
		for (const table of tables) {
			await this.checkRules(table, tables);
		}
		return [
			'隔离数据库验证通过 · ' + this.app.tables.length + ' 张表的列表与表单，' + tables.length + ' 张表的新增和详情',
			'已验证编辑 ' + this.edited + ' 张表，筛选 ' + this.filtered + ' 个字段，重复写入拦截 ' + this.unique + ' 张表',
			'已验证无效关联 ' + this.invalidReferences + ' 个，停用 ' + this.disabled + ' 张表，拒绝新增并保留历史 ' + this.rejected + ' 组',
			...this.skipped
		];
	}

	/** Only required references constrain creation order. Nullable back-edges are populated after seeding. */
	private async seed(): Promise<void> {
		const pending = new Set(this.app.tables);
		while (pending.size) {
			const before = pending.size;
			for (const table of pending) {
				if (table.fields.some(field => field.required && field.reference && !this.rows.has(field.reference))) {
					continue;
				}
				const fields = Object.fromEntries(table.fields.filter(field => field.id !== table.activeFieldId).map(field =>
					[field.id, field.reference ? this.rows.get(field.reference)?.id ?? null : sample(field)]
				));
				const step = table.id + ' 新增';
				const row = await this.request(step, '/api/' + table.id, 201, 'POST', fields) as Row;
				expect(Number.isSafeInteger(row?.id) && row.id > 0 && Number.isFinite(Date.parse(row.createdAt)), step);
				if (table.activeFieldId) { fields[table.activeFieldId] = true; }
				expect(isDeepStrictEqual(writable(table, row), fields), step);
				this.rows.set(table.id, row);
				pending.delete(table);
			}
			if (before === pending.size) {
				throw new ApplicationCheckError('必填关联无法创建首条记录 · ' + requiredCycle(pending) + '，请将环中至少一个外键改为可空');
			}
		}
	}

	private async patch(table: Table, changes: Fields, step: string, disable = false): Promise<void> {
		const row = this.rows.get(table.id)!;
		const path = '/api/' + table.id + '/' + row.id;
		const expected = { ...row, ...changes };
		const result = disable ? await this.request(step, path + '/disable', 200, 'POST') :
			await this.request(step, path, 200, 'PATCH', changes);
		expect(isDeepStrictEqual(result, expected), step);
		expect(isDeepStrictEqual(await this.request(step, path), expected), step);
		Object.assign(row, changes);
	}

	private async checkRecord(table: Table): Promise<void> {
		const row = this.rows.get(table.id)!;
		const path = '/api/' + table.id;
		const detail = table.id + ' 详情';
		expect(isDeepStrictEqual(await this.request(detail, path + '/' + row.id), row), detail);
		const links: Fields = {};
		for (const field of table.fields) {
			if (!field.reference) { continue; }
			if (row[field.id] === null) {
				links[field.id] = this.rows.get(field.reference)!.id;
			}
			await this.request(table.id + '.' + field.id + ' 无效关联', path + '/' + row.id, 400, 'PATCH', { [field.id]: Number.MAX_SAFE_INTEGER });
			this.invalidReferences++;
		}
		if (Object.keys(links).length) {
			await this.patch(table, links, table.id + ' 补充关联');
			this.edited++;
		} else {
			const field = table.fields.find(field => !field.reference && field.id !== table.activeFieldId)
				?? table.fields.find(field => field.type === 'boolean' || !field.required && row[field.id] !== null);
			if (field) {
				const original = row[field.id];
				const step = table.id + '.' + field.id + ' 编辑';
				await this.patch(table, { [field.id]: sample(field, true) }, step);
				// Other tables may require this boolean to be true for their own positive cases.
				await this.patch(table, { [field.id]: original }, step);
				this.edited++;
			} else {
				await this.patch(table, writable(table, row), table.id + ' 更新');
				this.skipped.push('未覆盖换绑 · ' + table.id + ' 仅有必填关联字段，每个目标表只有一条样例');
			}
		}

		if (table.fields.some(field => field.unique && row[field.id] !== null)) {
			await this.request(table.id + ' 重复写入', path, 409, 'POST', writable(table, row));
			this.unique++;
		}
		expect(isDeepStrictEqual(await this.request(table.id + ' 列表', path), [row]), table.id + ' 列表');
		const page = this.app.pages.find(page => page.tableId === table.id)!;
		for (const id of page.filters.length ? page.filters : ['id']) {
			if (row[id] === null) { continue; }
			const step = table.id + '.' + id + ' 筛选';
			const query = path + '?' + id + '=';
			const value = row[id];
			const field = table.fields.find(field => field.id === id);
			const other = id === 'createdAt' ? new Date(Date.parse(row.createdAt) + 1000).toISOString() :
				field && !field.reference ? sample(field, true)! : Number.MAX_SAFE_INTEGER;
			expect(isDeepStrictEqual(await this.request(step, query + encodeURIComponent(value)), [row]), step);
			expect(isDeepStrictEqual(await this.request(step, query + encodeURIComponent(other)), []), step);
			this.filtered++;
		}
	}

	/** A rule can gate any boolean, not just the table's designated disable field. Toggle one gate at a time. */
	private async checkRules(parent: Table, tables: Table[]): Promise<void> {
		const incoming = this.app.rules.filter(rule => rule.enabled && tables.some(table => table.id === rule.tableId &&
			table.fields.some(field => field.id === rule.referenceId && field.reference === parent.id)));
		const gates = new Set(incoming.map(rule => rule.activeFieldId));
		if (parent.activeFieldId) { gates.add(parent.activeFieldId); }
		for (const gate of gates) {
			const disable = gate === parent.activeFieldId;
			const step = parent.id + '.' + gate + ' ' + (disable ? '停用' : '关闭');
			await this.patch(parent, { [gate]: false }, step, disable);
			if (disable) { this.disabled++; }
			for (const table of tables) {
				const rules = incoming.filter(rule => rule.tableId === table.id && rule.activeFieldId === gate);
				if (!rules.length) { continue; }
				const row = this.rows.get(table.id)!;
				const path = '/api/' + table.id;
				const rejection = step + ' → ' + table.id + ' 拒绝新增';
				const result = await this.request(rejection, path, 409, 'POST', writable(table, row));
				// A uniqueness conflict also returns 409. Only the configured rule message proves this gate fired.
				expect(rules.some(rule => isDeepStrictEqual(result, { error: rule.message })), rejection);
				expect(isDeepStrictEqual(await this.request(step, path), [row]), table.id + ' 保留历史');
				this.rejected++;
			}
			await this.patch(parent, { [gate]: true }, parent.id + '.' + gate + ' 恢复');
		}
	}
}

/** Isolate verification from workspace code and live data. Only validated IDs and HTTP status reach the repair loop. */
export async function checkApplication(extension: string, node: string, projectId: string, design: Design, signal: AbortSignal): Promise<string[]> {
	let stage = '生成与构建';
	try {
		signal.throwIfAborted();
		const temp = await mkdtemp(join(tmpdir(), 'wiggly-check-'));
		const runtime = new Delivery(node, () => { });
		try {
			const source = await buildSource(extension, node, join(temp, 'app'), projectId, design);
			signal.throwIfAborted();
			// Never grant a test identity access or weaken a role policy to run anonymous CRUD probes.
			if (design.app.access || !design.app.tables.length) {
				const plan = await runtime.plan(source.directory, join(temp, 'data'));
				if (plan.blocked.length) { throw new ApplicationCheckError(plan.blocked.join('\n')); }
				return ['页面、导航与构建检查通过', design.app.access ? '已检查授权结构，成员接口需登录后验证' : '纯网站无需业务接口'];
			}
			stage = '启动隔离服务';
			const server = await runtime.run(source.directory, join(temp, 'data'));
			stage = '业务接口检查';
			return await new BusinessChecks(design.app, server.url, signal).run(source.files);
		} finally {
			try {
				await runtime.stop();
			} finally {
				await rm(temp, { recursive: true, force: true });
			}
		}
	} catch (error) {
		if (signal.aborted) { throw new DOMException('检查已取消', 'AbortError'); }
		if (error instanceof ApplicationCheckError || error instanceof ServiceError) { throw error; }
		throw new Error(stage + '未通过');
	}
}
