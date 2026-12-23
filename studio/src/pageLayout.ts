/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { repeatsRecords } from './application';
import { applyPageOperations, findNode, validatePage, type DesignerNode, type PageSchema } from './pageModel';

export type Device = 'desktop' | 'tablet' | 'mobile';
type Style = NonNullable<DesignerNode['style']>;

/** These are the same two thresholds used by the site's navigation and default row layouts. */
export function deviceAt(width: number): Device {
	return width <= 640 ? 'mobile' : width <= 880 ? 'tablet' : 'desktop';
}

/** A null override explicitly clears an inherited value. An omitted key continues to inherit. */
export function layoutStyle(node: DesignerNode, device: Device): Style {
	const style = { ...node.style };
	for (const key of ['tablet', 'mobile'] as const) {
		if (device === 'desktop' || key === 'mobile' && device !== 'mobile') { break; }
		// Template rows stack by default on phones. An explicit phone layout takes precedence.
		const classes = node.props?.className;
		if (key === 'mobile' && typeof classes === 'string' && classes.split(/\s+/).includes('site-row')) {
			style.flexDirection = 'column';
		}
		for (const [name, value] of Object.entries(node.breakpoints?.[key] ?? {})) {
			if (value === null) { delete style[name]; }
			else { style[name] = value; }
		}
	}
	return style;
}

/** Resolve only presentation. Data sources, actions, permissions and repeated node IDs never fork. */
export function layoutTree(nodes: DesignerNode[], device: Device): DesignerNode[] {
	return nodes.map(node => {
		const item = { ...node, style: layoutStyle(node, device) };
		// Cards and shops read the same projected prop. Zero restores automatic sizing locally.
		const columns = item.style['--card-columns'];
		if (repeatsRecords(node) && typeof columns === 'number') {
			item.props = { ...node.props };
			if (columns === 0) {
				delete item.props['data-columns'];
			} else {
				item.props['data-columns'] = columns;
				item.style['--card-min-width'] = '0px';
			}
			delete item.style['--card-columns'];
		}
		if (item.children) { item.children = layoutTree(item.children, device); }
		return item;
	});
}

/** Commit one gesture as a page edit. Passing no style resets this breakpoint alone. */
export function changeLayout(page: PageSchema, id: string, device: Device, style?: Style): PageSchema {
	if (device === 'desktop') {
		if (!style) { throw new Error('基础样式无法恢复继承'); }
		return applyPageOperations(page, [{ type: 'update', id, patch: { style } }]);
	}
	const next = structuredClone(page);
	const node = findNode(id, next.components);
	if (!node) { throw new Error('找不到组件 · ' + id); }
	const points = node.breakpoints ??= {};
	if (style) {
		const values = points[device] ??= {};
		// Resolve the same viewport without its overrides, including its automatic row layout.
		const inherited = layoutStyle({ ...node, breakpoints: { ...points, [device]: undefined } }, device);
		for (const [name, value] of Object.entries(style)) {
			if (value === inherited[name]) { delete values[name]; }
			else { values[name] = value ?? null; }
		}
	}
	if (!style || !Object.keys(points[device]!).length) { delete points[device]; }
	if (!Object.keys(points).length) { delete node.breakpoints; }
	next.meta.updatedAt = new Date().toISOString();
	return validatePage(next);
}

/** Replace all width settings as one undoable edit. A source and target never share mutable style objects. */
export function copyLayout(page: PageSchema, targetId: string, sourceId: string): PageSchema {
	const next = structuredClone(page);
	const source = findNode(sourceId, next.components);
	const target = findNode(targetId, next.components);
	if (!source || !target || source.componentName !== target.componentName) {
		throw new Error('请选择同一类型的组件');
	}
	if (source.style) { target.style = structuredClone(source.style); } else { delete target.style; }
	if (source.breakpoints) { target.breakpoints = structuredClone(source.breakpoints); } else { delete target.breakpoints; }
	next.meta.updatedAt = new Date().toISOString();
	return validatePage(next);
}
