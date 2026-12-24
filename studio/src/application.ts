/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import { accessSchema, validateAccess } from './access';
import { formDependencies, formSchema, validateFormEvents } from './formEvents';
import { fileSources, validateSources } from './dataSync';
import { designEdits, editDesign } from './designEdits';
import { checkPropagation, checkTarget, resolveScope, type DesignScope } from './designScope';
import { validateWorkflow, workflowSchema } from './workflow';
import { publicationSchema, validatePublication } from './publication';
import { pastedRows, workspaces } from './displayData';
import { findNode, identifier as pageId, pageSchema, routePath, parseValue, validatePage, type DesignerNode, type PageSchema } from './pageModel';
import { validateRecordPart, type RecordPart } from './recordLayout';
import { syncShared, validateShared } from './sharedComponents';
import { fieldFor } from './recordFields';
import { aggregations } from './dashboard';
import { buttonActions, cardPage, heading as headingStyle, section, sitePage, text, siteBlock, tableColumnStyles } from './site';

const identifier = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const key = z.string().regex(identifier, '标识以字母开头，仅允许字母、数字和下划线');
const label = z.string().trim().min(1, '请填写名称');
const field = z.object({
	id: key, label, type: z.enum(['text', 'number', 'boolean', 'datetime', 'reference']),
	mobile: z.boolean().optional(), minimum: z.number().finite().optional(), maximum: z.number().finite().optional(),
	organizationUnique: z.boolean().optional(),
	required: z.boolean(), unique: z.boolean(), reference: key.optional(), multiline: z.boolean().optional()
}).strict();
const table = z.object({
	publication: publicationSchema.optional(),
	sources: fileSources.optional(),
	id: key, name: label, x: z.number().finite(), y: z.number().finite(),
	fields: z.array(field).min(1, '每张表至少需要一个业务字段'), activeFieldId: key.optional(), workflow: workflowSchema.optional(), form: formSchema.optional(),
	sampleNames: z.array(label).min(1).max(3).optional(),
	shipping: z.boolean().optional(),
	catalog: z.object({ nameField: key, priceField: key, stockField: key }).strict().optional()
}).strict();
const rule = z.object({
	id: key, tableId: key, referenceId: key, activeFieldId: key, message: label, enabled: z.boolean()
}).strict();
const binding = z.object({
	tableId: key, title: label, path: routePath.optional(), fields: z.array(key), columns: z.array(key).min(1, '请选择列表列'),
	filters: z.array(key), display: z.string(), refresh: z.boolean(), errorMode: z.enum(['inline', 'toast']).optional()
}).strict();
const page = binding.extend({ layout: pageSchema.optional(), hideNavigation: z.boolean().optional() });
/** A site owns its navigation order. Only record pages require a table. */
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const site = z.object({
	header: z.object({
		sidebar: z.boolean().optional(), userLabel: z.string().optional(), userRole: z.string().optional(),
		brand: z.string().optional(), background: color.optional(), foreground: color.optional(), sticky: z.boolean().optional()
	}).strict().optional(),
	pages: z.array(pageSchema).min(1), accent: color, footer: z.string()
}).strict();
const definition = z.object({
	version: z.literal(1), name: label, tables: z.array(table), rules: z.array(rule), pages: z.array(page),
	site: site.optional(), access: accessSchema.optional()
}).strict();

export type Application = z.infer<typeof definition>;
export type Table = z.infer<typeof table>;
export type Field = z.infer<typeof field>;
export type Rule = z.infer<typeof rule>;
export type AppPage = z.infer<typeof page>;

/** A colon is outside the page identifier alphabet, so a table and a site page may share a name. */
export function tablePageId(tableId: string): string {
	return 'table:' + tableId;
}

export function pageCount(app: Application): number {
	return app.pages.length + (app.site?.pages.length ?? 0);
}

/** A repeating list supplies one record to each rendered copy of its design subtree. */
export function repeatsRecords(node: DesignerNode) {
	const view = node.props?.['data-view'];
	return view === 'cards' || view === 'shop';
}

