/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import { parseValue } from './pageModel';

const identifier = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const key = z.string().regex(identifier, '标识以字母开头，仅允许字母、数字和下划线');
const label = z.string().trim().min(1, '请填写名称');
const field = z.object({
	id: key, label, type: z.enum(['text', 'number', 'boolean', 'datetime', 'reference']),
	required: z.boolean(), unique: z.boolean(), reference: key.optional()
}).strict();
const table = z.object({
	id: key, name: label, x: z.number().finite(), y: z.number().finite(),
	fields: z.array(field).min(1, '每张表至少需要一个业务字段'), activeFieldId: key.optional()
}).strict();
const rule = z.object({
	id: key, tableId: key, referenceId: key, activeFieldId: key, message: label, enabled: z.boolean()
}).strict();
const page = z.object({
	tableId: key, title: label, fields: z.array(key), columns: z.array(key).min(1, '请选择列表列'),
	filters: z.array(key), display: z.string(), refresh: z.boolean(), errorMode: z.enum(['inline', 'toast']).optional()
}).strict();
const definition = z.object({
	version: z.literal(1), name: label, tables: z.array(table), rules: z.array(rule), pages: z.array(page)
}).strict();

export type Application = z.infer<typeof definition>;
export type Table = z.infer<typeof table>;
export type Field = z.infer<typeof field>;
export type Rule = z.infer<typeof rule>;
export type AppPage = z.infer<typeof page>;

/** Offsets match textarea selection ranges (UTF-16). Displayed columns count Unicode code points. */
export class DisplayExpressionError extends Error {
	constructor(expression: string, readonly start: number, readonly end: number, reason: string) {
		const lines = expression.slice(0, start).split(/\r\n?|\n/);
		const column = Array.from(lines[lines.length - 1]).length + 1;
		super('第 ' + lines.length + ' 行，第 ' + column + ' 列 · ' + reason);
		this.name = 'DisplayExpressionError';
	}
}

/** Match entire placeholders before stray braces. Replacements are literal data, never new source. */
function interpolate(expression: string, read: (id: string, start: number, end: number) => string): string {
	return expression.replace(/\{\{([^{}]*)\}\}|\{\{?[^{}\r\n]*\}?|\}\}?/g, (token: string, body: string | undefined, start: number) => {
		const end = start + token.length;
		if (body === undefined) {
			throw new DisplayExpressionError(expression, start, end, '占位符的花括号不匹配，请使用 {{字段标识}}');
		}
		const id = body.trim();
		if (!identifier.test(id)) {
			throw new DisplayExpressionError(expression, start, end, '显示表达式只接受 {{字段标识}} 和普通文字');
		}
		return read(id, start, end);
	});
}

/** Each bound field needs one sample value, even when it occurs more than once. */
export function displayFields(expression: string): string[] {
	const fields = new Set<string>();
	interpolate(expression, id => {
		fields.add(id);
		return '';
	});
	return [...fields];
}

export function renderDisplay(expression: string, record: Record<string, unknown>): string {
	return interpolate(expression, (id, start, end) => {
		if (!Object.hasOwn(record, id)) {
			throw new DisplayExpressionError(expression, start, end, '表达式引用了不存在的字段 ' + id);
		}
		return String(record[id] ?? '');
	});
}

function distinct(ids: string[], at: string): void {
	const seen = new Set<string>();
	for (const id of ids) {
		const normalized = id.toLowerCase();
		if (seen.has(normalized)) {
			throw new Error(`${at} 的标识重复 · ${id}`);
		}
		seen.add(normalized);
	}
}

