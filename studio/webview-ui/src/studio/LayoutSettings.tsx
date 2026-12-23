/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DesignerNode } from '../../../src/pageModel';
import { NumberSetter } from '../components/web-designer/setter/number-setter';
import { pixels } from './layoutHandles';
import './layoutSettings.css';

type Style = NonNullable<DesignerNode['style']>;
type Change = (patch: Style) => void;
type Settings = { style: Style; change: Change };

const alignment = [
	['start', '起点'], ['center', '居中'], ['end', '终点'], ['stretch', '拉伸']
] as const;
const distribution = [
	['start', '起点'], ['center', '居中'], ['end', '终点'], ['space-between', '两端分散'],
	['space-around', '环绕分散'], ['space-evenly', '均匀分散']
] as const;
const sizing = [['auto', '自动'], ['fit-content', '随内容'], ['100%', '填满']] as const;

/** A blank value removes the declaration. It must not silently introduce a zero dimension. */
export function Length({ label, value, apply, signed = false }: {
	label: string; value?: Style[string]; apply: (value?: number) => void; signed?: boolean;
}) {
	return <label>{label}
		<NumberSetter min={signed ? undefined : 0} value={pixels(value) ?? ''}
			placeholder={typeof value === 'string' ? value : '自动'}
			onChange={(length: number | '') => apply(length === '' ? undefined : signed ? length : Math.max(0, length))} />
	</label>;
}

