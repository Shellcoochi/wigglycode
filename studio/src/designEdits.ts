/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application, Table } from './application';
import { fileSources } from './dataSync';
import { formSchema } from './formEvents';
import { changeLayout } from './pageLayout';
import { applyPageOperations, findNode, identifier, type DesignerNode, type PageSchema } from './pageModel';
import { moveIssue } from './placement';
import { includesShared, sharedScope } from './sharedComponents';
import { buttonActions, collectionBlock, siteBlock } from './site';

const label = z.string().trim().min(1);
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const size = z.number().finite().nonnegative();
const dimension = z.union([size, z.string().regex(/^(auto|\d+(?:\.\d+)?(?:px|%|rem))$/)]);
const position = { parentId: identifier, index: z.number().int().nonnegative().optional() };
const target = { pageId: identifier, nodeId: identifier };

/** Accept presentation values, never raw CSS, resource URLs, event handlers or arbitrary props. */
const layout = z.object({
	color, backgroundColor: color, gap: size, padding: size, borderRadius: size,
	fontSize: size.positive(), fontWeight: z.number().int().min(1).max(1000),
	textAlign: z.enum(['left', 'center', 'right']), width: dimension, height: dimension, maxWidth: dimension,
	flexDirection: z.enum(['row', 'column']), flexWrap: z.enum(['nowrap', 'wrap']),
	alignItems: z.enum(['start', 'center', 'end', 'stretch']), justifyContent: z.enum(['start', 'center', 'end', 'space-between']),
	'--card-columns': z.number().int().min(1).max(4)
}).partial().strict().refine(value => Object.keys(value).length > 0, '请指定要调整的布局属性');

/** Use the operation's own property validators for the prompt. Never include resource references. */
export function layoutContext(values?: Record<string, string | number | null | undefined>) {
	if (!values) { return; }
	const fields = layout.innerType().shape;
	const result: NonNullable<DesignerNode['style']> = {};
	for (const name of Object.keys(fields) as (keyof typeof fields)[]) {
		const value = values[name];
		if (value !== undefined && value !== null && fields[name].safeParse(value).success) { result[name] = value; }
	}
	return result;
}

const action = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('page'), destination: z.string().regex(/^(?:table:)?[a-zA-Z0-9_-]+$/) }).strict(),
	z.object({ kind: z.literal('create'), tableId: identifier }).strict(),
	z.object({ kind: z.enum(['edit', 'detail', 'cart', 'favorite']) }).strict()
]);

/** Share the form and file-mapping schemas with the inspector. Workflow assignments remain manual. */
export const designEdits = [
	z.object({ type: z.literal('setLayout'), ...target, device: z.enum(['desktop', 'tablet', 'mobile']), style: layout }).strict(),
	z.object({ type: z.literal('setButton'), ...target, action, label }).strict(),
	z.object({
		type: z.literal('setChart'), ...target, chart: z.enum(['bars', 'table']), group: identifier, drill: identifier.optional(),
		operation: z.enum(['count', 'sum', 'avg', 'min', 'max']), measure: identifier.optional()
	}).strict(),
	z.object({ type: z.literal('moveBlock'), ...target, ...position }).strict(),
	z.object({ type: z.literal('removeBlock'), ...target }).strict(),
	z.object({
		type: z.literal('insertBlock'), pageId: identifier, ...position, id: identifier,
		block: z.discriminatedUnion('kind', [
			z.object({ kind: z.literal('group') }).strict(),
			z.object({ kind: z.enum(['heading', 'paragraph']), text: label }).strict(),
			z.object({ kind: z.literal('button'), label, action }).strict(),
			z.object({ kind: z.enum(['metric', 'chart', 'board']), tableId: identifier }).strict(),
			z.object({ kind: z.enum(['cards', 'shop']), tableId: identifier, fields: z.array(identifier).min(1) }).strict()
		])
	}).strict(),
	z.object({ type: z.literal('setFormSuccess'), tableId: identifier, success: formSchema.shape.success.unwrap() }).strict(),
	z.object({ type: z.literal('addLookup'), tableId: identifier, lookup: formSchema.shape.lookups.element }).strict(),
	z.object({ type: z.literal('setFileSource'), tableId: identifier, source: fileSources.element }).strict(),
	z.object({
		type: z.literal('patchTransition'), tableId: identifier, transitionId: identifier,
		patch: z.object({ name: label.optional(), required: z.array(identifier).optional() }).strict().refine(value => Object.keys(value).length > 0)
	}).strict()
] as const;

type Edit = z.infer<typeof designEdits[number]>;
type Insert = Extract<Edit, { type: 'insertBlock' }>;

/** Never infer another table from the selection when the proposed identifier is missing. */
function tableById(app: Application, id: string): Table {
	const table = app.tables.find(item => item.id === id);
	if (!table) { throw new Error('找不到表 · ' + id); }
	return table;
}