/** A card supplies the current record only to its descendants, including those inside layout containers. */
export function visitPage(node: DesignerNode, visit: (item: DesignerNode, card?: DesignerNode) => void, card?: DesignerNode): void {
	visit(node, card);
	const owner = repeatsRecords(node) ? node : card;
	node.children?.forEach(child => visitPage(child, visit, owner));
}

/** Field values and detail actions have a single source of truth, the enclosing card's record. */
function validateCardItem(node: DesignerNode, table?: Table) {
	const fieldId = node.props?.['data-field'];
	const label = node.props?.['data-label'];
	const detail = node.props?.['data-detail'];
	if (fieldId === undefined && label === undefined && detail === undefined) { return; }
	if (!table) {
		throw new Error('记录字段和详情入口须放在数据卡片内 · ' + node.title);
	}
	if (detail !== undefined && (node.componentName !== 'Button' && node.componentName !== 'Text'
		|| detail !== true || node.props?.['data-page'] !== undefined)) {
		throw new Error('只有文字和按钮可打开当前记录详情，不能同时跳转到其他页面 · ' + node.title);
	}
	if (fieldId !== undefined || label !== undefined) {
		if (node.componentName !== 'Text' || typeof fieldId !== 'string' || label !== undefined && typeof label !== 'boolean'
			|| node.props?.children !== undefined || node.bindings?.children) {
			throw new Error('请检查数据卡片的字段绑定 · ' + node.title);
		}
		fieldFor(table, fieldId);
	}
}

/** Only authored documents can reference fields. The default list reads the binding directly. */
export function* pageDocuments(app: Application): Generator<{ document: PageSchema; owner?: AppPage }> {
	for (const document of app.site?.pages ?? []) { yield { document }; }
	for (const owner of app.pages) {
		if (owner.layout) { yield { document: owner.layout, owner }; }
	}
}

/** An embedded table owns an explicit source. The list on a management page uses its route. */
function columnSource(node: DesignerNode, owner?: AppPage) {
	if (node.props?.['data-view'] === 'table') { return node.props['data-collection']; }
	return node.props?.['data-record-part'] === 'table' ? owner?.tableId : undefined;
}

/** Renaming a field preserves its local column design. Removing a field also removes inherited resets. */
export function changeColumnField(app: Application, tableId: string, from: string, to?: string) {
	for (const { document, owner } of pageDocuments(app)) {
		visitPage(document.components[0], node => {
			if (columnSource(node, owner) !== tableId) { return; }
			for (const { style, prefix, field, key } of tableColumnStyles(node)) {
				if (field !== from) { continue; }
				if (to) { style[prefix + to] = style[key]; }
				delete style[key];
			}
		});
	}
}

/** Layouts share the same link and collection rules. Management routes provide the list context
 * without becoming website pages or receiving a separate set of navigation permissions. */
