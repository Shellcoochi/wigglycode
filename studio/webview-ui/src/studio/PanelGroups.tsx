/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import { NativeSelect } from '../components/ui/native-select';
import { Dialog, Icon } from './controls';
import { usePanelDrag } from './panelDrag';
import { Divider, DockBar } from './Dock';
import { movePanes, moveAcross, panes, standard, type CanvasLayout, type Group, type Pane, type Position } from './workbenchLayout';

interface Props {
	layout: CanvasLayout;
	change: (layout: CanvasLayout) => void;
	content: Record<Pane, ReactNode>;
}

/** The vertical stack reserves title bars first, then divides the remaining height by weight. */
function stackStyle(rows: Group[], group: Group, field: 'weight' | 'rowWeight') {
	const open = rows.filter(row => !row.folded);
	const fixed = (rows.length - open.length) * 28;
	const total = open.reduce((sum, row) => sum + (row[field] ?? 1), 0);
	const before = rows.slice(0, rows.indexOf(group));
	const portion = (row: Group) => row.folded ? 0 : (row[field] ?? 1) / total;
	const offset = before.reduce((sum, row) => sum + portion(row), 0);
	return {
		'--group-size': group.folded ? '28px' : `calc((100% - ${fixed}px) * ${portion(group)})`,
		'--group-offset': `calc((100% - ${fixed}px) * ${offset} + ${before.filter(row => row.folded).length * 28}px)`
	};
}

