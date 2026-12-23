/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Application } from './application';
import type { DesignerNode, PageSchema } from './pageModel';
import { buttonActions } from './site';

type Item = { page: PageSchema; node: DesignerNode };

/** The main component lives on an ordinary page. Instances carry renderable children, so
 * a member never needs access to another page to view an authorized instance. */
export function sharedComponents(pages: PageSchema[]) {
	const definitions = new Map<string, Item>();
	const instances: Item[] = [];
	function collect(page: PageSchema, node: DesignerNode, owner?: DesignerNode, slots?: Set<string>, inSlot = false) {
		if (node.shared || node.instanceOf) {
			if (owner || node.id === 'root' || node.shared && node.instanceOf) {
				throw new Error('共享组件不能嵌套或替代页面根容器');
			}
			if (node.shared) {
				if (definitions.has(node.shared.id)) { throw new Error('共享组件标识重复 · ' + node.shared.name); }
				definitions.set(node.shared.id, { page, node });
			} else { instances.push({ page, node }); }
			owner = node;
			slots = new Set();
		}
		if (node.slot) {
			if (!slots || node === owner || inSlot || !node.isContainer || node.props?.['data-collection']) {
				throw new Error('插槽必须是共享组件内独立的普通容器 · ' + node.slot);
			}
			if (slots.has(node.slot)) { throw new Error('组件插槽名称重复 · ' + node.slot); }
			slots.add(node.slot);
			inSlot = true;
		}
		if (node.customSlot && !(owner?.instanceOf && node.slot)) { throw new Error('仅实例中的插槽可以独立编辑'); }
		for (const child of node.children ?? []) { collect(page, child, owner, slots, inSlot); }
	}
	for (const page of pages) { collect(page, page.components[0]); }
	return { definitions, instances };
}

/** The inspector and both drop targets must agree on the boundaries of editable content. */
export function sharedScope(page: PageSchema, id: string) {
	let owner: DesignerNode | undefined;
	let slot: DesignerNode | undefined;
	function visit(node: DesignerNode): boolean {
		if (node.id !== id && !node.children?.some(visit)) { return false; }
		if (node.shared || node.instanceOf) { owner = node; }
		if (node.slot) { slot = node; }
		return true;
	}
	visit(page.components[0]);
	return { owner, slot, locked: !!owner?.instanceOf && !slot?.customSlot };
}

/** Components cannot be nested. Wrapping an existing instance would otherwise create a second owner. */
export function includesShared(node: DesignerNode): boolean {
	return !!(node.shared || node.instanceOf || node.children?.some(includesShared));
}

/** A detached copy keeps the visible result without retaining any authoring links. */
export function independent(node: DesignerNode): DesignerNode {
	const { shared, instanceOf, slot, customSlot, ...copy } = node;
	if (copy.children) { copy.children = copy.children.map(independent); }
	return copy;
}

/** Match descendants by stable source ID even after reordering, without using their layer titles. */
export function instanceId(root: string, source: DesignerNode, node: DesignerNode) {
	return node === source ? root : root + '--' + node.id;
}

/** A property differing from the prior master is local. Mutually exclusive actions
 * and text bindings transfer as groups so rebasing cannot activate conflicting sources. */
function overlay<T extends string | number | boolean | null | undefined>(
	before: Record<string, T> = {}, local: Record<string, T> = {}, next: Record<string, T> = {}, groups: string[][] = []
): Record<string, T> {
	const result = { ...next };
	const changed = new Set([...Object.keys(before), ...Object.keys(local)].filter(key => before[key] !== local[key]));
	for (const group of groups) {
		if (group.some(key => changed.has(key))) { for (const key of group) { changed.add(key); } }
	}
	for (const key of changed) {
		if (Object.hasOwn(local, key)) { result[key] = local[key]; }
		else { delete result[key]; }
	}
	return result;
}

/** Build a local lookup once per subtree to avoid repeated scans during a drag or text edit. */
function indexNodes(root?: DesignerNode) {
	const nodes = new Map<string, DesignerNode>();
	function add(node: DesignerNode) {
		nodes.set(node.id, node);
		node.children?.forEach(add);
	}
	if (root) { add(root); }
	return nodes;
}