/** Validate cross-table references before the editor or generator changes any files. */
export function validateApplication(input: unknown): Application {
	const app = parseValue(definition, input);
	const byId = new Map(app.tables.map(t => [t.id, t]));
	distinct(app.tables.map(t => t.id), '数据表');
	distinct(app.pages.map(p => p.tableId), '页面');
	distinct(app.rules.map(r => r.id), '规则');
	for (const t of app.tables) {
		if (/^(?:schema$|sqlite_|constructor$|prototype$|toString$)/i.test(t.id)) {
			throw new Error('表标识为保留名称 · ' + t.id);
		}
		distinct(['id', 'createdAt', 'q', 'constructor', 'prototype', ...t.fields.map(f => f.id)], t.name);
		if (t.activeFieldId && !t.fields.some(f => f.id === t.activeFieldId && f.type === 'boolean' && !f.unique)) {
			throw new Error(`${t.name} 的启用状态应绑定非唯一布尔字段`);
		}
		for (const f of t.fields) {
			if (f.type === 'reference' ? !f.reference || !byId.has(f.reference) : f.reference !== undefined) {
				throw new Error(`${t.name}.${f.id} 的关联表无效`);
			}
		}
		if (!app.pages.some(p => p.tableId === t.id)) {
			throw new Error(t.name + ' 缺少页面');
		}
	}
	for (const r of app.rules) {
		const rel = byId.get(r.tableId)?.fields.find(f => f.id === r.referenceId);
		const parent = rel?.reference && byId.get(rel.reference);
		if (!parent || !parent.fields.some(f => f.id === r.activeFieldId && f.type === 'boolean')) {
			throw new Error(`规则 ${r.id} 的关联字段或状态字段不存在`);
		}
	}
	for (const p of app.pages) {
		const t = byId.get(p.tableId);
		if (!t) {
			throw new Error(`${p.title} 引用的表 ${p.tableId} 不存在`);
		}
		const ids = t.fields.map(f => f.id);
		const readable = [...ids, 'id', 'createdAt'];
		for (const k of ['fields', 'columns', 'filters'] as const) {
			distinct(p[k], p.title + '.' + k);
			for (const id of p[k]) {
				if (k === 'fields' ? !ids.includes(id) || id === t.activeFieldId : !readable.includes(id)) {
					throw new Error(`${p.title}.${k} 无法绑定字段 ${id}`);
				}
			}
		}
		for (const f of t.fields) {
			if (f.required && f.id !== t.activeFieldId && !p.fields.includes(f.id)) {
				throw new Error(`${p.title}.fields 缺少必填字段 ${f.id}`);
			}
		}
		try {
			renderDisplay(p.display, Object.fromEntries(readable.map(k => [k, ''])));
		} catch (error) {
			throw new Error(`${p.title}.display · ${error.message}`);
		}
	}
	return app;
}

export function defaultPage(t: Table): AppPage {
	const fields = t.fields.filter(f => f.id !== t.activeFieldId).map(f => f.id);
	return {
		tableId: t.id, title: t.name, fields, columns: t.fields.map(f => f.id),
		filters: t.fields.filter(f => f.type === 'boolean' || f.type === 'reference').map(f => f.id),
		display: '', refresh: true
	};
}

/** Report field consumers before an identifier change. Display names never alter the SQL schema. */
export function referencesFor(app: Application, tableId: string, fieldId: string): string[] {
	const result: string[] = [];
	const t = app.tables.find(t => t.id === tableId);
	if (t?.activeFieldId === fieldId) {
		result.push('启用状态');
	}
	for (const p of app.pages.filter(p => p.tableId === tableId)) {
		if (p.fields.includes(fieldId)) { result.push(p.title + ' · 表单'); }
		if (p.columns.includes(fieldId)) { result.push(p.title + ' · 列表'); }
		if (p.filters.includes(fieldId)) { result.push(p.title + ' · 筛选'); }
		if (displayFields(p.display).includes(parseValue(key, fieldId))) {
			result.push(p.title + ' · 显示表达式');
		}
	}
	for (const r of app.rules) {
		if (r.tableId === tableId && r.referenceId === fieldId || r.activeFieldId === fieldId && ruleParent(app, r) === tableId) {
			result.push('写入规则 · ' + r.id);
		}
	}
	return result;
}