/** Pin the visible top-left corner before resizing a window clamped by the workspace edge. */
function FloatCorner({ resize, reset }: { resize: (position: Position, size: Group['floatSize']) => void; reset: () => void }) {
	const origin = useRef<{ x: number; y: number; dx: number; dy: number; width: number; height: number } | undefined>(undefined);
	return <div className="float-corner" title="拖动调整浮窗大小 · 双击复位" onDoubleClick={reset}
		onPointerDown={event => {
			const panel = event.currentTarget.closest<HTMLElement>('.panel-group')!;
			const area = panel.parentElement!.getBoundingClientRect();
			const rect = panel.getBoundingClientRect();
			origin.current = { x: rect.left - area.left, y: rect.top - area.top, dx: event.clientX, dy: event.clientY,
				width: rect.width, height: rect.height };
			event.currentTarget.setPointerCapture(event.pointerId);
		}}
		onPointerMove={event => {
			if (!event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
			const { x, y, dx, dy, width, height } = origin.current!;
			const area = event.currentTarget.closest<HTMLElement>('.page-workspace')!;
			resize({ x, y }, { width: Math.min(area.clientWidth - x, Math.max(184, width + event.clientX - dx)),
				height: Math.min(area.clientHeight - y, Math.max(140, height + event.clientY - dy)) });
		}} />;
}

/** Each panel has one owner. Split groups share a side's column, keeping the canvas in the centre. */
export function PanelGroups({ layout, change, content }: Props) {
	const groups = layout.groups ?? standard;
	const [editing, configure] = useState<Group>();
	const { pointer, indicator, update } = usePanelDrag(layout, change);
	function place(group: Group, position: Position) {
		// A whole-group edge exchange preserves the established two-panel gesture.
		const other = groups.find(item => item !== group && item.position === position);
		const swap = other && position !== group.position && position !== 'bottom' &&
			!groups.some(item => item !== group && item.position === (position === 'left' ? 'right' : 'left'));
		update(groups.map(item => item === group ? { ...item, position, inner: undefined, column: undefined, rowWeight: undefined } :
			swap && item === other ? { ...item, position: position === 'left' ? 'right' : 'left' } : item));
	}
	return <>
		{groups.map((group, index) => {
			const { items, position } = group;
			const side = typeof position === 'string' ? position : 'float';
			const patch = (value: Partial<Group>) => update(groups.map(item => item === group ? { ...item, ...value } : item));
			const siblings = groups.filter(item => !item.hidden && item.position === position && !!item.inner === !!group.inner && item.items.some(key => content[key]));
			const bottom = side === 'bottom';
			const sameColumn = (a: Group, b: Group) => a === b || (a.column !== undefined && a.column === b.column);
			const columns = siblings.filter((item, i) => siblings.findIndex(other => sameColumn(item, other)) === i);
			const column = columns.find(item => sameColumn(item, group));
			const rows = bottom ? siblings.filter(item => sameColumn(item, group)) : siblings;
			const wide = siblings.some(item => item.items.includes('inspector'));
			const total = columns.reduce((sum, item) => sum + (item.weight ?? 1), 0);
			const share = (item: Group) => 100 * (item.weight ?? 1) / total;
			// A column divider transfers width between entire stacks, a row divider only affects its own stack.
			function divider(horizontal: boolean, title: string) {
				const list = horizontal ? columns : rows.filter(item => !item.folded);
				const current = horizontal ? column : group;
				if (!current) { return null; }
				const previous = list[list.indexOf(current) - 1];
				if (!previous) { return null; }
				const field = bottom && !horizontal ? 'rowWeight' : 'weight';
				const weight = current[field] ?? 1;
				const pair = (previous[field] ?? 1) + weight;
				function resize(delta?: number) {
					let next = pair / 2;
					if (delta !== undefined) {
						const element = document.querySelector<HTMLElement>('[data-group-index="' + index + '"]')!;
						const bounds = element.getBoundingClientRect();
						const pixels = (horizontal ? bounds.width : bounds.height) / weight;
						const min = Math.min(pair / 2, (horizontal ? 184 : 112) / pixels);
						next = Math.max(min, Math.min(pair - min, weight + delta / pixels));
					}
					const matches = (item: Group, ref: Group) => horizontal ? sameColumn(item, ref) : item === ref;
					update(groups.map(item => matches(item, group) ? { ...item, [field]: next } :
						matches(item, previous) ? { ...item, [field]: pair - next } : item));
				}
				return <Divider name={'调整' + title + (horizontal ? '列宽' : '分栏比例')} side={horizontal ? 'right' : 'bottom'}
					change={resize} reset={() => resize()} />;
			}
			const inspector = items.includes('inspector');
			const rail = items.includes('pages');
			const title = rail ? '资源栏' : inspector ? '属性栏' : panes[group.active][0] + '面板';
			const showTabs = items.length > 1;
			const mini = !bottom && side !== 'float' && siblings.every(item => item.folded);
			const widthKey = group.inner ? (side === 'right' ? 'rightInner' : 'leftInner') : wide ? 'propsWidth' : 'rail';
			const active = content[group.active] ? group.active : items.find(key => content[key]);
			const style = typeof position !== 'string' ? {
				'--dock-x': position.x + 'px', '--dock-y': position.y + 'px',
				'--custom-width': group.floatSize && group.floatSize.width + 'px',
				'--custom-height': group.floatSize && group.floatSize.height + 'px'
			} : {
				...stackStyle(rows, group, bottom ? 'rowWeight' : 'weight'),
				'--column-size': column && share(column) + '%',
				'--column-offset': column && columns.slice(0, columns.indexOf(column)).reduce((sum, item) => sum + share(item), 0) + '%'
			};
			const select = (key: string) => update(groups.map(item => item === group ? { ...item, active: key as Pane } : item));
			return <Tabs key={items.join(':')} hidden={!!layout.focused || !!group.hidden || !active}
				data-inner={!!group.inner} data-mini={mini} data-folded={!!group.folded} data-group-index={index} data-dock={side} style={style as CSSProperties}
				className={'panel-group' + (rail ? ' page-sidebar' : '') + (inspector ? ' page-inspector' : '')}
				value={active} onValueChange={select}>
				<DockBar miniIcon={mini ? panes[group.active][1] : undefined} folded={!!group.folded} fold={() => patch({ folded: !group.folded })} title={title} position={position} place={next => place(group, next)} configure={() => configure(group)} />
				{bottom && divider(true, title)}
				{divider(false, title)}
				{side === 'float' && !group.folded && <FloatCorner resize={(position, floatSize) => patch({ position, floatSize })}
					reset={() => patch({ floatSize: undefined })} />}
				{side !== 'bottom' && side !== 'float' && !group.folded && <Divider name={'调整' + title + '宽度'} side={side === 'right' ? 'right' : 'left'}
					reset={() => change({ ...layout, [widthKey]: undefined })}
					change={delta => {
						const element = document.querySelector<HTMLElement>('[data-group-index="' + index + '"]')!;
						// Retain subpixel motion across successive pointer events. offsetWidth rounds each step.
						const width = Math.max(wide ? 240 : 184, Math.min(window.innerWidth * (wide ? .38 : .32), element.getBoundingClientRect().width + delta));
						change({ ...layout, [widthKey]: width });
					}} />}
				{showTabs && <TabsList aria-label={rail ? '设计工具' : title}>
					{items.filter(key => content[key]).map(key => <TabsTrigger key={key} value={key} data-pane={key} {...pointer(key)}
						title={panes[key][0] + ' · 拖动拆分或合并'}><Icon name={panes[key][1]} />{panes[key][0]}</TabsTrigger>)}
				</TabsList>}
				{!showTabs && <div className="single-panel-handle" data-pane={group.active} {...pointer(group.active)} title={panes[group.active][0] + ' · 拖动拆分或合并'}><Icon name="grip" /></div>}
				{items.map(key => content[key])}
			</Tabs>;
		})}
		{!layout.focused && groups.some(item => item.position === 'bottom' && !item.hidden && !item.folded && item.items.some(key => content[key])) &&
			<div className="stack-boundary">
				<Divider side="bottom" name="调整画布下方高度" reset={() => change({ ...layout, stackHeight: undefined })}
					change={delta => {
						const area = document.querySelector<HTMLElement>('.page-workspace')!;
						const canvas = area.querySelector<HTMLElement>('.canvas-area')!;
						change({ ...layout, stackHeight: Math.max(140, Math.min(area.clientHeight * .7, area.clientHeight - canvas.offsetHeight + delta)) });
					}} />
			</div>}
		{indicator}
		{editing && <GroupEditor groups={groups} group={editing} close={() => configure(undefined)} apply={update} />}
	</>;
}

/** Provide the same operations without dragging, including grouping a single inspector tab. */
function GroupEditor({ groups, group, close, apply }: {
	groups: Group[]; group: Group; close: () => void; apply: (next: Group[]) => void;
}) {
	const [key, select] = useState(group.active);
	const [target, choose] = useState('float');
	return <Dialog title="组合面板" close={close} confirm="移动面板" onConfirm={() => {
		if (target === 'across') {
			apply(moveAcross(groups, group, key));
			close();
			return;
		}
		const destination = target === 'float' ? { x: 120, y: 60 } : target === 'left' || target === 'right' || target === 'bottom' || target === 'console'
			? target : groups[Number(target)];
		apply(movePanes(groups, [key], destination));
		close();
	}}>
		<label>面板<NativeSelect aria-label="移动的面板" value={key} onChange={event => { select(event.target.value as Pane); choose('float'); }}>
			{(Object.keys(panes) as Pane[]).map(id => <option key={id} value={id}>{panes[id][0]}</option>)}
		</NativeSelect></label>
		<label>目标位置<NativeSelect aria-label="目标位置" value={target} onChange={event => choose(event.target.value)}>
			{groups.map((item, i) => !item.items.includes(key) &&
				<option key={i} value={i}>组合到 · {item.items.map(id => panes[id][0]).join(' / ')}</option>)}
			{(group.position === 'left' || group.position === 'right') && (group.items.length > 1 || !group.items.includes(key)) &&
				<option value="across">{group.inner ? '移至外侧列' : '移至靠画布的列'}</option>}
			<option value="float">独立浮窗</option><option value="left">左侧分栏</option>
			<option value="right">右侧分栏</option><option value="bottom">画布下方</option>
			{(key === 'issues' || key === 'output') && <option value="console">返回全局底栏</option>}
		</NativeSelect></label>
	</Dialog>;
}
