/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { visitPage, type Application } from '../../../src/application';
import { collectionViews } from '../../../src/site';
import { tableFor } from './RecordFields';

/** Index direct data blocks and create actions by stable identifiers. A navigation link alone never reads its target's data. */
export function pageUsage(app: Application) {
	return (app.site?.pages ?? []).map(({ meta, components }) => {
		const bindings: { nodeId: string; tableId: string; label: string }[] = [];
		visitPage(components[0], node => {
			const collection = node.props?.['data-collection'];
			const create = node.props?.['data-create'];
			if (typeof collection === 'string') {
				const view = node.props!['data-view'] as keyof typeof collectionViews;
				bindings.push({ nodeId: node.id, tableId: collection, label: collectionViews[view] });
			}
			if (typeof create === 'string') {
				bindings.push({ nodeId: node.id, tableId: create, label: '新增表单' });
			}
		});
		const tables = [...new Set(bindings.map(item => item.tableId))].map(id => tableFor(app, id));
		return { meta, bindings, tables };
	});
}
