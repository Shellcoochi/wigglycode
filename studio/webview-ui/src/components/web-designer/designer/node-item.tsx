/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useRef } from 'react';
import { useDrag, useDrop } from 'react-dnd';
import { cn } from '@/lib/utils';
import type { DesignerNode, DropResult } from '../types';
import { findAsset } from '../utils/tools';
import { resolveNodeBindings } from '../renderer';
import { getDropResult } from './drop';

interface NodeItemProps {
	item: DesignerNode;
	onDrop: (dragId: string, position: DropResult) => void;
	onHover: (position: DropResult | null) => void;
	bindingContext: Parameters<typeof resolveNodeBindings>[1];
}

interface DragItem {
	id: string;
}

/** Render the same material as preview, adding only canvas selection and drag targets. */
export function NodeItem({ item, onDrop, onHover, bindingContext }: NodeItemProps) {
	const { id, children, isContainer, componentName, style } = item;
	const element = useRef<HTMLElement | null>(null);
	const [, drag] = useDrag<DragItem>({
		type: 'tree-item',
		canDrag: id !== 'root',
		item: { id },
	});

	// Nested targets receive one drop from leaf to root. Only the innermost
	// target may move the node, including when the target is the source itself.
	const [{ isOver }, drop] = useDrop<DragItem, DropResult, { isOver: boolean }>({
		accept: 'tree-item',
		hover: (source, monitor) => {
			if (!monitor.isOver({ shallow: true })) {
				return;
			}
			const point = monitor.getClientOffset();
			onHover(point && element.current && source.id !== id
				? getDropResult(item, element.current, point)
				: null);
		},
		drop: (source, monitor) => {
			const point = monitor.getClientOffset();
			if (monitor.didDrop() || !monitor.isOver({ shallow: true }) || source.id === id || !point || !element.current) {
				return undefined;
			}
			const result = getDropResult(item, element.current, point);
			onDrop(source.id, result);
			return result;
		},
		collect: monitor => ({ isOver: monitor.isOver({ shallow: true }) }),
	});

	const connect = useCallback((node: HTMLElement | null) => {
		element.current = node;
		drag(node);
		drop(node);
	}, [drag, drop]);

	const Component = findAsset(componentName)!.library;
	const props = resolveNodeBindings(item, bindingContext);
	if (!isContainer) {
		return <Component {...props} style={style} ref={connect} data-node-id={id} />;
	}

	return (
		<Component {...props} ref={connect} data-node-id={id} style={style}>
			{children?.length ? children.map(child => (
				<NodeItem key={child.id} item={child} onDrop={onDrop} onHover={onHover} bindingContext={bindingContext} />
			)) : (
				<div className={cn(
					'flex items-center justify-center w-full min-h-12 p-3',
					'rounded-md border border-dashed text-xs transition-colors',
					isOver ? 'bg-accent/50 border-primary text-foreground' : 'bg-muted/30 border-border text-muted-foreground'
				)}>
					{isOver ? '释放以添加到此容器' : '拖拽组件到此容器'}
				</div>
			)}
		</Component>
	);
}
