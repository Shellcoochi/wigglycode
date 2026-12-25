/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useRef, useState } from 'react';
import { ActionButton, type Status } from './controls';
import { type CanvasLayout, type Position } from './workbenchLayout';
import { usePanelDrag } from './panelDrag';
import { host } from './host';
import { TerminalPane } from './TerminalPane';

export type Panel = 'output' | 'issues' | 'terminal';
const labels = { output: '输出', issues: '问题', terminal: '终端' } as const;

/** Pointer capture keeps resizing across the canvas iframe. Keyboard arrows move the same divider. */
export function Divider({ name, side, change, reset }: { name: string; reset: () => void; side: 'left' | 'right' | 'bottom'; change: (pixels: number) => void }) {
	const origin = useRef(0);
	const vertical = side !== 'bottom';
	const direction = side === 'left' ? 1 : -1;
	return <div className={'divider divider-' + side} role="separator" tabIndex={0} aria-label={name} title={name + ' · 双击或按 Home 复位'} onDoubleClick={reset}
		aria-orientation={vertical ? 'vertical' : 'horizontal'}
		onPointerDown={event => {
			origin.current = vertical ? event.clientX : event.clientY;
			event.currentTarget.setPointerCapture(event.pointerId);
		}}
		onPointerMove={event => {
			if (!event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
			const position = vertical ? event.clientX : event.clientY;
			change(direction * (position - origin.current));
			origin.current = position;
		}}
		onKeyDown={event => {
			if (event.key === 'Home') { event.preventDefault(); reset(); return; }
			const arrows = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
			if (!arrows.includes(event.key)) { return; }
			event.preventDefault();
			change(direction * (event.key === arrows[0] ? -12 : 12));
		}} />;
}

const defaultHeight = 226;

export function Dock({ panel, show, history, hidden, layout, setLayout }: {
	layout: CanvasLayout; setLayout: (layout: CanvasLayout) => void;
	panel?: Panel; show: (panel?: Panel) => void; history: Status[]; hidden: boolean;
}) {
	const { dockHeight: height = defaultHeight, maximized = false } = layout;
	const { pointer, indicator } = usePanelDrag(layout, setLayout);
	const serial = useRef(0);
	const [sessions, setSessions] = useState<number[]>([]);
	const [active, select] = useState<number>();
	function create() {
		const id = ++serial.current;
		setSessions(current => [...current, id]);
		select(id);
		show('terminal');
	}
	function close(id: number) {
		const next = sessions.filter(item => item !== id);
		setSessions(next);
		if (id === active) { select(next.at(-1)); }
	}
	return <section className="studio-dock" aria-label="工作区面板" hidden={!panel || hidden}
		style={{ height: maximized ? '68vh' : height }}>
		<Divider side="bottom" name="调整底部面板高度" reset={() => { setLayout({ ...layout, maximized: false, dockHeight: defaultHeight }); }} change={delta => {
			setLayout({ ...layout, maximized: false, dockHeight: Math.max(120, Math.min(window.innerHeight * .68, height + delta)) });
		}} />
		{indicator}
		<div className="dock-header">
			{(Object.keys(labels) as Panel[]).filter(key => key !== 'terminal' || host.desktop).map(key =>
				<ActionButton key={key} {...(key === 'terminal' ? {} : pointer(key))} variant="ghost" icon={key === 'terminal' ? 'terminal' : key === 'issues' ? 'issue-mark' : 'list-ordered'}
					aria-pressed={key === panel} onClick={() => show(key)}>{labels[key]}</ActionButton>)}
			<span className="grow" />
			{panel === 'terminal' && <ActionButton icon="add" variant="ghost" title="新建终端" onClick={create} />}
			<ActionButton icon={maximized ? 'chevron-down' : 'chevron-up'} variant="ghost" title={maximized ? '还原面板' : '放大面板'} onClick={() => setLayout({ ...layout, maximized: !maximized })} />
			<ActionButton icon="close" variant="ghost" title="隐藏面板" onClick={() => show()} />
		</div>
		{panel && panel !== 'terminal' && <DockLog panel={panel} history={history} />}
		{panel === 'terminal' && <div className="shell-tabs">
			{sessions.map(id => <div key={id}>
				<ActionButton icon="terminal" variant="ghost" aria-pressed={active === id} onClick={() => select(id)}>Shell {id}</ActionButton>
				<ActionButton icon="close" variant="ghost" title={'关闭终端 ' + id} onClick={() => close(id)} />
			</div>)}
			{!sessions.length && <ActionButton icon="add" onClick={create}>在当前工程打开终端</ActionButton>}
		</div>}
		{sessions.map(id => <TerminalPane key={id} id={id} active={panel === 'terminal' && active === id && !hidden} />)}
	</section>;
}

/** The global dock and page panel groups render the same status history. */
export function DockLog({ panel, history }: { panel: 'issues' | 'output'; history: Status[] }) {
	const messages = panel === 'issues' ? history.filter(item => item.kind === 'error') : history;
	return <div className="dock-log">
			{!messages.length && <p>{panel === 'issues' ? '当前会话没有错误记录' : '保存、导出和运行结果会显示在这里'}</p>}
			{messages.map((item, index) => <div key={index} className={item.kind}>
				<strong>{item.kind === 'error' ? '错误' : item.kind === 'busy' ? '进行中' : '完成'}</strong> {item.message}
				{item.details && <pre>{item.details}</pre>}
			</div>)}
		</div>;
}

/** A drag changes only the workspace. Keep the original panel mounted across dock positions. */
export function DockBar({ title, position, place, configure, folded, fold, miniIcon }: { miniIcon?: string; folded: boolean; fold: () => void; title: string; position: Position; place: (next: Position) => void; configure: () => void }) {
	const start = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null);
	const [edge, preview] = useState<'left' | 'right'>();
	const side = typeof position === 'string' ? position : 'float';
	return <div className="dock-bar">
		<ActionButton variant="ghost" icon={miniIcon ?? 'chevron-right'} className="fold-group" aria-expanded={!folded} title={(folded ? '展开' : '折叠') + title} onClick={fold} />
		<div className="dock-grip" onDoubleClick={fold} title="拖到画布内浮动，拖到左右边缘停靠"
			onPointerDown={event => {
				if (event.button !== 0) { return; }
				const rect = event.currentTarget.parentElement!.getBoundingClientRect();
				start.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, x: event.clientX, y: event.clientY };
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={event => {
				const origin = start.current;
				if (!origin || !event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
				if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 4 && side !== 'float') { return; }
				const rect = event.currentTarget.closest('.page-workspace')!.getBoundingClientRect();
				preview(event.clientX < rect.left + 42 ? 'left' : event.clientX > rect.right - 42 ? 'right' : undefined);
				place({ x: event.clientX - rect.left - origin.dx, y: event.clientY - rect.top - origin.dy });
			}}
			onPointerUp={() => { if (edge) { place(edge); } }}
			onLostPointerCapture={() => { start.current = null; preview(undefined); }}>
			{edge ? (edge === 'left' ? '停靠到左侧' : '停靠到右侧') : title}
		</div>
		<ActionButton variant="ghost" icon="workspace-presets" title={'组合面板 · ' + title} onClick={configure} />
		<ActionButton variant="ghost" icon="layout-sidebar-left" title={title + '停靠左侧'} aria-pressed={side === 'left'} onClick={() => place('left')} />
		<ActionButton variant="ghost" icon="float-panel" title={'浮动' + title} aria-pressed={side === 'float'} onClick={event => {
			const rect = event.currentTarget.closest('.page-workspace')!.getBoundingClientRect();
			place({ x: side === 'right' ? rect.width - event.currentTarget.parentElement!.offsetWidth - 32 : 32, y: 52 });
		}} />
		<ActionButton variant="ghost" icon="layout-sidebar-right" title={title + '停靠右侧'} aria-pressed={side === 'right'} onClick={() => place('right')} />
	</div>;
}
