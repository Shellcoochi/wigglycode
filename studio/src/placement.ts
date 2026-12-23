/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { includesShared, sharedScope } from './sharedComponents';
import { repeatsRecords, visitPage } from './application';
import { findNode, type DesignerNode, type PageSchema } from './pageModel';

type PlacementSource = { kind: 'insert'; cardId?: string; collection?: boolean; linked?: boolean } | { kind: 'move'; id: string };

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
export function moveIssue(page: PageSchema, source: PlacementSource, parentId: string): string | undefined {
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
		if (destination && child.props?.['data-record-part']) {
			issue = '列表组件不能移入数据卡片';
		}
		if (!card && (child.props?.['data-field'] || child.props?.['data-detail'] || child.props?.['data-edit'] || child.props?.['data-shop-action']) && origin !== destination) {
			issue = '字段和记录操作只能在原列表内移动';
		}
	});
	return issue;
}