/** Create an instance, or rebase its overrides when the main component changes.
 * A rebuild from the source alone is also the explicit reset operation. */
export function instantiate(source: DesignerNode, id: string, previous?: DesignerNode, instance?: DesignerNode): DesignerNode {
	if (!source.shared) { throw new Error('请先创建共享组件'); }
	const base = indexNodes(previous);
	const current = indexNodes(instance);
	const retained = new Set<string>();
	function build(master: DesignerNode): DesignerNode {
		const key = instanceId(id, source, master);
		const child = { ...master, id: key };
		delete child.shared;
		const old = base.get(master.id);
		const local = current.get(key);
		if (old && local) {
			if (local.title !== old.title) { child.title = local.title; }
			child.props = overlay(old.props, local.props, master.props, [
				['data-field', 'data-label', 'children'], [...buttonActions]
			]);
			child.style = overlay(old.style, local.style, master.style);
			delete child.breakpoints;
			for (const device of ['tablet', 'mobile'] as const) {
				const style = overlay(old.breakpoints?.[device], local.breakpoints?.[device], master.breakpoints?.[device]);
				if (Object.keys(style).length) { (child.breakpoints ??= {})[device] = style; }
			}
			if (local.customSlot && master.slot) {
				retained.add(key);
				child.customSlot = true;
				child.children = local.children;
				return child;
			}
		}
		if (master.children) { child.children = master.children.map(build); }
		return child;
	}
	const next = build(source);
	for (const node of current.values()) {
		if (node.customSlot && !retained.has(node.id)) {
			throw new Error('插槽「' + node.slot + '」已有独立内容，请先将实例转为独立副本或恢复插槽');
		}
	}
	next.instanceOf = source.shared.id;
	return structuredClone(next);
}

/** Reject dangling links, cycles and structurally divergent instances on import as well as on save. */
export function validateShared(pages: PageSchema[]) {
	const { definitions, instances } = sharedComponents(pages);
	for (const { node } of instances) {
		const source = definitions.get(node.instanceOf!)?.node;
		if (!source) { throw new Error('实例缺少主组件，请先解除关联再删除主组件或所在页面'); }
		function check(master: DesignerNode, item: DesignerNode) {
			if (item.id !== instanceId(node.id, source!, master) || master.componentName !== item.componentName ||
				item.slot !== master.slot || !item.customSlot && (item.children?.length ?? 0) !== (master.children?.length ?? 0)) {
				throw new Error('实例结构与主组件不一致，请在主组件编辑结构或先解除关联');
			}
			if (!item.customSlot) { master.children?.forEach((child, i) => check(child, item.children![i])); }
		}
		check(source, node);
	}
}

/** Reconcile a complete editor or AI command before validation. Never mutate an undo snapshot. */
export function syncShared(before: Application, next: Application): Application {
	if (!before.site || !next.site || before.site === next.site) { return next; }
	const { definitions, instances } = sharedComponents(next.site.pages);
	if (!instances.length) { return next; }
	const old = sharedComponents(before.site.pages).definitions;
	// Compare once per definition. A large embedded image may be reused on many pages.
	const revised = new Map<string, { source: DesignerNode; prior: DesignerNode }>();
	for (const [key, { node }] of definitions) {
		const prior = old.get(key)?.node;
		if (prior && node !== prior && JSON.stringify(node) !== JSON.stringify(prior)) {
			revised.set(key, { source: node, prior });
		}
	}
	const changes = new Map<DesignerNode, DesignerNode>();
	for (const { node } of instances) {
		const revision = revised.get(node.instanceOf!);
		if (revision) { changes.set(node, instantiate(revision.source, node.id, revision.prior, node)); }
	}
	if (!changes.size) { return next; }
	function replace(node: DesignerNode): DesignerNode {
		return changes.get(node) ?? (node.children ? { ...node, children: node.children.map(replace) } : node);
	}
	const pages = next.site.pages.map(page => ({ ...page, components: page.components.map(replace) }));
	return { ...next, site: { ...next.site, pages } };
}