function validateLayouts(app: Application): void {
	const ids = app.site?.pages.map(item => item.meta.id) ?? [];
	distinct(ids, '网站页面');
	const routes = new Set([...ids, ...app.pages.map(item => tablePageId(item.tableId))]);
	const localColumns = new Map<string, string>();
	const chartProps = ['data-drill', 'data-measure', 'data-operation', 'data-chart'];
	const fixedProps = [...buttonActions, ...chartProps, 'data-start-filter', 'data-open-on-entry', 'data-collection', 'data-view', 'data-group', 'data-field', 'data-label', 'data-columns', 'data-favorites', 'data-record-part'];
	function inspect(node: DesignerNode, card?: DesignerNode) {
		if (fixedProps.some(prop => node.bindings?.[prop])) {
			throw new Error('页面链接与数据区块须使用固定的目标 · ' + node.title);
		}
		// A local entry form writes positional cells. Reject mismatched columns before a save can mislabel data.
		if (node.componentName === 'DisplayData' && Object.hasOwn(workspaces, String(node.props?.kind))) {
			const { dataset, destination, kind, text } = node.props!;
			if (node.bindings?.dataset || node.bindings?.destination) { throw new Error('本地数据集和目标页必须固定'); }
			if (kind === 'entry' && destination && !ids.includes(String(destination))) {
				throw new Error('保存后的目标页面不存在');
			}
			if (typeof dataset === 'string' && dataset) {
				const columns = pastedRows(String(text))[0].join('\t');
				if (localColumns.has(dataset) && localColumns.get(dataset) !== columns) {
					throw new Error('本地数据集「' + dataset + '」列名和顺序不一致');
				}
				localColumns.set(dataset, columns);
			}
		}
		validateCardItem(node, card && app.tables.find(table => table.id === card.props!['data-collection']));
		const link = node.props?.['data-page'];
		if (link !== undefined && (node.componentName !== 'Button' || typeof link !== 'string' || !routes.has(link))) {
			throw new Error('请检查页面链接 · ' + node.title + ' 指向的页面不存在');
		}
		const collection = node.props?.['data-collection'];
		const view = node.props?.['data-view'];
		const group = node.props?.['data-group'];
		if (view !== 'chart' && chartProps.some(key => node.props?.[key] !== undefined)) {
			throw new Error('仅聚合图表可以配置统计方式和下钻 · ' + node.title);
		}
		const favorites = node.props?.['data-favorites'];
		if (favorites !== undefined && (view !== 'shop' || favorites !== true)) {
			throw new Error('仅商品橱窗可以筛选会员收藏');
		}
		const action = node.props?.['data-shop-action'];
		if (action !== undefined && (card?.props?.['data-view'] !== 'shop' || node.componentName !== 'Button'
			|| action !== 'cart' && action !== 'favorite' || link !== undefined || node.props?.['data-detail'] !== undefined)) {
			throw new Error('商品操作只能放在商品橱窗内，且不能同时绑定其他动作 · ' + node.title);
		}
		const create = node.props?.['data-create'];
		const edit = node.props?.['data-edit'];
		if (create !== undefined || edit !== undefined) {
			if (node.componentName !== 'Button' || buttonActions.filter(key => node.props?.[key] !== undefined).length !== 1) {
				throw new Error('表单操作只能绑定到按钮，且不能同时绑定其他动作 · ' + node.title);
			}
			if (create !== undefined && !app.tables.some(table => table.id === create)) {
				throw new Error('请为新增表单选择已有数据表 · ' + node.title);
			}
			if (edit !== undefined && (!card || edit !== true)) {
				throw new Error('编辑当前记录的按钮须放在数据卡片内 · ' + node.title);
			}
		}
		const columns = node.props?.['data-columns'];
		if (columns !== undefined && (!repeatsRecords(node) || typeof columns !== 'number' || !Number.isInteger(columns) || columns < 1 || columns > 4)) {
			throw new Error('仅数据卡片和商品橱窗可设置列数，范围为 1 到 4 · ' + node.title);
		}
		if (collection === undefined && view === undefined && group === undefined) { return; }
		if (card) {
			throw new Error('数据卡片内不能嵌套其他数据区块 · ' + node.title);
		}
		const table = app.tables.find(item => item.id === collection);
		if (!table || node.id === 'root' || node.componentName !== 'Container' || !repeatsRecords(node) && node.children?.length
			|| (view !== 'cards' && view !== 'table' && view !== 'metric' && view !== 'board' && view !== 'chart' && !(view === 'shop' && table.catalog))) {
			throw new Error('请检查数据区块的关联表和展示方式 · ' + node.title);
		}
		if ((view === 'board' || view === 'chart') ? !table.fields.some(field => field.id === group) : group !== undefined) {
			throw new Error('请检查分组字段 · ' + node.title);
		}
		if (view === 'chart') {
			const drill = node.props!['data-drill'];
			const measure = node.props!['data-measure'];
			const operation = node.props!['data-operation'];
			const chart = node.props!['data-chart'];
			if (drill !== undefined && (drill === group || !table.fields.some(field => field.id === drill))) {
				throw new Error('下钻字段须与分组字段不同且属于当前表 · ' + node.title);
			}
			if ((chart !== 'bars' && chart !== 'table') || typeof operation !== 'string' || !Object.hasOwn(aggregations, operation) ||
				(operation === 'count' ? measure !== undefined : !table.fields.some(field => field.id === measure && field.type === 'number'))) {
				throw new Error('请检查图表类型、统计方式和数字字段 · ' + node.title);
			}
		}
	}
	for (const { document: item, owner } of pageDocuments(app)) {
		validatePage(item);
		if (item.dataSources.some(source => Object.keys(source.config).length)) {
			throw new Error(item.meta.name + ' · 公开页面不能包含本地数据源连接或样本');
		}
		const regions = new Set<string>();
		visitPage(item.components[0], (node, card) => {
			if (node.isContainer && !card && !node.props?.['data-collection']) { regions.add(node.id); }
		});
		const parts = owner && new Set<RecordPart>();
		visitPage(item.components[0], (node, card) => {
			if (owner && (node.shared || node.instanceOf || node.slot || node.customSlot)) {
				throw new Error('管理页面不能包含共享组件或插槽 · ' + node.title);
			}
			validateRecordPart(node, card ? undefined : parts);
			const action = node.props?.['data-section-action'];
			if (action !== undefined && (node.componentName !== 'Button' || typeof action !== 'string' ||
				!/^(jump|next|previous|toggle):/.test(action) || !regions.has(action.slice(action.indexOf(':') + 1)) ||
				buttonActions.some(key => key !== 'data-section-action' && node.props?.[key] !== undefined))) {
				throw new Error('请检查页内操作和目标容器 · ' + node.title);
			}
			inspect(node, card);
			const source = columnSource(node, owner);
			if (source) {
				const table = app.tables.find(item => item.id === source);
				if (!table) { throw new Error('数据表格引用了不存在的表 · ' + source); }
				for (const { field } of tableColumnStyles(node)) { fieldFor(table, field); }
			}
		});
	}
	if (app.site) { validateShared(app.site.pages); }
}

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

