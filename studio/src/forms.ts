/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { z } from 'zod';
import { validateApplication, type Application, type Field } from './application';
import { findNode, validatePage, type DesignerNode, type PageSchema } from './pageModel';

export type Forms = Record<string, PageSchema>;
export interface Design {
	app: Application;
	forms: Forms;
}

export function formId(tableId: string): string {
	return 'form_' + tableId;
}

/** A generated field is a normal, movable material group. Only its binding is reserved. */
function fieldGroup(f: Field): DesignerNode {
	return {
		id: 'field_' + f.id, title: f.label, componentName: 'Container', isContainer: true,
		props: { direction: 'col', gap: 'xs' },
		children: [
			{ id: 'label_' + f.id, componentName: 'Text', title: '标签', props: { children: f.label, as: 'label' } },
			{ id: 'input_' + f.id, componentName: 'TextInput', title: f.label, props: { 'data-field': f.id, ...(f.multiline ? { multiline: true } : {}) } }
		]
	};
}

/** Keep user positions and decorations. Only remove bindings that were deselected in the page editor. */
function synchronize(nodes: DesignerNode[], fields: Field[], previous: Field[]): DesignerNode[] {
	const result: DesignerNode[] = [];
	for (const node of nodes) {
		const old = previous.find(f => node.id === 'field_' + f.id || node.id === 'input_' + f.id || node.id === 'label_' + f.id);
		if (old) {
			const current = fields.find(f => f.id === old.id);
			if (!current) {
				// An unbound group can still contain manually added components.
				if (node.children) {
					result.push(...synchronize(node.children, fields, previous));
				}
				continue;
			}
			if (node.title === old.label) { node.title = current.label; }
			if (node.id === 'input_' + old.id && node.props && old.multiline !== current.multiline) {
				if (current.multiline) { node.props.multiline = true; }
				else { delete node.props.multiline; }
			}
			if (node.id === 'label_' + old.id && node.props?.children === old.label) {
				node.props.children = current.label;
			}
		}
		if (node.children) { node.children = synchronize(node.children, fields, previous); }
		result.push(node);
	}
	return result;
}

/**
 * Only an explicit change to the binding order overrides the page designer's layout.
 * Refill the existing root slots so nested groups, headings and custom controls stay put.
 */
function reorderFields(nodes: DesignerNode[], current: string[], previous: string[]): void {
	const groups = new Map(nodes.map(node => [node.id, node]));
	const ordered = current.map(id => 'field_' + id).filter(id => groups.has(id));
	const slots = new Set(ordered);
	const retained = previous.map(id => 'field_' + id).filter(id => slots.has(id));
	if (retained.every((id, index) => ordered[index] === id)) {
		return;
	}
	let next = 0;
	for (let index = 0; index < nodes.length; index++) {
		if (slots.has(nodes[index].id)) {
			nodes[index] = groups.get(ordered[next++])!;
		}
	}
}

/** The form editor and exported design require one input per bound field and exactly one submit action. */
export function checkBindings(page: PageSchema, fields: string[]): void {
	const remaining = new Set(fields);
	let submits = 0;
	/** Projection uses the saved properties. Rendering may resolve presentation bindings only. */
	function inspect(node: DesignerNode): void {
		for (const property of ['data-field', 'data-action']) {
			const binding = node.bindings?.[property];
			if (binding && binding.type !== 'static') {
				throw new Error(page.meta.name + ' · 表单字段和提交动作必须使用固定绑定 · ' + node.id);
			}
		}
		const key = node.props?.['data-field'];
		if (key !== undefined && (node.componentName !== 'TextInput' || typeof key !== 'string' || !remaining.delete(key))) {
			throw new Error(page.meta.name + ' · 输入绑定无效或重复 ' + node.id);
		}
		if (node.componentName === 'Button' && node.props?.['data-action'] === 'submit') { submits++; }
		node.children?.forEach(inspect);
	}
	inspect(page.components[0]);
	if (remaining.size || submits !== 1) {
		throw new Error(page.meta.name + ' · 请在布局中检查提交按钮和输入绑定 ' + [...remaining].join(', '));
	}
}

