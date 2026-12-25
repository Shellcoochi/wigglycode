/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';

export const panes = {
	pages: ['页面', 'browser'], layers: ['图层', 'layers'], components: ['组件', 'package'],
	inspector: ['属性', 'layout-sidebar-right'], issues: ['问题', 'issue-mark'], output: ['输出', 'list-ordered']
} as const;
const pane = z.enum(['pages', 'layers', 'components', 'inspector', 'issues', 'output']);
export type Pane = z.infer<typeof pane>;
const position = z.union([z.enum(['left', 'right', 'bottom']), z.object({ x: z.number().finite(), y: z.number().finite() })]);
const group = z.object({
	items: z.array(pane).min(1), active: pane, position, hidden: z.boolean().optional(),
	inner: z.boolean().optional(), weight: z.number().positive().optional(), folded: z.boolean().optional(),
	floatSize: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
	column: z.number().int().nonnegative().optional(), rowWeight: z.number().positive().optional()
}).refine(value => value.items.includes(value.active));
export type Group = z.infer<typeof group>;
export type Position = Group['position'];
const groups = z.array(group).refine(value => {
	const items = value.flatMap(item => item.items);
	return new Set(items).size === items.length && pane.options.slice(0, 4).every(key => items.includes(key));
});
export const standard: Group[] = [
	{ items: ['pages', 'layers', 'components'], active: 'pages', position: 'left' },
	{ items: ['inspector'], active: 'inspector', position: 'right' }
];

/** Layouts describe the tools. Document annotations are deliberately not part of a named layout. */
const preset = z.object({
	leftInner: z.number().positive().optional(), rightInner: z.number().positive().optional(),
	groups: groups.optional(), rail: z.number().positive().optional(), propsWidth: z.number().positive().optional(),
	zoom: z.number().min(.25).max(2).optional(), rulers: z.boolean().optional(),
	panel: z.enum(['issues', 'output', 'terminal']).optional(), stackHeight: z.number().positive().optional(), dockHeight: z.number().positive().optional(),
	maximized: z.boolean().optional(), graphite: z.boolean().optional()
});
const settings = preset.extend({
	viewports: z.record(z.number().min(320).max(1920)),
	guides: z.record(z.array(z.object({ axis: z.enum(['x', 'y']), value: z.number().int().nonnegative() }))).optional(),
	locks: z.array(z.tuple([z.string(), z.array(z.string())])).optional(),
	presets: z.array(z.object({ name: z.string(), data: preset })).optional()
});
export type CanvasLayout = Omit<z.infer<typeof settings>, 'locks'> & { locks?: Map<string, string[]>; focused?: boolean };
export type Preset = z.infer<typeof preset>;

/** Resolve page tools independently of the side, tab order and visibility of their containing group. */
export function groupFor(groups: Group[], key: Pane) {
	return groups.find(group => group.items.includes(key));
}

export function reveal(layout: CanvasLayout, key: Pane): CanvasLayout {
	return { ...layout, focused: false, groups: (layout.groups ?? standard).map(group =>
		group.items.includes(key) ? { ...group, active: key, hidden: false, folded: false } : group) };
}

/** A pane belongs to exactly one group. An empty group disappears, and moving the active tab
 * selects its nearest neighbour. Console panes without a group live in the global bottom dock. */
export function movePanes(groups: Group[], moving: Pane[], target: Group | Position | 'console', before?: Pane): Group[] {
	const next: Group[] = [];
	for (const group of groups) {
		const items = group.items.filter(key => !moving.includes(key));
		if (group === target) {
			items.splice(before && items.includes(before) ? items.indexOf(before) : items.length, 0, ...moving);
			next.push({ ...group, items, active: moving[0], hidden: false, folded: false });
		} else if (items.length) {
			const active = items.includes(group.active) ? group.active : items[Math.min(group.items.indexOf(group.active), items.length - 1)];
			next.push({ ...group, items, active });
		}
	}
	if (target !== 'console' && (typeof target === 'string' || !('items' in target))) {
		next.push({ items: moving, active: moving[0], position: target });
	}
	return next;
}

/** The inner track always faces the canvas. Each track retains its own vertical weights. */
export function moveAcross(groups: Group[], target: Group, key: Pane) {
	const next = movePanes(groups, [key], 'console');
	return [...next, { items: [key], active: key, position: target.position, inner: !target.inner }];
}

/** Split just the hit panel. Bottom columns have their own vertical stacks. Keeping the
 * column weight on each row allows any row to survive its neighbours being moved away. */
export function splitBelow(groups: Group[], target: Group, key: Pane) {
	if (target.items.length === 1 && target.items[0] === key) { return groups; }
	const anchor = target.items.find(item => item !== key)!;
	const next = movePanes(groups, [key], 'console');
	const index = next.findIndex(item => item.items.includes(anchor));
	const upper = next[index];
	if (upper.position === 'bottom') {
		upper.column ??= Math.max(-1, ...groups.map(item => item.column ?? -1)) + 1;
		upper.rowWeight = (upper.rowWeight ?? 1) / 2;
	} else {
		upper.weight = (upper.weight ?? 1) / 2;
	}
	next.splice(index + 1, 0, { items: [key], active: key, position: upper.position,
		inner: upper.inner, weight: upper.weight, column: upper.column, rowWeight: upper.rowWeight });
	return next;
}

/** Restoring a preset must not revert later guides, layer locks or per-page device widths. */
export function restore(layout: CanvasLayout, data: Preset): CanvasLayout {
	const { locks, guides, viewports, presets } = layout;
	return { ...data, locks, guides, viewports, presets };
}

export function snapshot(layout: CanvasLayout) {
	return preset.parse(layout);
}

export function loadLayout(key: string): CanvasLayout {
	const raw = localStorage.getItem(key);
	if (!raw) { return { viewports: {} }; }
	const { locks, ...layout } = settings.parse(JSON.parse(raw));
	return { ...layout, locks: locks && new Map(locks) };
}

export function storeLayout(key: string, layout: CanvasLayout) {
	const { locks, focused, ...saved } = layout;
	localStorage.setItem(key, JSON.stringify({ ...saved, locks: locks && Array.from(locks) }));
}
