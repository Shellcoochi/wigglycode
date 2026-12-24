/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { movePanes, panes, standard, type CanvasLayout, type Group, type Pane, type Position } from './workbenchLayout';

type Drop = { target: Group | Position; before?: Pane; box: CSSProperties; label: string };

/** Resolve a tab drop in viewport coordinates. Header hits take precedence over the outer edges. */
function destination(workspace: HTMLElement, groups: Group[], x: number, y: number, key: Pane): Drop {
	const area = workspace.getBoundingClientRect();
	const left = x - area.left;
	const top = y - area.top;
	for (const panel of workspace.querySelectorAll<HTMLElement>('[data-group-index]:not([hidden])')) {
		const rect = panel.getBoundingClientRect();
		if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) { continue; }
		const target = groups[Number(panel.dataset.groupIndex)];
		const box = { left: rect.left - area.left, top: rect.top - area.top, width: rect.width, height: rect.height };
		if (y < rect.top + 66) {
			const before = Array.from(panel.querySelectorAll<HTMLElement>('[data-pane]')).find(item => {
				const bounds = item.getBoundingClientRect();
				return x < bounds.left + bounds.width / 2;
			})?.dataset.pane as Pane | undefined;
			return { target, before, box: { ...box, height: 60 }, label: target.items.includes(key) ? '调整标签顺序' : '合并为标签组' };
		}
		if (typeof target.position === 'string' && target.position !== 'bottom' && y > rect.bottom - 76) {
			return { target: target.position, box: { ...box, top: box.top + rect.height / 2, height: rect.height / 2 }, label: '上下分栏' };
		}
		if (!target.items.includes(key)) { return { target, box, label: '合并到' + panes[target.active][0] }; }
	}
	if (top > area.height - 52) {
		return { target: 'bottom', box: { left: 0, right: 0, bottom: 0, height: 160 }, label: '停靠底部' };
	}
	if (left < 42 || left > area.width - 42) {
		const target = left < 42 ? 'left' : 'right';
		return { target, box: { [target]: 0, top: 0, bottom: 0, width: 220 }, label: target === 'left' ? '停靠左侧' : '停靠右侧' };
	}
	const target = { x: left - 70, y: top - 14 };
	return { target, box: { left: target.x, top: target.y, width: 240, height: 240 }, label: '浮动 · ' + panes[key][0] };
}

/** The global log header and the page tools use the same drop geometry. Render the indicator
 * inside the canvas workspace even when the captured pointer originates outside its bounds. */
export function usePanelDrag(layout: CanvasLayout, change: (layout: CanvasLayout) => void) {
	const groups = layout.groups ?? standard;
	const [indicator, highlight] = useState<ReactNode>();
	const start = useRef<{ x: number; y: number; workspace: HTMLElement; drop?: Drop } | undefined>(undefined);
	function update(items: Group[]) {
		const panel = layout.panel;
		const moved = panel && panel !== 'terminal' && items.some(item => item.items.includes(panel));
		change({ ...layout, groups: items, panel: moved ? undefined : panel });
	}
	function pointer(key: Pane) {
		return {
			onPointerDown(event: PointerEvent) {
				if (event.button !== 0) { return; }
				const workspace = event.currentTarget.ownerDocument.querySelector<HTMLElement>('.page-workspace');
				if (!workspace) { return; }
				event.currentTarget.setPointerCapture(event.pointerId);
				start.current = { x: event.clientX, y: event.clientY, workspace };
			},
			onPointerMove(event: PointerEvent) {
				const origin = start.current;
				if (!origin || !event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
				if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 5) { return; }
				const next = destination(origin.workspace, groups, event.clientX, event.clientY, key);
				origin.drop = next;
				highlight(createPortal(<div className="drop-region" style={next.box}>{next.label}</div>, origin.workspace));
			},
			onPointerUp() {
				const drop = start.current?.drop;
				if (drop && drop.before !== key) { update(movePanes(groups, [key], drop.target, drop.before)); }
				start.current = undefined;
				highlight(undefined);
			},
			onLostPointerCapture() { start.current = undefined; highlight(undefined); }
		};
	}
	return { pointer, indicator, update };
}