/** Switching actions replaces the entire action group, as in the manual button editor. */
function bindButton(node: DesignerNode, label: string, binding: z.infer<typeof action>) {
	if (node.componentName !== 'Button' || node.bindings?.children) { throw new Error('请选择静态文案按钮 · ' + node.id); }
	const props = node.props ??= {};
	for (const key of buttonActions) { delete props[key]; }
	props.children = label;
	switch (binding.kind) {
		case 'page': props['data-page'] = binding.destination; break;
		case 'create': props['data-create'] = binding.tableId; break;
		case 'edit': props['data-edit'] = true; break;
		case 'detail': props['data-detail'] = true; break;
		case 'cart':
		case 'favorite': props['data-shop-action'] = binding.kind; break;
	}
}

/** Use palette factories for defaults and generated children. The requested root ID is available to later edits. */
function buildBlock(app: Application, { block, id }: Insert): DesignerNode {
	if ('tableId' in block) {
		const fields = 'fields' in block ? block.fields : undefined;
		if (fields && fields.length !== new Set(fields).size) { throw new Error('区块字段不能重复'); }
		return { ...collectionBlock(block.kind, tableById(app, block.tableId), undefined, fields), id };
	}
	const node = siteBlock(block.kind, '');
	if ('text' in block) { node.props!.children = block.text; }
	if (block.kind === 'button') { bindButton(node, block.label, block.action); }
	return { ...node, id };
}

/** A structural edit can only touch independent content or a customized slot. No silent unlinking. */
function checkStructure(page: PageSchema, id: string) {
	const { owner, slot } = sharedScope(page, id);
	if (owner && !slot?.customSlot) { throw new Error('请在组件库或独立插槽内调整共享结构 · ' + id); }
}

/** Apply to an isolated application copy. Full relationship and access validation runs after the batch. */
export function editDesign(app: Application, op: Edit): string {
	if ('tableId' in op) {
		const table = tableById(app, op.tableId);
		switch (op.type) {
			case 'setFormSuccess':
				(table.form ??= { lookups: [] }).success = op.success;
				return table.name + ' · 修改保存后操作';
			case 'addLookup':
				(table.form ??= { lookups: [] }).lookups.push(op.lookup);
				return table.name + ' · 新增查询回填或校验 · ' + op.lookup.field;
			case 'setFileSource': {
				const sources = table.sources ??= [];
				const index = sources.findIndex(item => item.id === op.source.id);
				if (index < 0) { sources.push(op.source); }
				else { sources[index] = op.source; }
				return table.name + ' · ' + (index < 0 ? '新增' : '更新') + '来源映射 · ' + op.source.name;
			}
			case 'patchTransition': {
				const step = table.workflow?.transitions.find(item => item.id === op.transitionId);
				if (!step) { throw new Error('找不到流程操作 · ' + op.transitionId); }
				Object.assign(step, op.patch);
				return table.name + ' · 修改流程操作 · ' + step.name;
			}
		}
	}
	const page = app.site?.pages.find(item => item.meta.id === op.pageId);
	if (!page) { throw new Error('找不到页面 · ' + op.pageId); }
	const at = page.meta.name + ' · ';
	if ('parentId' in op) {
		checkStructure(page, op.parentId);
		const issue = moveIssue(page, op.type === 'moveBlock' ? { kind: 'move', id: op.nodeId }
			: { kind: 'insert', collection: 'tableId' in op.block }, op.parentId);
		if (issue) { throw new Error(at + issue); }
	}
	if (op.type === 'insertBlock') {
		const node = buildBlock(app, op);
		Object.assign(page, applyPageOperations(page, [{ type: 'insert', node, parentId: op.parentId, index: op.index }]));
		return at + '插入' + node.title;
	}
	const node = findNode(op.nodeId, page.components);
	if (!node) { throw new Error(at + '找不到组件 · ' + op.nodeId); }
	switch (op.type) {
		case 'moveBlock':
		case 'removeBlock':
			checkStructure(page, node.id);
			if (includesShared(node) || node.slot) { throw new Error('请手动处理共享组件或插槽 · ' + node.title); }
			Object.assign(page, applyPageOperations(page, [op.type === 'moveBlock'
				? { type: 'move', id: node.id, parentId: op.parentId, index: op.index }
				: { type: 'remove', id: node.id }]));
			return at + (op.type === 'moveBlock' ? '移动' : '移除') + node.title;
		case 'setLayout':
			if (op.style['--card-columns'] && !['cards', 'shop'].includes(String(node.props?.['data-view']))) {
				throw new Error('只有数据卡片和商品橱窗可设置每行列数');
			}
			Object.assign(page, changeLayout(page, node.id, op.device, op.style));
			return at + '调整布局 · ' + node.title;
		case 'setButton':
			bindButton(node, op.label, op.action);
			return at + '修改按钮 · ' + op.label;
		case 'setChart':
			if (node.props?.['data-view'] !== 'chart') { throw new Error('请选择聚合图表 · ' + node.id); }
			node.props['data-group'] = op.group;
			node.props['data-operation'] = op.operation;
			node.props['data-chart'] = op.chart;
			delete node.props['data-drill'];
			delete node.props['data-measure'];
			if (op.drill) { node.props['data-drill'] = op.drill; }
			if (op.measure) { node.props['data-measure'] = op.measure; }
			return at + '更新图表 · ' + node.title;
	}
}