function ruleParent(app: Application, r: Rule): string | undefined {
	return app.tables.find(t => t.id === r.tableId)?.fields.find(f => f.id === r.referenceId)?.reference;
}

export function renameField(app: Application, tableId: string, from: string, to: string): Application {
	const result = structuredClone(app);
	const t = result.tables.find(t => t.id === tableId);
	const selected = t?.fields.find(f => f.id === from);
	if (!t || !selected) {
		throw new Error('字段不存在 · ' + from);
	}
	const replace = (id: string) => id === from ? to : id;
	selected.id = parseValue(key, to);
	if (t.activeFieldId === from) { t.activeFieldId = to; }
	for (const p of result.pages.filter(p => p.tableId === tableId)) {
		p.fields = p.fields.map(replace);
		p.columns = p.columns.map(replace);
		p.filters = p.filters.map(replace);
		p.display = interpolate(p.display, id => '{{' + replace(id) + '}}');
	}
	for (const r of result.rules) {
		if (ruleParent(app, r) === tableId) { r.activeFieldId = replace(r.activeFieldId); }
		if (r.tableId === tableId) { r.referenceId = replace(r.referenceId); }
	}
	return result;
}

export function emptyApp(): Application {
	return { version: 1, name: '我的应用', tables: [], rules: [], pages: [] };
}

/** Editable starting point for the no-code path. Generation uses only the submitted design. */
export function customerApp(): Application {
	const customers: Table = {
		id: 'customers', name: '客户', x: 32, y: 58, activeFieldId: 'active',
		fields: [
			{ id: 'code', label: '客户编号', type: 'text', required: true, unique: true },
			{ id: 'name', label: '客户名称', type: 'text', required: true, unique: false },
			{ id: 'phone', label: '联系电话', type: 'text', required: false, unique: false },
			{ id: 'active', label: '启用', type: 'boolean', required: true, unique: false }
		]
	};
	const followups: Table = {
		id: 'followups', name: '跟进记录', x: 394, y: 114,
		fields: [
			{ id: 'customerId', label: '客户', type: 'reference', reference: 'customers', required: true, unique: false },
			{ id: 'content', label: '跟进内容', type: 'text', required: true, unique: false },
			{ id: 'owner', label: '跟进人', type: 'text', required: false, unique: false }
		]
	};
	return validateApplication({
		version: 1, name: '客户跟进系统', tables: [customers, followups],
		pages: [{ ...defaultPage(customers), display: '{{code}} · {{name}}' },
			{ ...defaultPage(followups), columns: ['customerId', 'content', 'owner', 'createdAt'] }],
		rules: [{ id: 'activeCustomer', tableId: 'followups', referenceId: 'customerId',
			activeFieldId: 'active', message: '客户已停用，不能新增跟进记录', enabled: true }]
	});
}

/** A page patch replaces only named settings. The page's table is its identity, never a setting. */
const pagePatch = page.omit({ tableId: true }).partial().strict().refine(
	patch => Object.keys(patch).length > 0 && Object.values(patch).every(value => value !== undefined),
	'请提供要修改的页面设置'
);

const changes = z.array(z.discriminatedUnion('type', [
	z.object({ type: z.literal('name'), name: label }).strict(),
	z.object({ type: z.literal('createTable'), table: table.omit({ x: true, y: true }) }).strict(),
	z.object({ type: z.literal('addField'), tableId: key, field, filter: z.boolean().optional() }).strict(),
	z.object({ type: z.literal('setFieldLabel'), tableId: key, fieldId: key, label }).strict(),
	z.object({ type: z.literal('setRule'), rule }).strict(),
	z.object({ type: z.literal('setPage'), page }).strict(),
	z.object({ type: z.literal('patchPage'), tableId: key, patch: pagePatch }).strict()
])).min(1, '请给出工程操作');