/** Prices and remaining units are independent values. Fulfilment cannot update a locked form. */
function validateCatalog(app: Application, table: Table) {
	if (!table.catalog) { return; }
	if (!app.access) { throw new Error('请先在「权限」中启用成员访问，再指定商品表'); }
	if (table.workflow) { throw new Error('商品库存需独立更新，请将审批流程绑定到单独的业务表'); }
	const { nameField, priceField, stockField } = table.catalog;
	const product = table.fields.find(field => field.id === nameField);
	if (!product?.required || product.type !== 'text' || product.multiline) {
		throw new Error(table.name + ' · 商品名称需要必填的单行文本字段');
	}
	if (priceField === stockField || ![priceField, stockField].every(id =>
		table.fields.some(field => field.id === id && field.type === 'number' && field.required && !field.unique))) {
		throw new Error(table.name + ' · 单价和库存需要两个不同的必填、非唯一数字字段');
	}
}

/** Validate cross-table references before the editor or generator changes any files. */
export function validateApplication(input: unknown): Application {
	const app = parseValue(definition, input);
	validateLayouts(app);
	const byId = new Map(app.tables.map(t => [t.id, t]));
	distinct(app.tables.map(t => t.id), '数据表');
	distinct(app.pages.map(p => p.tableId), '页面');
	distinct([
		...(app.site?.pages ?? []).map(page => page.meta.path ?? page.meta.id),
		...app.pages.map(page => page.path ?? tablePageId(page.tableId))
	], '页面路径');
	distinct(app.rules.map(r => r.id), '规则');
	for (const t of app.tables) {
		if (/^(?:schema$|sqlite_|constructor$|prototype$|toString$)/i.test(t.id)) {
			throw new Error('表标识为保留名称 · ' + t.id);
		}
		distinct(['id', 'createdAt', 'q', 'constructor', 'prototype', ...t.fields.map(f => f.id)], t.name);
		validateWorkflow(app, t, tablePageId(t.id));
		if ((t.shipping || t.sampleNames) && !t.catalog) { throw new Error(t.name + ' · 商品样例和收货信息仅适用于商品表'); }
		validateCatalog(app, t);
		validateSources(app, t, tablePageId(t.id));
		if (t.activeFieldId && !t.fields.some(f => f.id === t.activeFieldId && f.type === 'boolean' && !f.unique)) {
			throw new Error(`${t.name} 的启用状态应绑定非唯一布尔字段`);
		}
		for (const f of t.fields) {
			if (f.mobile && f.type !== 'text') { throw new Error(f.label + ' · 手机号校验需要文本字段'); }
			if ((f.minimum !== undefined || f.maximum !== undefined) && f.type !== 'number') { throw new Error(f.label + ' · 范围需要数字字段'); }
			if (f.minimum !== undefined && f.maximum !== undefined && f.minimum > f.maximum) { throw new Error(f.label + ' · 最小值超过最大值'); }
			if (f.organizationUnique && (!app.access || !f.unique || !['text', 'number'].includes(f.type))) {
				throw new Error(f.label + ' · 组织内唯一需要启用权限并设置唯一文本或数字字段');
			}
			if (f.multiline !== undefined && f.type !== 'text') {
				throw new Error(t.name + ' · 只有文本字段可以设置多行输入');
			}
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
				if (k === 'fields' ? !ids.includes(id) || !editableField(t, id) || t.workflow?.nodeOnly?.includes(id) : !readable.includes(id)) {
					throw new Error(`${p.title}.${k} 无法绑定字段 ${id}`);
				}
			}
		}
		for (const f of t.fields) {
			if (f.required && f.id !== t.activeFieldId && !p.fields.includes(f.id)) {
				throw new Error(`${p.title}.fields 缺少必填字段 ${f.id}`);
			}
		}
		validateFormEvents(app, t, p.fields, tablePageId);
		try {
			renderDisplay(p.display, Object.fromEntries(readable.map(k => [k, ''])));
		} catch (error) {
			throw new Error(`${p.title}.display · ${error.message}`);
		}
	}
	validateAccess(app, tablePageId, distinct, editableField);
	for (const table of app.tables) {
		if (table.publication) { validatePublication(app, table, tablePageId(table.id)); }
	}
	return app;
}

