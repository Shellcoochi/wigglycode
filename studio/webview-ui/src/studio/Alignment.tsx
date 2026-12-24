/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { changeLayout, layoutStyle, type Device } from '../../../src/pageLayout';
import { sharedScope } from '../../../src/sharedComponents';
import { ActionButton } from './controls';
import type { PageEditing } from './PagePalette';

const actions = [
	['left', '左对齐'], ['center', '水平居中对齐'], ['right', '右对齐'],
	['top', '顶对齐'], ['middle', '垂直居中对齐'], ['bottom', '底对齐']
] as const;
type Edge = typeof actions[number][0];

function coordinate(box: DOMRect, edge: Edge) {
	if (edge === 'center') { return box.left + box.width / 2; }
	if (edge === 'middle') { return box.top + box.height / 2; }
	return box[edge];
}

/** Measure siblings in one rendered occurrence, before applying any change. A card's other rows
 * share the schema, so aligning the first matching element in the whole document is unsafe. */
export function Alignment({ editing, ids, active, device }: {
	editing: PageEditing; ids: string[]; active: { current: HTMLElement | null }; device: Device;
}) {
	const [message, report] = useState('');
	const { page, node, parent, commit } = editing;
	function align(edge: Edge) {
		const anchor = active.current;
		if (!anchor) { report('当前画布中没有显示基准图层'); return; }
		const origin = coordinate(anchor.getBoundingClientRect(), edge);
		const horizontal = edge === 'left' || edge === 'right' || edge === 'center';
		const siblings = [...anchor.parentElement!.children];
		let next = page;
		for (const id of ids) {
			const item = parent.children!.find(child => child.id === id);
			const element = siblings.find(child => child.getAttribute('data-renderer-id') === id);
			if (!item || !element || !element.getClientRects().length) { report('请选择同一容器内可见的图层'); return; }
			if (sharedScope(page, id).locked) { report('请先在共享组件源中调整此图层'); return; }
			const delta = Math.round(origin - coordinate(element.getBoundingClientRect(), edge));
			if (!delta) { continue; }
			const style = layoutStyle(item, device);
			const trailing = horizontal ? 'right' : 'bottom';
			const reverse = style[trailing] != null && style[trailing] !== 'auto';
			const key = reverse ? trailing : horizontal ? 'left' : 'top';
			const current = element.ownerDocument.defaultView!.getComputedStyle(element)[key];
			const offset = current === 'auto' ? 0 : parseFloat(current);
			// Relative offsets keep flow siblings in their tracks. Preserve the chosen absolute anchor.
			next = changeLayout(next, id, device, {
				position: style.position === 'absolute' ? 'absolute' : 'relative',
				[key]: Math.round(offset + (reverse ? -delta : delta))
			});
		}
		if (next !== page) { commit(next); }
		report(next === page ? '图层已对齐' : '已对齐，可一次撤销');
	}
	return <section className="alignment">
		<div className="row"><h3 className="grow">已选 {ids.length + 1} 个图层</h3>
			<ActionButton icon="close" variant="ghost" title="取消多选" onClick={() => editing.select(node!.id)} />
		</div>
		<small>基准图层 · {node!.title}</small>
		<div className="align-actions">{actions.map(([edge, label]) =>
			<ActionButton key={edge} icon={'align-' + edge} title={label} onClick={() => align(edge)} />)}</div>
		<small>按住 Shift 点选同级图层。流式图层保留原占位，对齐后可能重叠。</small>
		{message && <p role="status">{message}</p>}
	</section>;
}