/** Show explicit clears and disabled behaviors in the approval preview as well as new values. */
function describePagePatch(patch: z.infer<typeof pagePatch>): string {
	const details: string[] = [];
	if (patch.title !== undefined) { details.push('标题改为「' + patch.title + '」'); }
	if (patch.fields) { details.push('表单字段 ' + (patch.fields.join('、') || '无')); }
	if (patch.columns) { details.push('列表字段 ' + patch.columns.join('、')); }
	if (patch.filters) { details.push(patch.filters.length ? '筛选项 ' + patch.filters.join('、') : '清空筛选项'); }
	if (patch.display !== undefined) { details.push(patch.display ? '显示表达式 ' + patch.display : '清空显示表达式'); }
	if (patch.refresh !== undefined) { details.push(patch.refresh ? '提交后刷新列表' : '提交后不刷新列表'); }
	if (patch.errorMode) { details.push(patch.errorMode === 'toast' ? '弹出错误提示' : '在页面内显示错误'); }
	return details.join('，');
}

/** Models may contribute declarative edits, never migrations, source files or deployment commands. */
export function applyApplicationOperations(base: Application, input: unknown) {
	const app = structuredClone(base);
	const summary: string[] = [];
	for (const op of parseValue(changes, input)) {
		switch (op.type) {
			case 'name':
				app.name = op.name;
				summary.push('应用名称 · ' + op.name);
				break;
			case 'createTable': {
				const n = app.tables.length;
				const t = { ...op.table, x: 32 + n % 2 * 362, y: 58 + Math.floor(n / 2) * 380 };
				app.tables.push(t);
				app.pages.push(defaultPage(t));
				summary.push(`新建 ${t.name}（${t.fields.map(f => f.label).join('、')}），生成接口和页面`);
				break;
			}
			case 'addField': {
				const t = app.tables.find(t => t.id === op.tableId);
				const p = app.pages.find(p => p.tableId === op.tableId);
				if (!t || !p) { throw new Error('找不到表 · ' + op.tableId); }
				t.fields.push(op.field);
				p.fields.push(op.field.id);
				p.columns.push(op.field.id);
				if (op.filter) { p.filters.push(op.field.id); }
				summary.push(`${t.name} · 新增${op.field.required ? '必填' : '可选'}字段 ${op.field.label}${op.filter ? ' 和筛选项' : ''}`);
				break;
			}
			case 'setFieldLabel': {
				const t = app.tables.find(t => t.id === op.tableId);
				if (!t) { throw new Error('找不到表 · ' + op.tableId); }
				const selected = t.fields.find(f => f.id === op.fieldId);
				if (!selected) { throw new Error(`找不到字段 · ${op.tableId}.${op.fieldId}`); }
				summary.push(`${t.name} · 字段 ${selected.id} 的标签从「${selected.label}」改为「${op.label}」`);
				selected.label = op.label;
				break;
			}
			case 'setRule': {
				const index = app.rules.findIndex(r => r.id === op.rule.id);
				app.rules.splice(index < 0 ? app.rules.length : index, 1, op.rule);
				summary.push(`${op.rule.enabled ? '启用' : '关闭'}规则 · ${op.rule.message}`);
				break;
			}
			case 'setPage': {
				const index = app.pages.findIndex(p => p.tableId === op.page.tableId);
				if (index < 0) { throw new Error('未建表 · ' + op.page.tableId); }
				app.pages[index] = op.page;
				summary.push(`更新页面 · ${op.page.title}（${op.page.fields.join('、')}）`);
				break;
			}
			case 'patchPage': {
				const current = app.pages.find(p => p.tableId === op.tableId);
				if (!current) { throw new Error('找不到页面 · ' + op.tableId); }
				summary.push(`更新页面「${current.title}」 · ${describePagePatch(op.patch)}`);
				Object.assign(current, op.patch);
				break;
			}
		}
	}
	if (!app.tables.length) { throw new Error('请至少创建一张表'); }
	return { app: validateApplication(app), summary };
}
