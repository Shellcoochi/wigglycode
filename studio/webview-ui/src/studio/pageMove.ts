/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { visitPage } from '../../../src/application';
import { findNode, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { getDropResult, getPlacement } from '../components/web-designer/designer/drop';

export const pageNodeMime = 'application/x-wiggly-page-node';

/** A drop into a card container or one of its descendants targets the same record scope. */
export function findCard(page: PageSchema, id: string): DesignerNode | undefined {
	let owner: DesignerNode | undefined;
	visitPage(page.components[0], (item, card) => {
		if (item.id === id) {
			owner = item.props?.['data-view'] === 'cards' ? item : card;
		}
	});
	return owner;
}

/** Moving a whole collection preserves its scope. Moving a group can carry bound descendants out of it. */
function moveIssue(page: PageSchema, id: string, parentId: string): string | undefined {
	const item = findNode(id, page.components);
	const parent = findNode(parentId, page.components);
	if (!item || item.id === 'root' || !parent?.isContainer) {
		return '请选择可放置的容器';
	}
	if (findNode(parentId, [item])) {
		return '不能放进自身或下级容器';
	}
	if (parent.props?.['data-collection'] && parent.props['data-view'] !== 'cards') {
		return '此数据区块不支持添加内容';
	}
	const destination = findCard(page, parentId);
	const origin = findCard(page, id);
	let issue: string | undefined;
	visitPage(item, (child, card) => {
		if (destination && child.props?.['data-collection']) {
			issue = '卡片内不能嵌套数据区块';
		}
		if (!card && (child.props?.['data-field'] || child.props?.['data-detail']) && origin !== destination) {
			issue = '字段和详情按钮只能在原列表内移动';
		}
	});
	return issue;
}

/** The layer tree and the live canvas must reject the same moves before editing the document. */
export function canMoveNode(page: PageSchema, id: string, parentId: string): boolean {
	return !moveIssue(page, id, parentId);
}

/**
 * Repeated children share a design ID. Measure only the card under the pointer so the insertion
 * line and the post-removal index both refer to the occurrence the author is editing.
 */
function destination(page: PageSchema, id: string, event: DragEvent) {
	const hit = event.target as Element;
	const element = hit.closest<HTMLElement>('.site-content [data-renderer-id]');
	if (!element) { return; }
	const node = findNode(element.dataset.rendererId!, page.components)!;
	const record = hit.closest<HTMLElement>('[data-record-id]');
	const scope = node.props?.['data-view'] === 'cards' && record ? record : element;
	const point = { x: event.clientX, y: event.clientY };
	// Leave a narrow strip at each outer edge for inserting a sibling. The middle of an empty
	// group accepts children. A record's padding always targets its own repeated content.
	let edge = false;
	if (node.isContainer && node.id !== 'root' && scope === element) {
		const rect = element.getBoundingClientRect();
		const horizontal = element.ownerDocument.defaultView!.getComputedStyle(element.parentElement!).flexDirection.startsWith('row');
		const distance = horizontal ? Math.min(point.x - rect.left, rect.right - point.x) : Math.min(point.y - rect.top, rect.bottom - point.y);
		edge = distance >= 0 && distance < Math.min(12, (horizontal ? rect.width : rect.height) / 4);
	}
	const drop = getDropResult(edge ? { ...node, isContainer: false } : node, scope, point, 'data-renderer-id');
	if (drop.id === id) { return; }
	const at = getPlacement(page.components, drop, id);
	const parent = findNode(at.parentId, page.components)!;
	if (parent.children?.[at.index]?.id === id) { return; }
	const anchor = drop.id === node.id ? scope : scope.querySelector<HTMLElement>(`[data-renderer-id="${CSS.escape(drop.id)}"]`)!;
	return { ...at, anchor, position: drop.position, title: parent.title, issue: moveIssue(page, id, parent.id) };
}

/** Bind native drag events in the frame and accept only nodes from this workbench's structure tree. */
export function connectPageMoves(body: HTMLElement, page: PageSchema, move: (id: string, parentId: string, index: number, recordId?: string) => void) {
	const guide = body.ownerDocument.createElement('div');
	guide.className = 'drop-guide';
	guide.hidden = true;
	body.append(guide);
	let source: string | undefined;

	// During dragover the native data store is protected. Remember the local drag source until drop.
	function startTree(event: DragEvent) {
		source = (event.target as Element).closest<HTMLElement>('[data-page-node]')?.dataset.pageNode;
	}
	function start(event: DragEvent) {
		const element = (event.target as Element).closest<HTMLElement>('.site-content [data-renderer-id]');
		if (!element || !event.dataTransfer) { return; }
		source = element.dataset.rendererId!;
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData(pageNodeMime, source);
	}
	function end() {
		source = undefined;
		guide.hidden = true;
	}
	function leave(event: DragEvent) {
		if (!body.contains(event.relatedTarget as Node | null)) { guide.hidden = true; }
	}
	function project(event: DragEvent) {
		const transfer = event.dataTransfer;
		if (!source || !transfer?.types.includes(pageNodeMime)) { return; }
		event.preventDefault();
		const result = destination(page, source, event);
		if (event.type === 'drop') {
			const id = source;
			end();
			if (result && !result.issue && transfer.getData(pageNodeMime) === id) {
				move(id, result.parentId, result.index, result.anchor.closest<HTMLElement>('[data-record-id]')?.dataset.recordId);
			}
			return;
		}
		transfer.dropEffect = result && !result.issue ? 'move' : 'none';
		guide.hidden = !result;
		if (!result) { return; }
		const rect = result.anchor.getBoundingClientRect();
		guide.dataset.edge = result.issue ? 'blocked' : result.position;
		guide.dataset.title = result.issue ?? result.title ?? '容器';
		guide.toggleAttribute('data-below', rect.top < 28);
		Object.assign(guide.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
	}
	guide.hidden = true;
	document.addEventListener('dragstart', startTree, true);
	document.addEventListener('dragend', end, true);
	body.addEventListener('dragstart', start);
	body.addEventListener('dragover', project);
	body.addEventListener('drop', project);
	body.addEventListener('dragleave', leave);
	body.addEventListener('dragend', end);
	return () => {
		guide.remove();
		document.removeEventListener('dragstart', startTree, true);
		document.removeEventListener('dragend', end, true);
		body.removeEventListener('dragstart', start);
		body.removeEventListener('dragover', project);
		body.removeEventListener('drop', project);
		body.removeEventListener('dragleave', leave);
		body.removeEventListener('dragend', end);
	};
}
