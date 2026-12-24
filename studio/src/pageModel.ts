/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { icons, displays, readMetrics, readDisplay, type Display } from './displayData';
import { z } from 'zod';

/** An ID is local to its document, independent of the label shown in the designer. */
export const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/, 'ID 只能包含字母、数字、下划线和连字符');
const label = z.string().min(1).refine(value => value.trim().length > 0, '名称不能为空');
const variable = z.object({
	id: identifier, name: label, type: z.enum(['string', 'number', 'boolean', 'object', 'array']),
	defaultValue: z.unknown(), description: z.string().optional()
}).strict();
const dataSource = z.object({
	id: identifier, name: label, type: z.enum(['api', 'static', 'computed']),
	config: z.object({
		url: z.string().optional(), method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).optional(),
		headers: z.record(z.string()).optional(), params: z.record(z.unknown()).optional(), data: z.unknown()
	}).strict()
}).strict();
const binding = z.object({
	type: z.enum(['static', 'variable', 'expression', 'datasource']),
	variablePath: z.string().optional(), expression: z.string().optional(),
	datasourceId: identifier.optional(), dataPath: z.string().optional(), value: z.unknown()
}).strict();

export type Variable = z.infer<typeof variable>;
export type DataSource = z.infer<typeof dataSource>;
export type Binding = z.infer<typeof binding>;
export type BindingType = Binding['type'];

/** The file validator and preview must interpret a path such as {{orders[0].name}} identically. */
function bindingPath(item: Binding): string[] | undefined {
	let path: string | undefined;
	switch (item.type) {
		case 'static':
			return [];
		case 'datasource':
			if (!item.dataPath) {
				return [];
			}
			path = item.dataPath;
			break;
		case 'variable':
			path = item.variablePath;
			break;
		case 'expression':
			path = item.expression?.trim();
			if (path?.startsWith('{{') && path.endsWith('}}')) {
				path = path.slice(2, -2).trim();
			}
			break;
	}
	if (!path) {
		return undefined;
	}
	const keys: string[] = [];
	for (const part of path.split('.')) {
		const match = /^([\p{L}_$][\p{L}\p{N}_$-]*)(?:\[(\d+)\])?$/u.exec(part);
		if (!match) {
			return undefined;
		}
		keys.push(match[1]);
		if (match[2] !== undefined) {
			keys.push(match[2]);
		}
	}
	return keys;
}

/** Read only the document's own JSON fields. A missing value leaves the static property in effect. */
export function resolveBinding(item: Binding, context: { variables: Record<string, unknown>; dataSources: Record<string, unknown> }): unknown {
	if (item.type === 'static') {
		return undefined;
	}
	let value: unknown = item.type === 'datasource' ? context.dataSources[item.datasourceId!] : context.variables;
	for (const key of bindingPath(item)!) {
		if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) {
			return undefined;
		}
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

/** Only values supported by the material renderers can be supplied via a file or a model. */
const property = z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]*$/).refine(
	name => !/^on[A-Z]|^(constructor|prototype|dangerouslySetInnerHTML|ref|key|style|srcDoc)$/i.test(name),
	'禁止传入事件处理器或保留属性'
);
const styleKey = z.string().regex(/^(?:--)?[a-zA-Z][\w-]*$/);
const styleValue = z.union([z.string(), z.number()]);
const overrides = z.record(styleKey, styleValue.nullable());

const editable = z.object({
	title: z.string().optional(),
	props: z.record(property, z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
	style: z.record(styleKey, styleValue.optional()).optional(),
	bindings: z.record(property, binding.optional()).optional()
}).strict();

/** Releases track the team's revision chain and the local result after mapping links to this project. */
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const mappedReference = z.object({
	id: identifier, property: z.enum(['data-page', 'data-collection', 'data-create']), source: label
}).strict();
const shared = z.object({
	id: identifier, name: label,
	release: z.object({
		history: z.array(digest).min(1), base: digest, mappings: z.array(mappedReference).optional()
	}).strict().optional()
}).strict();

/** Nested material instances. Only Container may own child nodes. */
export interface DesignerNode extends z.infer<typeof editable> {
	id: string;
	componentName: string;
	isContainer?: boolean;
	children?: DesignerNode[];
	shared?: z.infer<typeof shared>;
	instanceOf?: string;
	slot?: string;
	customSlot?: true;
	breakpoints?: { tablet?: z.infer<typeof overrides>; mobile?: z.infer<typeof overrides> };
}

export const nodeSchema: z.ZodType<DesignerNode> = editable.extend({
	id: identifier,
	componentName: z.enum(['Button', 'Text', 'Container', 'Image', 'TextInput', 'Switch', 'DisplayData', 'Glyph']),
	isContainer: z.boolean().optional(),
	shared: shared.optional(),
	instanceOf: identifier.optional(),
	slot: label.optional(),
	customSlot: z.literal(true).optional(),
	breakpoints: z.object({ tablet: overrides.optional(), mobile: overrides.optional() }).strict().optional(),
	children: z.lazy(() => z.array(nodeSchema)).optional()
});

/** Hash paths are public addresses. Editor links always keep the stable page ID. */
export const routePath = z.string().regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/, '路径仅支持字母、数字、下划线和短横线，分段请用 /');

