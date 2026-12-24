/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { tablePageId, type Application } from '../../../src/application';
import { findNode, findParentNodeId, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { recordLayout } from '../../../src/recordLayout';

/** Locks are editor state, indexed by route because management layouts reuse node IDs. */
export type LayerLocks = Map<string, string[]>;

/** Resolve inherited locks to the outermost owner, keeping any inner lock after its parent is unlocked. */
export function lockOwners(page: PageSchema, ids: string[]) {
	const owners = new Map<string, string>();
	function visit(node: DesignerNode, owner?: string) {
		const locked = owner ?? (ids.includes(node.id) ? node.id : undefined);
		if (locked) { owners.set(node.id, locked); }
		node.children?.forEach(child => visit(child, locked));
	}
	if (ids.length) { visit(page.components[0]); }
	return owners;
}

function documentFor(app: Application, route: string) {
	const table = app.tables.find(item => tablePageId(item.id) === route);
	if (!table) { return app.site?.pages.find(item => item.meta.id === route); }
	const page = app.pages.find(item => item.tableId === table.id);
	return page && recordLayout(page, table);
}

/** Check the synchronized document too: a bulk edit or a shared component can change a locked
 * descendant without selecting it. Sibling insertions remain valid when the parent is unchanged. */
export function checkLayerLocks(before: Application, after: Application, locks?: LayerLocks) {
	if (!locks) { return; }
	for (const [route, ids] of locks) {
		const page = documentFor(before, route);
		if (!page) { continue; }
		const next = documentFor(after, route);
		for (const id of ids) {
			const node = findNode(id, page.components);
			if (!node) { continue; }
			if (!next || JSON.stringify(node) !== JSON.stringify(findNode(id, next.components)) ||
				findParentNodeId(page.components, id) !== findParentNodeId(next.components, id)) {
				throw new Error('请先在「' + page.meta.name + '」解锁图层「' + (node.title ?? node.componentName) + '」');
			}
		}
	}
}