/** Lifecycle fields are written by dedicated, authorized operations, never by form submission. */
export function editableField(table: Table, id: string) {
	return id !== table.activeFieldId && id !== table.workflow?.fieldId;
}

/** Schema edits affect every role that reads the table, including those without a list route. */
export function tableGrants(app: Application, tableId: string) {
	const pageId = tablePageId(tableId);
	return (app.access?.roles ?? []).flatMap(role => {
		const grant = role.grants.find(item => item.pageId === pageId);
		return grant ? [{ role, grant }] : [];
	});
}

/** Freeze the existing read set before a manual or AI edit extends the schema.
 * A grant that read all previous fields must not silently acquire access to a new one. */
export function appendField(app: Application, table: Table, field: Field) {
	for (const { grant } of tableGrants(app, table.id)) {
		grant.readFields ??= table.fields.map(item => item.id);
	}
	table.fields.push(field);
}

export function defaultPage(t: Table): AppPage {
	const fields = t.fields.filter(f => editableField(t, f.id) && !t.workflow?.nodeOnly?.includes(f.id)).map(f => f.id);
	return {
		tableId: t.id, title: t.name, fields, columns: t.fields.map(f => f.id),
		filters: t.fields.filter(f => f.type === 'boolean' || f.type === 'reference').map(f => f.id),
		display: '', refresh: true
	};
}