export const pageSchema = z.object({
	meta: z.object({
		id: identifier, name: label, version: z.literal('1.0.0'),
		path: routePath.optional(), hideNavigation: z.boolean().optional(),
		header: z.enum(['hidden', 'shared']).optional(),
		menuIcon: z.string().refine(name => Object.hasOwn(icons, name)).optional(), menuGroup: z.string().optional(), menuLabel: z.string().optional(),
		quickNote: z.string().optional(),
		menuSlot: z.enum(['main', 'quick', 'account', 'inbox', 'alerts', 'appearance']).optional(),
		font: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
		description: z.string().optional(), createdAt: z.string().optional(), updatedAt: z.string().optional()
	}).strict(),
	variables: z.array(variable), dataSources: z.array(dataSource),
	components: z.array(nodeSchema).length(1, '页面必须有一个根容器'),
	styles: z.array(z.object({ id: identifier, name: label, css: z.string() })).optional()
}).strict();

export type PageSchema = z.infer<typeof pageSchema>;

const placement = { parentId: identifier, index: z.number().int().nonnegative().optional() };
const operation = z.discriminatedUnion('type', [
	z.object({ type: z.literal('insert'), ...placement, node: nodeSchema }).strict(),
	z.object({ type: z.literal('move'), ...placement, id: identifier }).strict(),
	z.object({ type: z.literal('remove'), id: identifier }).strict(),
	z.object({ type: z.literal('update'), id: identifier, patch: editable }).strict()
]);
export type PageOperation = z.infer<typeof operation>;

/** Decode external edits before inspecting individual operations or applying the batch. */
export function parsePageOperations(input: unknown): PageOperation[] {
	return parseValue(z.array(operation).min(1), input);
}

/** Never include the rejected document or the model's raw response in a diagnostic. */
export function parseValue<T>(schema: z.ZodType<T>, value: unknown): T {
	const result = schema.safeParse(value);
	if (!result.success) {
		const issue = result.error.issues[0];
		throw new Error(`${issue.path.join('.') || '文档'} · ${issue.message}`);
	}
	return result.data;
}

/** Check referential integrity separately from the structural schema. */
export function validatePage(input: unknown): PageSchema {
	const page = parseValue(pageSchema, input);
	if (page.components[0].id !== 'root' || page.components[0].componentName !== 'Container') {
		throw new Error('components.0 必须是 ID 为 root 的容器');
	}
	const ids = new Set<string>();
	const variables = new Set(page.variables.map(item => item.name));
	const sources = new Set(page.dataSources.map(item => item.id));
	if (variables.size !== page.variables.length || new Set(page.variables.map(item => item.id)).size !== variables.size) {
		throw new Error('variables 存在重复名称或 ID');
	}
	if (sources.size !== page.dataSources.length) {
		throw new Error('dataSources 存在重复 ID');
	}
	function visit(node: DesignerNode): void {
		if (ids.has(node.id)) {
			throw new Error(`组件 ID 重复 · ${node.id}`);
		}
		ids.add(node.id);
		if (node.componentName === 'Container' ? !node.isContainer : node.isContainer || node.children?.length) {
			throw new Error(`组件 ${node.id} 的容器标记或子节点无效`);
		}
		if (node.componentName === 'Glyph' && (typeof node.props?.name !== 'string' || !Object.hasOwn(icons, node.props.name) || node.bindings?.name)) {
			throw new Error('请选择图标库中已有的图标');
		}
		if (node.componentName === 'DisplayData') {
			const { kind, text } = node.props ?? {};
			if (typeof kind !== 'string' || !Object.hasOwn(displays, kind) || typeof text !== 'string' || node.bindings?.kind || node.bindings?.text) {
				throw new Error('展示组件需要有效的展示形式和表格文本');
			}
			readDisplay(kind as Display, text);
			if (node.props?.metrics !== undefined) {
				if (typeof node.props.metrics !== 'string' || node.bindings?.metrics) { throw new Error('指标需为静态表格文本'); }
				readMetrics(node.props.metrics);
			}
		}
		if (node.bindings?.as || node.props?.as !== undefined && !/^(p|span|div|h[1-6]|label)$/.test(String(node.props.as))) {
			throw new Error(`组件 ${node.id} 的标签无效`);
		}
		for (const [key, item] of Object.entries(node.bindings ?? {})) {
			if (!item || item.type === 'static') {
				continue;
			}
			const path = bindingPath(item);
			if (!path) {
				throw new Error(`${node.id}.${key} 的绑定路径无效`);
			}
			if (item.type === 'datasource') {
				if (!item.datasourceId || !sources.has(item.datasourceId)) {
					throw new Error(`${node.id}.${key} 引用了不存在的数据源`);
				}
			} else if (!variables.has(path[0])) {
				throw new Error(`${node.id}.${key} 引用了不存在的变量`);
			}
		}
		node.children?.forEach(visit);
	}
	visit(page.components[0]);
	return page;
}