/** Materialize one independent M1 page per table. No timestamps are injected on repeated builds. */
export function materialize(input: unknown, layouts: Forms = {}, before?: Application): Design {
	const app = validateApplication(input);
	const forms: Forms = {};
	for (const p of app.pages) {
		const table = app.tables.find(t => t.id === p.tableId)!;
		const fields = p.fields.map(id => table.fields.find(f => f.id === id)!);
		const id = formId(table.id);
		const existing = layouts[table.id];
		const page: PageSchema = existing ? validatePage(existing) : {
			meta: { id, name: p.title + '表单', version: '1.0.0' },
			variables: [], dataSources: [],
			components: [{
				id: 'root', title: '表单', componentName: 'Container', isContainer: true, props: { direction: 'col', gap: 'md' },
				children: [{ id: 'submit', componentName: 'Button', title: '提交', props: { children: '保存', 'data-action': 'submit' } }]
			}]
		};
		if (page.meta.id !== id) { throw new Error('表单文件标识不匹配 · ' + id); }
		const root = page.components[0];
		const previous = before?.tables.find(t => t.id === table.id);
		const nodes = root.children = synchronize(root.children ?? [], fields, previous?.fields ?? []);
		for (const field of fields) {
			if (!findNode('field_' + field.id, page.components) && !findNode('input_' + field.id, page.components)) {
				const index = nodes.findIndex(n => n.props?.['data-action'] === 'submit');
				nodes.splice(index < 0 ? nodes.length : index, 0, fieldGroup(field));
			}
		}
		const previousPage = before?.pages.find(page => page.tableId === table.id);
		if (existing && previousPage) {
			reorderFields(nodes, p.fields, previousPage.fields);
		}
		checkBindings(page, p.fields);
		forms[table.id] = validatePage(page);
	}
	return { app, forms };
}

const archive = z.object({
	format: z.literal('wiggly-design/2'), app: z.unknown(), pages: z.array(z.unknown())
}).strict();

/** Keep source identifiers and bindings. Connection settings and sample records belong to the local workspace. */
export function portablePage(input: unknown): PageSchema {
	const page = validatePage(input);
	for (const source of page.dataSources) {
		source.config = {};
	}
	return page;
}

/**
 * The manifest owns page order. Replacing an existing Map entry preserves its position while
 * newly generated forms follow the application order. Only exact active form IDs are bindings.
 * Unlike materialize(), archive validation must never synthesize a missing form or input.
 */
function collectPages(app: Application, ordered: unknown[], replacements?: Record<string, unknown>) {
	const pages = new Map<string, PageSchema>();
	const names = new Set<string>();
	function append(page: PageSchema) {
		const id = page.meta.id;
		if (names.has(id.toLowerCase())) { throw new Error('设计包页面 ID 重复 · ' + id); }
		names.add(id.toLowerCase());
		pages.set(id, page);
	}
	for (const input of ordered) {
		append(portablePage(input));
	}

	const forms: Forms = {};
	for (const binding of app.pages) {
		const { tableId } = binding;
		const id = formId(tableId);
		if (replacements) {
			if (!Object.hasOwn(replacements, tableId)) { throw new Error('设计包缺少表单 · ' + binding.title); }
			const next = portablePage(replacements[tableId]);
			if (next.meta.id !== id) { throw new Error('表单文件标识不匹配 · ' + id); }
			if (pages.has(id)) { pages.set(id, next); }
			else { append(next); }
		}
		const page = pages.get(id);
		if (!page) { throw new Error('设计包缺少表单 · ' + binding.title); }
		checkBindings(page, binding.fields);
		forms[tableId] = page;
	}
	if (replacements && Object.keys(replacements).length !== app.pages.length) {
		throw new Error('设计包表单与应用页面不匹配');
	}
	return { design: { app, forms }, pages: [...pages.values()] };
}

/** Runtime generation includes only the active table forms. */
export function portable(design: Design): Design {
	return collectPages(validateApplication(design.app), [], design.forms).design;
}

/** The full design archive also preserves independent pages and layouts of removed tables. */
export function exportDesign(design: Design, pages: PageSchema[]) {
	const app = validateApplication(design.app);
	const ordered = collectPages(app, pages, design.forms);
	return { format: 'wiggly-design/2' as const, app, pages: ordered.pages };
}

export function parseDesignArchive(input: unknown) {
	const result = archive.safeParse(input);
	if (!result.success) { throw new Error('请选择有效的 WigglyCode 设计包（wiggly-design/2）'); }
	const data = result.data;
	const app = validateApplication(data.app);
	return collectPages(app, data.pages);
}

export function parseDesign(input: unknown): Design {
	return parseDesignArchive(input).design;
}
