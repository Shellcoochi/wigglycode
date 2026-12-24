/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Input } from '../components/ui/input';
import { Button } from '../components/ui/button';
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { repeatsRecords } from '../../../src/application';
import { findNode, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import type { DropResult } from '../components/web-designer/types';
import { ActionButton, Icon } from './controls';
import { projectDrop, type PageDrag, type PageSource } from './pageMove';

interface LayerProps {
	page: PageSchema;
	drag: PageDrag;
	selected?: string;
	locked: Map<string, string>;
	toggleLock: (id: string) => void;
	additional?: string[];
	pick: (id: string | undefined, column?: string, extend?: boolean) => void;
	move: (id: string, parentId: string, index: number) => void;
}

/** The middle of a container accepts children. Its two edges keep the item at the same depth. */
function targetAt(event: DragEvent<HTMLButtonElement>, node: DesignerNode): DropResult {
	const rect = event.currentTarget.getBoundingClientRect();
	const y = (event.clientY - rect.top) / rect.height;
	const container = node.isContainer && (!node.props?.['data-collection'] || repeatsRecords(node));
	const inside = container && y > 0.25 && y < 0.75;
	return { id: node.id, position: inside ? 'inside' : y < 0.5 ? 'top' : 'bottom' };
}

function layerTitle(node: DesignerNode) {
	// Multiple data blocks share a component title. Show the authored caption to disambiguate them.
	const caption = node.componentName === 'DisplayData' && node.props?.caption;
	return node.slot ?? node.shared?.name ?? (typeof caption === 'string' && caption || node.title || node.componentName);
}

/** Search in document order, including folded children. Keep the original sibling indexes for reordering. */
function matchingLayers(root: DesignerNode, query: string) {
	const ids: string[] = [];
	const term = query.trim().toLowerCase();
	function visit(node: DesignerNode) {
		const text = node.props?.children;
		if (layerTitle(node).toLowerCase().includes(term) || (typeof text === 'string' && text.toLowerCase().includes(term))) {
			ids.push(node.id);
		}
		node.children?.forEach(visit);
	}
	if (term) { root.children?.forEach(visit); }
	return { ids, hits: new Set(ids) };
}

/** Keep one tree of design nodes even when the canvas shows several records for each child. */
export function PageLayers({ page, drag, selected, locked, toggleLock, additional, pick, move }: LayerProps) {
	const [target, mark] = useState<DropResult>();
	const [folded, fold] = useState<Set<string>>(() => new Set());
	const [issue, explain] = useState('');
	const list = useRef<HTMLDivElement>(null);
	const root = page.components[0];
	const [query, search] = useState('');
	const { ids: matches, hits } = useMemo(() => matchingLayers(root, query), [root, query]);
	const position = selected ? matches.indexOf(selected) : -1;
	function jump(direction: 1 | -1) {
		if (!matches.length) { return; }
		const start = position < 0 && direction < 0 ? 0 : position;
		pick(matches[(start + direction + matches.length) % matches.length]);
	}
	useEffect(() => { explain(''); }, [selected]);
	useEffect(() => {
		const clear = () => { mark(undefined); explain(''); };
		drag.addEventListener('end', clear);
		return () => drag.removeEventListener('end', clear);
	}, [drag]);
	useEffect(() => {
		if (!selected || !folded.size) { return; }
		const next = new Set(folded);
		for (const id of folded) {
			const ancestor = findNode(id, page.components);
			if (!ancestor || findNode(selected, ancestor.children ?? [])) { next.delete(id); }
		}
		if (next.size !== folded.size) { fold(next); }
	}, [selected, page, folded]);
	useEffect(() => {
		list.current!.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
	}, [selected, folded]);

	function toggle(node: DesignerNode) {
		const next = new Set(folded);
		if (next.has(node.id)) { next.delete(node.id); }
		else {
			if (selected && findNode(selected, node.children!)) { pick(node.id); }
			next.add(node.id);
		}
		fold(next);
	}

	function reorder(event: KeyboardEvent, node: DesignerNode, parent: DesignerNode, index: number) {
		if (locked.has(node.id) || !event.altKey || !event.key.startsWith('Arrow')) { return; }
		event.preventDefault();
		const siblings = parent.children!;
		let destination: DropResult | undefined;
		if (event.key === 'ArrowUp' && index > 0) { destination = { id: siblings[index - 1].id, position: 'top' }; }
		if (event.key === 'ArrowDown' && index + 1 < siblings.length) { destination = { id: siblings[index + 1].id, position: 'bottom' }; }
		if (event.key === 'ArrowLeft' && parent !== root) { destination = { id: parent.id, position: 'bottom' }; }
		if (event.key === 'ArrowRight' && index > 0 && siblings[index - 1].isContainer) {
			destination = { id: siblings[index - 1].id, position: 'inside' };
		}
		if (destination) { place({ kind: 'move', id: node.id }, destination); }
	}

	function place(source: PageSource, destination: DropResult) {
		const result = projectDrop(page, source, destination);
		explain(result?.issue ?? '');
		if (!result || result.issue) { return; }
		const { parentId, index } = result;
		if (source.kind === 'insert') { source.insert(parentId, index); return; }
		const id = source.id;
		move(id, parentId, index);
		// A cross-container drop remounts the button. Return keyboard focus to the same design node.
		requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>(`[data-page-node="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
	}

	function children(parent: DesignerNode) {
		return <ul className="layer-list">{parent.children?.map((node, index) => {
			const collapsed = folded.has(node.id);
			const title = layerTitle(node);
			const owner = locked.get(node.id);
			const icon = node.shared || node.instanceOf ? 'symbol-class' : repeatsRecords(node) ? 'layout' : node.props?.['data-field'] ? 'database'
				: node.props?.['data-record-part'] === 'table' || node.props?.['data-view'] === 'table' ? 'table'
					: node.props?.['data-record-part'] === 'filters' ? 'search'
						: node.isContainer ? 'layers' : node.componentName === 'Button' ? 'link' : 'symbol-file';
			return <li key={node.id}>
				<div className="layer-entry" data-match={hits.has(node.id)} data-drop={target?.id === node.id ? target.position : undefined}>
					{!!node.children?.length && <Button variant="tool" size="tool" type="button" className="layer-caret" aria-label={(collapsed ? '展开' : '收起') + node.title}
						aria-expanded={!collapsed} onClick={() => toggle(node)}><Icon name="chevron-down" /></Button>}
					<Button variant="tool" size="tool" type="button" draggable={!owner} data-page-node={node.id} title={title + (owner ? ' · 已锁定' : ' · Shift 多选 · Alt + 方向键移动')}
						aria-pressed={selected === node.id || !!additional?.includes(node.id)} onClick={event => pick(node.id, undefined, event.shiftKey)}
						onKeyDown={event => reorder(event, node, parent, index)}
						onDragStart={event => {
							explain('');
							drag.start(event.dataTransfer, { kind: 'move', id: node.id });
						}}
						onDragOver={event => {
							if (!drag.source || !drag.accepts(event.dataTransfer, false)) { return; }
							event.preventDefault();
							const drop = targetAt(event, node);
							const result = projectDrop(page, drag.source, drop);
							const valid = result && !result.issue;
							event.dataTransfer.dropEffect = valid ? (drag.source.kind === 'move' ? 'move' : 'copy') : 'none';
							mark(valid ? drop : undefined);
							explain(result?.issue ?? '');
						}}
						onDragLeave={() => { mark(undefined); explain(''); }}
						onDragEnd={() => drag.end()}
						onDrop={event => {
							if (!drag.source || !drag.accepts(event.dataTransfer, true)) { return; }
							event.preventDefault();
							place(drag.source, targetAt(event, node));
							drag.end();
						}}>
						<Icon name={icon} /><span>{title}</span>
					</Button>
					<ActionButton className="layer-lock" variant="ghost" icon={owner ? 'layer-locked' : 'layer-unlocked'}
						disabled={!!owner && owner !== node.id} title={(owner ? owner === node.id ? '解锁' : '上层已锁定' : '锁定') + ' · ' + title}
						onClick={() => toggleLock(node.id)} />
				</div>
				{!collapsed && !!node.children?.length && children(node)}
			</li>;
		})}</ul>;
	}

	return <div className="layer-tree" ref={list}>
		<div className="layer-find">
			<div className="palette-search"><Icon name="search" />
				<Input type="search" aria-label="查找图层" placeholder="查找图层或文字" value={query} onChange={event => search(event.target.value)}
					onKeyDown={event => {
						if (event.nativeEvent.isComposing) { return; }
						if (event.key === 'Escape') { event.preventDefault(); search(''); }
						if (event.key === 'Enter') { event.preventDefault(); jump(event.shiftKey ? -1 : 1); }
					}} />
			</div>
			<div className="row">
				<h3 aria-live="polite">{!query.trim() ? '页面结构' : !matches.length ? '未找到图层'
					: position < 0 ? matches.length + ' 个匹配' : (position + 1) + ' / ' + matches.length}</h3>
				{query.trim() && <>
					<ActionButton variant="ghost" icon="chevron-up" title="上一处 · Shift + Enter" disabled={!matches.length} onClick={() => jump(-1)} />
					<ActionButton variant="ghost" icon="chevron-down" title="下一处 · Enter" disabled={!matches.length} onClick={() => jump(1)} />
				</>}
			</div>
		</div>
		{root.children?.length ? children(root) : <small>从组件栏选择组件，或拖入画布</small>}
		{issue && <small role="status">{issue}</small>}
	</div>;
}