/** Report field consumers before an identifier change. Display names never alter the SQL schema. */
export function referencesFor(app: Application, tableId: string, fieldId: string): string[] {
	const result: string[] = [];
	for (const { document: item } of pageDocuments(app)) {
		visitPage(item.components[0], (node, card) => {
			if (node.props?.['data-collection'] === tableId && node.props['data-group'] === fieldId) {
				result.push(item.meta.name + ' · 看板分组');
			}
			if (node.props?.['data-collection'] === tableId && node.props['data-drill'] === fieldId) {
				result.push(item.meta.name + ' · 看板下钻');
			}
			if (node.props?.['data-collection'] === tableId && node.props['data-measure'] === fieldId) {
				result.push(item.meta.name + ' · 看板统计');
			}
			if (card?.props?.['data-collection'] === tableId && node.props?.['data-field'] === fieldId) {
				result.push(item.meta.name + ' · 数据卡片 · ' + node.title);
			}
		});
	}
	const t = app.tables.find(t => t.id === tableId);
	if (t && formDependencies(t).has(fieldId)) { result.push('表单事件 · 输入或回填'); }
	for (const source of t?.sources ?? []) {
		if (source.mappings.some(item => item.field === fieldId)) { result.push('数据同步 · ' + source.name); }
	}
	for (const owner of app.tables) {
		if (owner.form?.lookups.some(rule => rule.tableId === tableId && (rule.match === fieldId ||
			[...rule.assign, ...rule.checks].some(item => item.source === fieldId)))) {
			result.push(owner.name + ' · 表单事件来源');
		}
	}
	if (t?.workflow?.reservation && [t.workflow.reservation.resource, t.workflow.reservation.start, t.workflow.reservation.end].includes(fieldId)) {
		result.push('预约防冲突');
	}
	if (t?.workflow?.nodeOnly?.includes(fieldId)) { result.push('流程节点专属字段'); }
	for (const step of t?.workflow?.transitions ?? []) {
		if (step.fields?.includes(fieldId)) { result.push('流程操作 · ' + step.name); }
	}
	if (t?.workflow?.fieldId === fieldId) { result.push('流程状态'); }
	if (t?.catalog && Object.values(t.catalog).includes(fieldId)) { result.push('商品信息'); }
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
	for (const { role, grant } of tableGrants(app, tableId)) {
		if (grant.readFields?.includes(fieldId)) { result.push(role.name + ' · 字段读取权限'); }
		if (grant.writeFields?.includes(fieldId)) { result.push(role.name + ' · 字段写入权限'); }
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

/** Refresh generated layer names in the working copy without overwriting a custom layer title. */
export function setFieldLabel(app: Application, table: Table, field: Field, label: string) {
	for (const { document: page } of pageDocuments(app)) {
		visitPage(page.components[0], (node, card) => {
			if (card?.props?.['data-collection'] === table.id && node.props?.['data-field'] === field.id && node.title === field.label) {
				node.title = label;
			}
		});
	}
	field.label = label;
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
	for (const { document: item } of pageDocuments(result)) {
		visitPage(item.components[0], (node, card) => {
			if (node.props?.['data-collection'] === tableId) {
				for (const key of ['data-group', 'data-drill', 'data-measure']) {
					if (node.props[key] === from) { node.props[key] = to; }
				}
			}
			if (card?.props?.['data-collection'] === tableId && node.props?.['data-field'] === from) {
				node.props['data-field'] = to;
			}
		});
	}
	if (t.activeFieldId === from) { t.activeFieldId = to; }
	for (const source of t.sources ?? []) {
		source.key = replace(source.key);
		for (const pair of source.mappings) { pair.field = replace(pair.field); }
	}
	const reservation = t.workflow?.reservation;
	if (reservation) {
		reservation.resource = replace(reservation.resource);
		reservation.start = replace(reservation.start);
		if (reservation.end) { reservation.end = replace(reservation.end); }
	}
	if (t.workflow?.fieldId === from) { t.workflow.fieldId = to; }
	if (t.workflow?.nodeOnly) { t.workflow.nodeOnly = t.workflow.nodeOnly.map(replace); }
	for (const step of t.workflow?.transitions ?? []) {
		if (step.fields) { step.fields = step.fields.map(replace); }
		if (step.required) { step.required = step.required.map(replace); }
	}
	for (const owner of result.tables) {
		for (const rule of owner.form?.lookups ?? []) {
			if (owner === t) {
				rule.field = replace(rule.field);
				for (const pair of rule.assign) { pair.target = replace(pair.target); }
				for (const check of rule.checks) { check.field = replace(check.field); }
			}
			if (rule.tableId === tableId) {
				rule.match = replace(rule.match);
				for (const item of [...rule.assign, ...rule.checks]) { item.source = replace(item.source); }
			}
		}
	}
	if (t.catalog) {
		for (const prop of ['nameField', 'priceField', 'stockField'] as const) {
			t.catalog[prop] = replace(t.catalog[prop]);
		}
	}
	changeColumnField(result, tableId, from, to);
	for (const p of result.pages.filter(p => p.tableId === tableId)) {
		p.fields = p.fields.map(replace);
		p.columns = p.columns.map(replace);
		p.filters = p.filters.map(replace);
		p.display = interpolate(p.display, id => '{{' + replace(id) + '}}');
	}
	for (const { grant } of tableGrants(result, tableId)) {
		if (grant.readFields) { grant.readFields = grant.readFields.map(replace); }
		if (grant.writeFields) { grant.writeFields = grant.writeFields.map(replace); }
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
const pagePatch = binding.omit({ tableId: true }).partial().strict().refine(
	patch => Object.keys(patch).length > 0 && Object.values(patch).every(value => value !== undefined),
	'请提供要修改的页面设置'
);

const changes = z.array(z.discriminatedUnion('type', [
	...designEdits,
	z.object({ type: z.literal('name'), name: label }).strict(),
	z.object({
		type: z.literal('createPage'), id: pageId, name: label,
		sections: z.array(z.object({
			heading: label, body: label, link: z.object({ label, pageId }).strict().optional()
		}).strict()).min(1)
	}).strict(),
	z.object({
		type: z.literal('createCardPage'), id: pageId, name: label, tableId: key, fields: z.array(key).min(1)
	}).strict(),
	z.object({ type: z.literal('setPageText'), pageId, nodeId: pageId, text: label }).strict(),
	z.object({ type: z.literal('createTable'), table: table.omit({ x: true, y: true, workflow: true, catalog: true, form: true, publication: true, sources: true }) }).strict(),
	z.object({ type: z.literal('addField'), tableId: key, field, filter: z.boolean().optional() }).strict(),
	z.object({ type: z.literal('setFieldLabel'), tableId: key, fieldId: key, label }).strict(),
	z.object({ type: z.literal('setRule'), rule }).strict(),
	z.object({ type: z.literal('setPage'), page: binding }).strict(),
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
export function applyApplicationOperations(base: Application, input: unknown, scope: DesignScope = { kind: 'application' }) {
	resolveScope(base, scope);
	const app = structuredClone(base);
	const summary: string[] = [];
	for (const op of parseValue(changes, input)) {
		checkTarget(app, scope, op);
		switch (op.type) {
			case 'createPage': {
				const blocks = op.sections.map(({ heading, body, link }, index) => {
					const id = 'section_' + index;
					const nodes = [
						text(id + '_title', '标题', heading, headingStyle, index ? 'h2' : 'h1'),
						text(id + '_body', '正文', body, { fontSize: 16, maxWidth: 720 })
					];
					if (link) {
						const button = siteBlock('button', link.pageId);
						button.id = id + '_link';
						button.props!.children = link.label;
						nodes.push(button);
					}
					return section(id, heading, nodes);
				});
				app.site ??= { pages: [], accent: '#136e65', footer: '' };
				app.site.pages.push(sitePage(op.id, op.name, blocks));
				summary.push('新建页面 · ' + op.name);
				break;
			}
			case 'createCardPage': {
				const table = app.tables.find(item => item.id === op.tableId);
				if (!table) { throw new Error('找不到表 · ' + op.tableId); }
				distinct(op.fields, '卡片字段');
				const fields = op.fields.map(id => fieldFor(table, id).label);
				app.site ??= { pages: [], accent: '#136e65', footer: '' };
				app.site.pages.push(cardPage(op.name, table, op.fields, op.id));
				summary.push(`新建卡片页「${op.name}」 · ${table.name}（${fields.join('、')}），可按角色权限查看记录详情`);
				break;
			}
			case 'setPageText': {
				const page = app.site?.pages.find(item => item.meta.id === op.pageId);
				const node = page && findNode(op.nodeId, page.components);
				if (!page || !node || !['Text', 'Button'].includes(node.componentName)
					|| typeof node.props?.children !== 'string' || node.bindings?.children) {
					throw new Error('未找到可修改的静态文本 · ' + op.pageId + '.' + op.nodeId);
				}
				node.props.children = op.text;
				summary.push(page.meta.name + ' · 修改' + node.title);
				break;
			}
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
				appendField(app, t, op.field);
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
				setFieldLabel(app, t, selected, op.label);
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
				// A binding replacement cannot replace the authored canvas or the page shell.
				const { layout, hideNavigation } = app.pages[index];
				app.pages[index] = { ...op.page, ...(layout && { layout }), ...(hideNavigation !== undefined && { hideNavigation }) };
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
			default: summary.push(editDesign(app, op));
		}
	}
	if (!pageCount(app)) { throw new Error('请至少创建一个页面或数据表'); }
	const result = validateApplication(syncShared(base, app));
	checkPropagation(base, result, scope);
	return { app: result, summary };
}
