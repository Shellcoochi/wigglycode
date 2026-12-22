/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { findNode, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { getPlacement } from '../components/web-designer/designer/drop';
import type { DropResult } from '../components/web-designer/types';
import { Icon } from './controls';
import { canMoveNode, pageNodeMime } from './pageMove';

interface LayerProps {
	page: PageSchema;
	selected?: string;
	pick: (id: string | undefined) => void;
	move: (id: string, parentId: string, index: number) => void;
}

/** The middle of a container accepts children. Its two edges keep the item at the same depth. */
function targetAt(event: DragEvent<HTMLButtonElement>, node: DesignerNode): DropResult {
	const rect = event.currentTarget.getBoundingClientRect();
	const y = (event.clientY - rect.top) / rect.height;
	const container = node.isContainer && (!node.props?.['data-collection'] || node.props['data-view'] === 'cards');
	const inside = container && y > 0.25 && y < 0.75;
	return { id: node.id, position: inside ? 'inside' : y < 0.5 ? 'top' : 'bottom' };
}

/** Keep one tree of design nodes even when the canvas shows several records for each child. */
export function PageLayers({ page, selected, pick, move }: LayerProps) {
	const dragging = useRef<string | undefined>(undefined);
	const [target, mark] = useState<DropResult>();
	const [folded, fold] = useState<Set<string>>(() => new Set());
	const [issue, explain] = useState('');
	const list = useRef<HTMLDivElement>(null);
	const root = page.components[0];
	useEffect(() => { explain(''); }, [selected]);
	useEffect(() => {
		if (!selected || !folded.size) { return; }
		const next = new Set(folded);
		for (const id of folded) {
			const ancestor = findNode(id, page.components);
			if (!ancestor || findNode(selected, ancestor.children ?? [])) { next.delete(id); }
		}
		if (next.size !== folded.size) { fold(next); }
	}, [selected, page, folded]);
	useEffect(() => {
		list.current!.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
	}, [selected, folded]);

	function toggle(node: DesignerNode) {
		const next = new Set(folded);
		if (next.has(node.id)) { next.delete(node.id); }
		else {
			if (selected && findNode(selected, node.children!)) { pick(node.id); }
			next.add(node.id);
		}
		fold(next);
	}

	function reorder(event: KeyboardEvent, node: DesignerNode, parent: DesignerNode, index: number) {
		if (!event.altKey || !event.key.startsWith('Arrow')) { return; }
		event.preventDefault();
		const siblings = parent.children!;
		let destination: DropResult | undefined;
		if (event.key === 'ArrowUp' && index > 0) { destination = { id: siblings[index - 1].id, position: 'top' }; }
		if (event.key === 'ArrowDown' && index + 1 < siblings.length) { destination = { id: siblings[index + 1].id, position: 'bottom' }; }
		if (event.key === 'ArrowLeft' && parent !== root) { destination = { id: parent.id, position: 'bottom' }; }
		if (event.key === 'ArrowRight' && index > 0 && siblings[index - 1].isContainer) {
			destination = { id: siblings[index - 1].id, position: 'inside' };
		}
		if (destination) { place(node.id, destination); }
	}

	function place(id: string, destination: DropResult) {
		const { parentId, index } = getPlacement(page.components, destination, id);
		if (!canMoveNode(page, id, parentId)) {
			explain('无法移到这里。记录字段和详情按钮需要留在原列表内，容器不能放入自身。');
			return;
		}
		explain('');
		move(id, parentId, index);
		// A cross-container drop remounts the button. Return keyboard focus to the same design node.
		requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-page-node="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
	}

	function children(parent: DesignerNode) {
		return <ul className="layer-list">{parent.children?.map((node, index) => {
			const collapsed = folded.has(node.id);
			const icon = node.props?.['data-view'] === 'cards' ? 'layout' : node.props?.['data-field'] ? 'database'
				: node.isContainer ? 'layers' : 'symbol-file';
			return <li key={node.id}>
				<div className="layer-entry" data-drop={target?.id === node.id ? target.position : undefined}>
					{!!node.children?.length && <button className="layer-caret" aria-label={(collapsed ? '展开' : '收起') + node.title}
						aria-expanded={!collapsed} onClick={() => toggle(node)}><Icon name="chevron-down" /></button>}
					<button draggable data-page-node={node.id} title={node.title + ' · 拖动或按 Alt + 方向键移动'}
						aria-pressed={selected === node.id} onClick={() => pick(node.id)}
						onKeyDown={event => reorder(event, node, parent, index)}
						onDragStart={event => {
							dragging.current = node.id;
							explain('');
							event.dataTransfer.effectAllowed = 'move';
							event.dataTransfer.setData(pageNodeMime, node.id);
						}}
						onDragOver={event => {
							if (!dragging.current) { return; }
							event.preventDefault();
							const drop = targetAt(event, node);
							const { parentId } = getPlacement(page.components, drop, dragging.current);
							const valid = canMoveNode(page, dragging.current, parentId);
							event.dataTransfer.dropEffect = valid ? 'move' : 'none';
							mark(valid ? drop : undefined);
							explain(valid ? '' : '不能放入自身或移出记录范围');
						}}
						onDragLeave={() => mark(undefined)}
						onDragEnd={() => { dragging.current = undefined; mark(undefined); explain(''); }}
						onDrop={event => {
							if (!dragging.current) { return; }
							event.preventDefault();
							place(dragging.current, targetAt(event, node));
							dragging.current = undefined;
							mark(undefined);
						}}>
						<Icon name={icon} /><span>{node.title || node.componentName}</span>
					</button>
				</div>
				{!collapsed && !!node.children?.length && children(node)}
			</li>;
		})}</ul>;
	}

	return <div className="layer-tree" ref={list}>
		<h3>页面结构</h3>
		{root.children?.length ? children(root) : <small>从右侧插入第一个组件</small>}
		{issue && <small role="status">{issue}</small>}
	</div>;
}
