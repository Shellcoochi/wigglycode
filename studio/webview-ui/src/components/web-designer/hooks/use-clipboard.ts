/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import type { DesignerNode } from '../types';
import { generateNodeId } from '../utils/tools';

type ClipboardEntry = { operation: 'cut'; id: string } | { operation: 'copy'; node: DesignerNode };

/** A copy is a snapshot. A cut references the live node until the move succeeds. */
export function useClipboard() {
	const [entry, setEntry] = useState<ClipboardEntry>();
	return { entry, setEntry };
}

/** Generate distinct IDs for every descendant on each paste. */
export function copyNode(node: DesignerNode): DesignerNode {
	// Resolve links after assigning every ID, including links to later siblings.
	const ids = new Map<string, string>();
	const clone = (source: DesignerNode): DesignerNode => {
		const id = generateNodeId();
		ids.set(source.id, id);
		const copy = { ...source, id };
		if (source.children) { copy.children = source.children.map(clone); }
		return copy;
	};
	const result = clone(node);
	const remap = (item: DesignerNode) => {
		const action = item.props?.['data-section-action'];
		if (typeof action === 'string') {
			const [mode, target] = action.split(':');
			if (ids.has(target)) { item.props = { ...item.props, 'data-section-action': mode + ':' + ids.get(target) }; }
		}
		item.children?.forEach(remap);
	};
	remap(result);
	return result;
}
