/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState, type CSSProperties, type ReactNode } from 'react';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import { NativeSelect } from '../components/ui/native-select';
import { Dialog, Icon } from './controls';
import { usePanelDrag } from './panelDrag';
import { Divider, DockBar } from './Dock';
import { movePanes, panes, standard, type CanvasLayout, type Group, type Pane, type Position } from './workbenchLayout';

interface Props {
	layout: CanvasLayout;
	change: (layout: CanvasLayout) => void;
	content: Record<Pane, ReactNode>;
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
		update(groups.map(item => item === group ? { ...item, position } :
			swap && item === other ? { ...item, position: position === 'left' ? 'right' : 'left' } : item));
	}
	return <>
		{groups.map((group, index) => {
			const { items, position } = group;
			const side = typeof position === 'string' ? position : 'float';
			const siblings = groups.filter(item => !item.hidden && item.position === position);
			const slot = siblings.indexOf(group);
			const wide = siblings.some(item => item.items.includes('inspector'));
			const previous = siblings[slot - 1];
			const total = siblings.reduce((sum, item) => sum + (item.weight ?? 1), 0);
			const share = (item: Group) => 100 * (item.weight ?? 1) / total;
			// Transfer space only between neighbours. Relative weights survive window size changes.
			function resizePair(delta?: number) {
				const pair = (previous.weight ?? 1) + (group.weight ?? 1);
				let weight = pair / 2;
				if (delta !== undefined) {
					const element = document.querySelector<HTMLElement>('[data-group-index="' + index + '"]')!;
					const horizontal = side === 'bottom';
					const pixels = (horizontal ? element.offsetWidth : element.offsetHeight) / (group.weight ?? 1);
					const min = Math.min(pair / 2, (horizontal ? 184 : 112) / pixels);
					weight = Math.max(min, Math.min(pair - min, (group.weight ?? 1) + delta / pixels));
				}
				update(groups.map(item => item === group ? { ...item, weight } :
					item === previous ? { ...item, weight: pair - weight } : item));
			}
			const inspector = items.includes('inspector');
			const rail = items.includes('pages');
			const title = rail ? '资源栏' : inspector ? '属性栏' : panes[group.active][0] + '面板';
			const showTabs = items.length > 1 || !inspector;
			const active = content[group.active] ? group.active : items.find(key => content[key]);
			const style = typeof position !== 'string' ? {
				'--dock-x': position.x + 'px', '--dock-y': position.y + 'px'
			} : siblings.length > 1 ? {
				'--group-size': share(group) + '%', '--group-offset': siblings.slice(0, slot).reduce((sum, item) => sum + share(item), 0) + '%'
			} : {};
			const select = (key: string) => update(groups.map(item => item === group ? { ...item, active: key as Pane } : item));
			return <Tabs key={items.join(':')} hidden={!!layout.focused || !!group.hidden || !active}
				data-group-index={index} data-dock={side} style={style as CSSProperties}
				className={'panel-group' + (rail ? ' page-sidebar' : '') + (inspector ? ' page-inspector' : '')}
				value={active} onValueChange={select}>
				<DockBar title={title} position={position} place={next => place(group, next)} configure={() => configure(group)} />
				{previous && <Divider name={'调整' + title + '分栏比例'} side={side === 'bottom' ? 'right' : 'bottom'}
					change={resizePair} reset={() => resizePair()} />}
				{side !== 'bottom' && <Divider name={'调整' + title + '宽度'} side={side === 'right' ? 'right' : 'left'}
					reset={() => change({ ...layout, [wide ? 'propsWidth' : 'rail']: undefined })}
					change={delta => {
						const element = document.querySelector<HTMLElement>('[data-group-index="' + index + '"]')!;
						const width = Math.max(wide ? 240 : 184, Math.min(window.innerWidth * (wide ? .38 : .32), element.offsetWidth + delta));
						change({ ...layout, [wide ? 'propsWidth' : 'rail']: width });
					}} />}
				{showTabs && <TabsList aria-label={rail ? '设计工具' : title}>
					{items.filter(key => content[key]).map(key => <TabsTrigger key={key} value={key} data-pane={key} {...pointer(key)}
						title={panes[key][0] + ' · 拖动拆分或合并'}><Icon name={panes[key][1]} />{panes[key][0]}</TabsTrigger>)}
				</TabsList>}
				{!showTabs && <div className="single-panel-handle" data-pane="inspector" {...pointer('inspector')} title="拖动属性面板合并到其他标签组"><Icon name="grip" /></div>}
				{items.map(key => content[key])}
			</Tabs>;
		})}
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
			<option value="float">独立浮窗</option><option value="left">左侧分栏</option>
			<option value="right">右侧分栏</option><option value="bottom">画布下方</option>
			{(key === 'issues' || key === 'output') && <option value="console">返回全局底栏</option>}
		</NativeSelect></label>
	</Dialog>;
}