/** Read an existing component by its stable ID. */
export function findNode(id: string, nodes: DesignerNode[]): DesignerNode | undefined {
	for (const node of nodes) {
		if (node.id === id) {
			return node;
		}
		if (node.children) {
			const match = findNode(id, node.children);
			if (match) {
				return match;
			}
		}
	}
	return undefined;
}

/** The root node has no parent. */
export function findParentNodeId(nodes: DesignerNode[], id: string, parentId: string | null = null): string | null {
	for (const node of nodes) {
		if (node.id === id) {
			return parentId;
		}
		if (node.children) {
			const match = findParentNodeId(node.children, id, node.id);
			if (match !== null) {
				return match;
			}
		}
	}
	return null;
}

/** Apply a complete gesture or AI batch to a private tree. A failed batch never mutates its input. */
export function applyPageOperations(page: PageSchema, operations: readonly PageOperation[]): PageSchema {
	const changes = parsePageOperations(operations);
	const components = structuredClone(page.components);
	// Reserve existing and newly inserted IDs for the entire batch, even after removal.
	const ids = new Set<string>();
	function reserve(node: DesignerNode): void {
		if (ids.has(node.id)) {
			throw new Error(`组件 ID 重复 · ${node.id}`);
		}
		ids.add(node.id);
		node.children?.forEach(reserve);
	}
	components.forEach(reserve);
	const requireNode = (id: string) => {
		const node = findNode(id, components);
		if (!node) {
			throw new Error(`找不到组件 · ${id}`);
		}
		return node;
	};
	for (const change of changes) {
		if (change.type === 'update') {
			const node = requireNode(change.id);
			const { title, props, style, bindings } = change.patch;
			if (title !== undefined) {
				node.title = title;
			}
			if (props) {
				node.props = { ...node.props, ...props };
			}
			if (style) {
				node.style = { ...node.style, ...style };
				for (const key of Object.keys(style)) {
					if (style[key] === undefined) { delete node.style[key]; }
				}
			}
			if (bindings) {
				node.bindings = { ...node.bindings, ...bindings };
				for (const key of Object.keys(bindings)) {
					if (bindings[key] === undefined) {
						delete node.bindings[key];
					}
				}
			}
			continue;
		}
		let node: DesignerNode;
		if (change.type === 'insert') {
			node = change.node;
			reserve(node);
		} else {
			node = requireNode(change.id);
			const parentId = findParentNodeId(components, node.id);
			if (!parentId) {
				throw new Error('不能移动或删除页面根容器');
			}
			const siblings = requireNode(parentId).children!;
			siblings.splice(siblings.indexOf(node), 1);
			if (change.type === 'remove') {
				continue;
			}
		}
		// Resolve the destination after detaching to reject cycles and preserve final-index semantics.
		const parent = requireNode(change.parentId);
		if (!parent.isContainer) {
			throw new Error(`${parent.id} 不是容器`);
		}
		const children = parent.children ??= [];
		const index = change.index ?? children.length;
		if (index > children.length) {
			throw new Error(`${parent.id} 的插入位置越界`);
		}
		children.splice(index, 0, node);
	}
	return validatePage({ ...page, components, meta: { ...page.meta, updatedAt: new Date().toISOString() } });
}
