/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DesignerNode, DropResult } from '../types';
import { findNode, findParentNodeId } from '../utils/tools';

/** Project both native palette drops and React DnD moves onto the parent flex axis. */
export function getDropResult(node: DesignerNode, element: Element, point: { x: number; y: number }, childAttribute: 'data-node-id' | 'data-renderer-id' = 'data-node-id'): DropResult {
	const container = node.isContainer ? element : element.parentElement!;
	const computed = container.ownerDocument.defaultView!.getComputedStyle(container);
	const direction = computed.display === 'grid' ? 'row' : computed.flexDirection;
	const horizontal = direction === 'row' || direction === 'row-reverse';

	const edge = (id: string, rect: DOMRectReadOnly): DropResult => ({
		id,
		position: horizontal
			? point.x < rect.left + rect.width / 2 ? 'left' : 'right'
			: point.y < rect.top + rect.height / 2 ? 'top' : 'bottom',
	});
	if (!node.isContainer) {
		return edge(node.id, element.getBoundingClientRect());
	}

	// In a gap, use the closest child's edge. Empty containers accept their first child directly.
	let nearestDistance = Infinity;
	let result: DropResult = { id: node.id, position: 'inside' };
	for (const child of node.children ?? []) {
		const childElement = element.querySelector(`[${childAttribute}="${CSS.escape(child.id)}"]`);
		if (!childElement) {
			continue;
		}
		const rect = childElement.getBoundingClientRect();
		const distance = Math.hypot(
			Math.max(rect.left - point.x, 0, point.x - rect.right),
			Math.max(rect.top - point.y, 0, point.y - rect.bottom),
		);
		if (distance < nearestDistance) {
			nearestDistance = distance;
			result = edge(child.id, rect);
		}
	}
	return result;
}

/** The model expects an index in the destination after removal of the moving node. */
export function getPlacement(items: DesignerNode[], result: DropResult, movingId?: string) {
	if (result.position === 'inside') {
		return { parentId: result.id, index: 0 };
	}
	const parentId = findParentNodeId(items, result.id);
	if (!parentId) {
		throw new Error('不能在页面根容器外插入组件');
	}
	const siblings = findNode(parentId, items)!.children!;
	const targetIndex = siblings.findIndex(node => node.id === result.id);
	const sourceIndex = siblings.findIndex(node => node.id === movingId);
	const after = result.position === 'right' || result.position === 'bottom';
	const index = targetIndex + Number(after) - Number(sourceIndex !== -1 && sourceIndex < targetIndex);
	return { parentId, index };
}
