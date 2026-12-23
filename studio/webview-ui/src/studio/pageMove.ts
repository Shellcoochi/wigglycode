/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { includesShared, sharedScope } from '../../../src/sharedComponents';
import { repeatsRecords, visitPage } from '../../../src/application';
import { findNode, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { getDropResult, getPlacement } from '../components/web-designer/designer/drop';
import { nativeComponentDragMimeType } from '../components/web-designer/material';
import type { DropResult } from '../components/web-designer/types';

export const pageNodeMime = 'application/x-wiggly-page-node';

/** Only the initiating palette owns the insertion callback. No external drop can supply a node or a binding. */
export interface PageInsert {
	kind: 'insert';
	id: string;
	cardId?: string;
	collection?: boolean;
	linked?: boolean;
	insert: (parentId: string, index: number) => void;
}

export type PageSource = PageInsert | { kind: 'move'; id: string };

/** The iframe and the parent document share one transient source while dragover protects the native payload. */
export class PageDrag extends EventTarget {
	source?: PageSource;

	start(data: DataTransfer, source: PageSource) {
		this.source = source;
		data.effectAllowed = source.kind === 'move' ? 'move' : 'copy';
		data.setData(source.kind === 'move' ? pageNodeMime : nativeComponentDragMimeType, source.id);
	}

	end() {
		if (!this.source) { return; }
		this.source = undefined;
		this.dispatchEvent(new Event('end'));
	}

	/** Match the identifier again at drop time, when the browser makes it readable. */
	accepts(data: DataTransfer, drop: boolean) {
		if (!this.source) { return false; }
		const mime = this.source.kind === 'move' ? pageNodeMime : nativeComponentDragMimeType;
		return data.types.includes(mime) && (!drop || data.getData(mime) === this.source.id);
	}
}

/** A drop into a card container or one of its descendants targets the same record scope. */
export function findCard(page: PageSchema, id: string): DesignerNode | undefined {
	let owner: DesignerNode | undefined;
	visitPage(page.components[0], (item, card) => {
		if (item.id === id) {
			owner = repeatsRecords(item) ? item : card;
		}
	});
	return owner;
}

/** Moving a whole collection preserves its scope. Moving a group can carry bound descendants out of it. */
function moveIssue(page: PageSchema, source: PageSource, parentId: string): string | undefined {
	const parent = findNode(parentId, page.components);
	if (!parent?.isContainer) { return '请选择可放置的容器'; }
	if (parent.props?.['data-collection'] && !repeatsRecords(parent)) {
		return '此数据区块不支持添加内容';
	}
	const destination = findCard(page, parentId);
	const scope = sharedScope(page, parentId);
	if (scope.locked) { return '请在主组件中编辑结构，或先独立编辑插槽'; }
	if (source.kind === 'insert') {
		if (source.linked && (destination || scope.owner)) { return '请将实例放入普通页面容器'; }
		if (destination && source.collection) { return '卡片内不能嵌套数据区块'; }
		if (source.cardId && source.cardId !== destination?.id) { return '字段和记录操作只能放入原列表'; }
		return;
	}
	const item = findNode(source.id, page.components);
	if (!item || item.id === 'root') { return '页面根容器不能移动'; }
	if (findNode(parentId, [item])) { return '不能放进自身或下级容器'; }
	const from = sharedScope(page, item.id);
	if (from.owner?.instanceOf && from.owner !== item && (from.locked || item === from.slot)) {
		return '请在主组件中调整结构';
	}
	if ((destination || scope.owner) && includesShared(item)) { return '共享组件不能嵌套'; }
	const origin = findCard(page, source.id);
	let issue: string | undefined;
	visitPage(item, (child, card) => {
		if (child.slot && !includesShared(item) && (from.owner !== scope.owner || scope.slot)) {
			issue = '插槽不能嵌套或移出主组件';
		}
		if (destination && child.props?.['data-collection']) {
			issue = '卡片内不能嵌套数据区块';
		}
		if (!card && (child.props?.['data-field'] || child.props?.['data-detail'] || child.props?.['data-edit'] || child.props?.['data-shop-action']) && origin !== destination) {
			issue = '字段和记录操作只能在原列表内移动';
		}
	});
	return issue;
}

/** The layer tree and the live canvas must reject the same moves before editing the document. */
export function canMoveNode(page: PageSchema, id: string, parentId: string): boolean {
	return !moveIssue(page, { kind: 'move', id }, parentId);
}

/** Compute the final index once for both surfaces. A same-position drop must not create an undo step. */
export function projectDrop(page: PageSchema, source: PageSource, drop: DropResult) {
	const id = source.kind === 'move' ? source.id : undefined;
	if (drop.id === id) { return; }
	const at = getPlacement(page.components, drop, id);
	const parent = findNode(at.parentId, page.components)!;
	if (id && parent.children?.[at.index]?.id === id) { return; }
	return { ...at, title: parent.title, issue: moveIssue(page, source, parent.id) };
}

/**
 * Repeated children share a design ID. Measure only the card under the pointer so the insertion
 * line and the post-removal index both refer to the occurrence the author is editing.
 */
function destination(page: PageSchema, source: PageSource, event: DragEvent) {
	const hit = event.target as Element;
	const element = hit.closest<HTMLElement>('.site-content [data-renderer-id]');
	if (!element) { return; }
	const node = findNode(element.dataset.rendererId!, page.components)!;
	const record = hit.closest<HTMLElement>('[data-record-id]');
	// A gap between records belongs to the grid. It cannot identify a particular occurrence.
	if (!record && hit.closest('.site-cards')) { return; }
	const scope = repeatsRecords(node) && record ? record : element;
	const point = { x: event.clientX, y: event.clientY };
	// Leave a narrow strip at each outer edge for inserting a sibling. The middle of an empty
	// group accepts children. A record's padding always targets its own repeated content.
	let edge = false;
	if (node.isContainer && node.id !== 'root' && scope === element) {
		const rect = element.getBoundingClientRect();
		const parent = element.ownerDocument.defaultView!.getComputedStyle(element.parentElement!);
		const horizontal = parent.display === 'grid' || parent.flexDirection.startsWith('row');
		const distance = horizontal ? Math.min(point.x - rect.left, rect.right - point.x) : Math.min(point.y - rect.top, rect.bottom - point.y);
		edge = distance >= 0 && distance < Math.min(12, (horizontal ? rect.width : rect.height) / 4);
	}
	const drop = getDropResult(edge ? { ...node, isContainer: false } : node, scope, point, 'data-renderer-id');
	const at = projectDrop(page, source, drop);
	if (!at) { return; }
	const anchor = drop.id === node.id ? scope : scope.querySelector<HTMLElement>(`[data-renderer-id="${CSS.escape(drop.id)}"]`)!;
	return { ...at, anchor, position: drop.position };
}

/** Both documents share the drag session, so cancellation clears feedback even across the frame boundary. */
export function connectPageMoves(body: HTMLElement, page: PageSchema, drag: PageDrag,
	place: (source: PageSource, parentId: string, index: number, recordId?: string) => void) {
	const guide = body.ownerDocument.createElement('div');
	guide.className = 'drop-guide';
	guide.hidden = true;
	body.append(guide);
	function start(event: DragEvent) {
		const element = (event.target as Element).closest<HTMLElement>('.site-content [data-renderer-id]');
		if (!element || !event.dataTransfer) { return; }
		drag.start(event.dataTransfer, { kind: 'move', id: element.dataset.rendererId! });
	}
	const end = () => drag.end();
	const hide = () => { guide.hidden = true; };
	function leave(event: DragEvent) {
		if (!body.contains(event.relatedTarget as Node | null)) { guide.hidden = true; }
	}
	function project(event: DragEvent) {
		const transfer = event.dataTransfer;
		const source = drag.source;
		if (!source || !transfer || !drag.accepts(transfer, event.type === 'drop')) { return; }
		event.preventDefault();
		const result = destination(page, source, event);
		if (event.type === 'drop') {
			end();
			if (result && !result.issue) {
				place(source, result.parentId, result.index, result.anchor.closest<HTMLElement>('[data-record-id]')?.dataset.recordId);
			}
			return;
		}
		transfer.dropEffect = result && !result.issue ? (source.kind === 'move' ? 'move' : 'copy') : 'none';
		guide.hidden = !result;
		if (!result) { return; }
		const rect = result.anchor.getBoundingClientRect();
		guide.dataset.edge = result.issue ? 'blocked' : result.position;
		guide.dataset.title = result.issue ?? result.title ?? '容器';
		guide.toggleAttribute('data-below', rect.top < 28);
		Object.assign(guide.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
	}
	drag.addEventListener('end', hide);
	document.addEventListener('dragend', end, true);
	body.addEventListener('dragstart', start);
	body.addEventListener('dragover', project);
	body.addEventListener('drop', project);
	body.addEventListener('dragleave', leave);
	body.addEventListener('dragend', end);
	return () => {
		end();
		drag.removeEventListener('end', hide);
		guide.remove();
		document.removeEventListener('dragend', end, true);
		body.removeEventListener('dragstart', start);
		body.removeEventListener('dragover', project);
		body.removeEventListener('drop', project);
		body.removeEventListener('dragleave', leave);
		body.removeEventListener('dragend', end);
	};
}
