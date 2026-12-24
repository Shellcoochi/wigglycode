/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useState, type PointerEvent } from 'react';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { ActionButton, Dialog } from './controls';

export interface Guide { axis: 'x' | 'y'; value: number }
export interface GuideTools { lines: Guide[]; change: (lines: Guide[]) => void }

/** Store document coordinates, not screen pixels. Frame scrolling and stage panning have separate origins. */
export function Rulers({ frame, tools }: { frame: HTMLIFrameElement; tools: GuideTools }) {
	const [bounds, measure] = useState({ x: 0, y: 0, width: 0, height: 0, scale: 1 });
	const [candidate, drag] = useState<Guide>();
	useLayoutEffect(() => {
		const stage = frame.closest<HTMLElement>('.canvas-stage')!;
		const view = frame.contentWindow!;
		function sync() {
			const rect = frame.getBoundingClientRect();
			if (!rect.width) { return; }
			const area = stage.getBoundingClientRect();
			const scale = rect.width / frame.offsetWidth;
			measure({ x: rect.left - area.left - view.scrollX * scale, y: rect.top - area.top - view.scrollY * scale,
				width: stage.clientWidth, height: stage.clientHeight, scale });
		}
		const observer = new ResizeObserver(sync);
		observer.observe(stage);
		observer.observe(frame.parentElement!);
		observer.observe(frame);
		view.addEventListener('scroll', sync);
		stage.addEventListener('scroll', sync);
		sync();
		return () => {
			observer.disconnect();
			view.removeEventListener('scroll', sync);
			stage.removeEventListener('scroll', sync);
		};
	}, [frame]);
	const { scale } = bounds;

	function ruler(axis: Guide['axis']) {
		const horizontal = axis === 'x';
		const length = horizontal ? bounds.width : bounds.height;
		const start = bounds[axis];
		const step = scale < .4 ? 50 : scale < .8 ? 20 : 10;
		const ticks = [];
		for (let value = Math.max(0, Math.ceil(-start / scale / step) * step); start + value * scale < length; value += step) {
			const major = value % (step * 5) === 0;
			ticks.push(<span key={value} style={{ [horizontal ? 'left' : 'top']: start + value * scale }}>{major && value}</span>);
		}
		function point(event: PointerEvent<HTMLDivElement>): Guide {
			const rect = event.currentTarget.getBoundingClientRect();
			const pixel = horizontal ? event.clientX - rect.left : event.clientY - rect.top;
			return { axis, value: Math.max(0, Math.round((pixel - start) / scale)) };
		}
		return <div className={'measure-' + axis} title={horizontal ? '点击或拖动添加垂直参考线' : '点击或拖动添加水平参考线'}
			onPointerDown={event => {
				if (event.button !== 0) { return; }
				event.currentTarget.setPointerCapture(event.pointerId);
				drag(point(event));
			}}
			onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) { drag(point(event)); } }}
			onPointerUp={event => {
				if (!event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
				const line = point(event);
				drag(undefined);
				if (!tools.lines.some(item => item.axis === axis && item.value === line.value)) { tools.change([...tools.lines, line]); }
			}}
			onLostPointerCapture={() => drag(undefined)}>{ticks}</div>;
	}
	return <div className="canvas-rulers">
		{ruler('x')}{ruler('y')}
		{(candidate ? [...tools.lines, candidate] : tools.lines).map(({ axis, value }, index) =>
			<div className={'reference-' + axis} key={index} style={{ [axis === 'x' ? 'left' : 'top']: bounds[axis] + value * scale }}>
				<span>{value}</span>
			</div>)}
	</div>;
}

/** Numeric editing is also the keyboard alternative to dropping a guide on a ruler. */
export function GuideEditor({ tools, close }: { tools: GuideTools; close: () => void }) {
	const [draft, edit] = useState(tools.lines);
	return <Dialog title="参考线管理" confirm="应用" close={close} onConfirm={() => {
		if (draft.some((line, i) => draft.slice(0, i).some(item => item.axis === line.axis && item.value === line.value))) {
			throw new Error('同一方向的参考线位置不能重复');
		}
		tools.change(draft);
		close();
	}}>
		<small>以当前页面左上角为原点，单位为 px。按住 Alt 拖动组件可暂时忽略吸附。</small>
		{draft.map(({ axis, value }, i) => <div className="guide-entry" key={i}>
			<NativeSelect aria-label={'方向 ' + (i + 1)} value={axis} onChange={event => edit(draft.map((line, index) =>
				index === i ? { ...line, axis: event.target.value as Guide['axis'] } : line))}>
				<option value="x">垂直 · X</option><option value="y">水平 · Y</option>
			</NativeSelect>
			<Input type="number" min={0} required aria-label={'位置 ' + (i + 1)} value={Number.isNaN(value) ? '' : value}
				onChange={event => edit(draft.map((line, index) => index === i ? { ...line, value: event.target.valueAsNumber } : line))} />
			<ActionButton icon="trash" variant="ghost" title={'删除参考线 ' + (i + 1)} onClick={() => edit(draft.filter((_, index) => index !== i))} />
		</div>)}
		<ActionButton icon="add" onClick={() => edit([...draft, { axis: 'x', value: 0 }])}>添加参考线</ActionButton>
	</Dialog>;
}
