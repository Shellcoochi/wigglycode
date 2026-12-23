/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application } from './application';
import { findNode, identifier, parseValue, type DesignerNode } from './pageModel';

/** The host chooses a target before sending anything to the provider. Model operations cannot expand it. */
const scopeSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('application') }).strict(),
	z.object({ kind: z.literal('table'), tableId: identifier }).strict(),
	z.object({ kind: z.literal('page'), pageId: identifier }).strict(),
	z.object({ kind: z.literal('selection'), pageId: identifier, nodeId: identifier }).strict()
]);
export type DesignScope = z.infer<typeof scopeSchema>;

/** Resolve against the actual draft. A stale selection must never turn into an application-wide request. */
export function resolveScope(app: Application, input: DesignScope) {
	const scope = parseValue(scopeSchema, input);
	if (scope.kind === 'application') { return { scope, title: '整个应用' }; }
	if (scope.kind === 'table') {
		const table = app.tables.find(item => item.id === scope.tableId);
		if (!table) { throw new Error('所选业务表已变更，请重新选择'); }
		return { scope, title: '业务表 · ' + table.name, table };
	}
	const page = app.site?.pages.find(item => item.meta.id === scope.pageId);
	if (!page) { throw new Error('所选页面已变更，请重新选择'); }
	if (scope.kind === 'page') { return { scope, title: '当前页 · ' + page.meta.name, page }; }
	const node = findNode(scope.nodeId, page.components);
	if (!node) { throw new Error('所选组件已变更，请重新选择'); }
	return { scope, title: '当前选区 · ' + page.meta.name + ' / ' + node.title, page, node };
}

/** Check both ends of a move. A newly inserted child can be addressed later in the same proposal. */
export function checkTarget(app: Application, scope: DesignScope, op: {
	type: string; tableId?: string; pageId?: string; nodeId?: string; parentId?: string;
	rule?: { id: string; tableId: string }; page?: { tableId: string };
}) {
	if (scope.kind === 'application') { return; }
	if (scope.kind === 'table') {
		const target = op.tableId ?? op.rule?.tableId ?? op.page?.tableId;
		const ruleId = op.rule?.id;
		const prior = ruleId && app.rules.find(item => item.id === ruleId);
		if (op.pageId === undefined && target === scope.tableId && (!prior || prior.tableId === scope.tableId)) { return; }
	} else if (op.pageId === scope.pageId) {
		if (scope.kind === 'page') { return; }
		const root = resolveScope(app, scope).node!;
		const ids = [op.nodeId, op.parentId].filter(id => id !== undefined);
		if (ids.length && ids.every(id => findNode(id, [root])) &&
			!(op.nodeId === root.id && (op.type === 'moveBlock' || op.type === 'removeBlock'))) { return; }
	}
	throw new Error('操作超出本次编辑范围 · ' + op.type);
}

/** Shared masters and field labels may update other nodes indirectly. Compare after synchronization,
 * masking only the selected subtree, so a local command cannot change a sibling instance. */
export function checkPropagation(before: Application, after: Application, scope: DesignScope) {
	if (scope.kind === 'application') { return; }
	// A renamed field may label a card on a different management route.
	for (const page of before.pages) {
		if (!page.layout || scope.kind === 'table' && page.tableId === scope.tableId) { continue; }
		const next = after.pages.find(item => item.tableId === page.tableId)!;
		if (JSON.stringify(page.layout) !== JSON.stringify(next.layout)) {
			throw new Error('变更会同步到范围外的管理页面 · ' + page.title);
		}
	}
	const outside = (node: DesignerNode): DesignerNode | null => {
		if (scope.kind === 'selection' && node.id === scope.nodeId) { return null; }
		return node.children ? { ...node, children: node.children.map(outside).filter(item => item !== null) } : node;
	};
	for (const page of before.site?.pages ?? []) {
		const target = scope.kind !== 'table' && scope.pageId === page.meta.id;
		if (target && scope.kind === 'page') { continue; }
		const next = after.site!.pages.find(item => item.meta.id === page.meta.id)!;
		const tree = (root: DesignerNode) => target ? outside(root) : root;
		if (JSON.stringify(tree(page.components[0])) !== JSON.stringify(tree(next.components[0]))) {
			throw new Error('变更会同步到范围外的组件，请在原位置编辑实例，或选择整个应用');
		}
	}
}