/** All controls emit a style delta, never an entire computed style from another breakpoint. */
export function Options({ label, value, choices, apply }: {
	label: string; value: Style[string]; choices: readonly (readonly [string, string])[];
	apply: (value: string) => void;
}) {
	return <label>{label}
		<select value={value} onChange={event => apply(event.target.value)}>
			{!choices.some(([id]) => id === value) && <option value={value} disabled>{value}</option>}
			{choices.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
		</select>
	</label>;
}

/** Match a fixed dimension edited in the inspector to one set with a handle. */
function Dimension({ style, change, axis }: Settings & { axis: 'width' | 'height' }) {
	const value = style[axis];
	const label = axis === 'width' ? '宽度' : '高度';
	const mode = pixels(value) !== undefined ? 'px' : value ?? 'auto';
	function resize(length: Style[string]) {
		const patch: Style = { [axis]: length };
		if (style.flex) { patch.flex = '0 1 auto'; }
		change(patch);
	}
	return <div className="layout-dimension">
		<label>{label}
			<select value={mode} onChange={event => {
				const select = event.currentTarget;
				if (select.value === 'px') {
					// A fixed size is only authored once a length is entered.
					select.closest('.layout-dimension')!.querySelector('input')!.focus();
				} else { resize(select.value); }
			}}>
				{!sizing.some(([id]) => id === mode) && mode !== 'px' && <option disabled value={mode}>{mode}</option>}
				{sizing.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
				<option value="px">固定</option>
			</select>
		</label>
		<label><span className="layout-unit">{label}像素值</span>
			<NumberSetter min={0} value={pixels(value) ?? ''} placeholder="输入固定值"
				onChange={(length: number | '') => resize(length === '' ? undefined : Math.max(0, length))} />
		</label>
	</div>;
}

/** One CSS grid per container. Its children remain ordinary editable nodes, including nested grids. */
function Arrangement({ node, style, change }: Settings & { node: DesignerNode }) {
	const direction = style.flexDirection ?? (node.props?.direction === 'col' ? 'column' : 'row');
	const mode = style.display === 'grid' ? 'grid' : direction;
	const columns = (count: number) => 'repeat(' + count + ', minmax(0, 1fr))';
	const grid = mode === 'grid';
	const align = style.alignItems ?? node.props?.align ?? 'stretch';
	const distributionName = String(node.props?.justify ?? 'start');
	const justify = style.justifyContent ?? (['between', 'around', 'evenly'].includes(distributionName)
		? 'space-' + distributionName : distributionName);
	return <>
		<div className="layout-modes" role="group" aria-label="内容排列">
			{([['column', '纵向排列'], ['row', '横向排列'], ['grid', '网格']] as const).map(([id, title]) =>
				<button type="button" key={id} aria-pressed={mode === id} onClick={() => {
					if (mode === id) { return; }
					if (id === 'grid') {
						change({ display: 'grid', gridTemplateColumns: style.gridTemplateColumns ?? columns(2) });
					} else {
						change({ display: 'flex', flexDirection: id });
					}
				}}>{title}</button>)}
		</div>
		<div className="site-grid">
			{grid ? <Options label="网格列数" value={style.gridTemplateColumns ?? 'none'}
				choices={Array.from({ length: 12 }, (_, index) => [columns(index + 1), index + 1 + ' 列'] as const)}
				apply={gridTemplateColumns => change({ gridTemplateColumns })} />
				: <Options label="换行" value={style.flexWrap ?? 'nowrap'} choices={[['nowrap', '不换行'], ['wrap', '自动换行']]}
					apply={flexWrap => change({ flexWrap })} />}
			<Length label="间距" value={style.gap} apply={gap => change({ gap })} />
			{grid
				? <Options label="水平对齐" value={style.justifyItems ?? 'stretch'} choices={alignment}
					apply={justifyItems => change({ justifyItems })} />
				: <Options label={mode === 'row' ? '水平分布' : '垂直分布'} value={String(justify).replace(/^flex-/, '')}
					choices={distribution} apply={justifyContent => change({ justifyContent })} />}
			<Options label={mode === 'column' ? '水平对齐' : '垂直对齐'} value={String(align).replace(/^flex-/, '')}
				choices={alignment} apply={alignItems => change({ alignItems })} />
		</div>
	</>;
}

/** Anchor changes keep distances from the chosen corner. Clear opposing insets to avoid stretching. */
function Position({ style, change }: Settings) {
	const absolute = style.position === 'absolute';
	const x = style.right !== undefined && style.right !== 'auto' ? 'right' : 'left';
	const y = style.bottom !== undefined && style.bottom !== 'auto' ? 'bottom' : 'top';
	const anchors = [
		['left', 'top', '左上'], ['right', 'top', '右上'], ['left', 'bottom', '左下'], ['right', 'bottom', '右下']
	] as const;
	return <>
		<div className="layout-modes" role="group" aria-label="定位方式">
			<button type="button" aria-pressed={!absolute} onClick={() => {
				if (absolute) { change({ position: undefined, top: undefined, right: undefined, bottom: undefined, left: undefined, zIndex: undefined }); }
			}}>跟随布局</button>
			<button type="button" aria-pressed={absolute} onClick={() => {
				if (!absolute) { change({ position: 'absolute', left: 0, top: 0 }); }
			}}>自由定位</button>
		</div>
		{absolute && <>
			<small>拖动吸附，Alt 暂停。方向键微调 1 px，按住 Shift 移动 10 px。</small>
			<div className="layout-modes" role="group" aria-label="锚点">
				{anchors.map(([horizontal, vertical, title]) =>
					<button type="button" key={title} aria-pressed={horizontal === x && vertical === y} onClick={() => {
						if (horizontal === x && vertical === y) { return; }
						change({ [x]: undefined, [y]: undefined, [horizontal]: style[x], [vertical]: style[y] });
					}}>{title}</button>)}
			</div>
			<div className="site-grid">
				<Length label={x === 'left' ? '距左' : '距右'} value={style[x]} signed apply={offset => change({ [x]: offset ?? 0 })} />
				<Length label={y === 'top' ? '距上' : '距下'} value={style[y]} signed apply={offset => change({ [y]: offset ?? 0 })} />
				<Length label="层级" value={style.zIndex} signed apply={zIndex => change({ zIndex })} />
			</div>
		</>}
	</>;
}

/** Both the inspector and the canvas edit the selected node at the active viewport only. */
export function LayoutSettings({ node, change }: { node: DesignerNode; change: Change }) {
	const style = node.style ?? {};
	return <div className="layout-settings">
		<h3>布局与尺寸</h3>
		{node.isContainer && !node.props?.['data-collection'] && <Arrangement node={node} style={style} change={change} />}
		<Dimension axis="width" style={style} change={change} />
		<Dimension axis="height" style={style} change={change} />
		<details>
			<summary>尺寸限制</summary>
			<div className="site-grid">
				<Length label="最小宽度" value={style.minWidth} apply={minWidth => change({ minWidth })} />
				<Length label="最大宽度" value={style.maxWidth} apply={maxWidth => change({ maxWidth })} />
				<Length label="最小高度" value={style.minHeight} apply={minHeight => change({ minHeight })} />
				<Length label="最大高度" value={style.maxHeight} apply={maxHeight => change({ maxHeight })} />
			</div>
		</details>
		<div className="site-grid">
			<Length label="内边距" value={style.padding} apply={padding => change({
				padding, paddingInline: undefined, paddingBlock: undefined
			})} />
			<Length label="外边距" value={style.margin} signed apply={margin => change({ margin })} />
		</div>
		{node.id !== 'root' && <Position style={style} change={change} />}
	</div>;
}
