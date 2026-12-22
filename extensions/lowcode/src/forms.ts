/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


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
			{ id: 'input_' + f.id, componentName: 'TextInput', title: f.label, props: { 'data-field': f.id } }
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

function checkBindings(page: PageSchema, fields: string[]): void {
	const remaining = new Set(fields);
	let submits = 0;
	function inspect(node: DesignerNode): void {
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

/** Design archives carry declarative content only. Local connection details and sample records stay local. */
export function portable(design: Design): Design {
	const { app, forms } = materialize(design.app, design.forms);
	for (const page of Object.values(forms)) {
		for (const source of page.dataSources) {
			source.config = {};
		}
	}
	return { app, forms };
}

export function parseDesign(input: unknown): Design {
	if (!input || typeof input !== 'object' || !('format' in input) || input.format !== 'wiggly-design/1'
		|| !('app' in input) || !('forms' in input) || !input.forms || typeof input.forms !== 'object' || Array.isArray(input.forms)) {
		throw new Error('请选择 WigglyCode 设计包（wiggly-design/1）');
	}
	const app = validateApplication(input.app);
	for (const page of app.pages) {
		if (!Object.hasOwn(input.forms, page.tableId)) { throw new Error('设计包缺少表单 · ' + page.title); }
	}
	return portable({ app, forms: input.forms as Forms });
}
