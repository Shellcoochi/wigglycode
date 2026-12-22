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
	const copy = { ...node, id: generateNodeId() };
	if (node.children) {
		copy.children = node.children.map(copyNode);
	}
	return copy;
}
