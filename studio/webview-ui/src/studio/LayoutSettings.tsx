/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import type { DesignerNode } from '../../../src/pageModel';
import { useRef } from 'react';
import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { Color } from './Color';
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
const sizing = [['auto', '自动'], ['fit-content', '随内容'], ['100%', '填满'], ['50%', '一半']] as const;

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
		<SelectSetter label={label} value={value} placeholder={String(value)} onChange={apply}
			options={choices.map(([value, label]) => ({ value, label }))} />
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
	const dimension = useRef<HTMLDivElement>(null);
	const focusLength = useRef(false);
	return <div className="layout-dimension" ref={dimension}>
		<label>{label}
			<SelectSetter label={label} value={mode} placeholder={String(mode)}
				options={[...sizing.map(([value, label]) => ({ value, label })),
					...axis === 'height' ? [{ value: '100vh', label: '一屏' }] : [], { value: 'px', label: '固定' }]}
				onChange={value => {
					if (value === 'px') { focusLength.current = true; }
					else { resize(value); }
				}}
				onCloseAutoFocus={event => {
					// Wait for the modal list to release focus before moving to the numeric input.
					if (focusLength.current) {
						focusLength.current = false;
						event.preventDefault();
						dimension.current?.querySelector('input')?.focus();
					}
				}} />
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
				<Button variant="tool" size="tool" type="button" key={id} aria-pressed={mode === id} onClick={() => {
					if (mode === id) { return; }
					if (id === 'grid') {
						change({ display: 'grid', gridTemplateColumns: style.gridTemplateColumns ?? columns(2) });
					} else {
						change({ display: 'flex', flexDirection: id });
					}
				}}>{title}</Button>)}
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

type Selection = { active?: { current: HTMLElement | null } };

/** Measure the margin box in iframe pixels, before the container reflows. An anchor change should
 * preserve the visible position, even when a margin or a scrolled parent shifts the origin. */
function insets(element: HTMLElement) {
	const parent = element.parentElement!;
	const viewport = parent.getBoundingClientRect();
	const box = element.getBoundingClientRect();
	const css = element.ownerDocument.defaultView!.getComputedStyle(element);
	const x = box.left - viewport.left - parent.clientLeft + parent.scrollLeft;
	const y = box.top - viewport.top - parent.clientTop + parent.scrollTop;
	return {
		left: Math.round(x - Number(css.marginLeft.replace(/px$/, ''))),
		right: Math.round(parent.clientWidth - x - box.width - Number(css.marginRight.replace(/px$/, ''))),
		top: Math.round(y - Number(css.marginTop.replace(/px$/, ''))),
		bottom: Math.round(parent.clientHeight - y - box.height - Number(css.marginBottom.replace(/px$/, '')))
	};
}

/** An element in a collapsed card may have no displayed occurrence. Its offsets remain editable. */
function Position({ style, change, active }: Settings & Selection) {
	const absolute = style.position === 'absolute';
	const x = style.right !== undefined && style.right !== 'auto' ? 'right' : 'left';
	const y = style.bottom !== undefined && style.bottom !== 'auto' ? 'bottom' : 'top';
	const anchors = [
		['left', 'top', '左上'], ['right', 'top', '右上'], ['left', 'bottom', '左下'], ['right', 'bottom', '右下']
	] as const;
	return <>
		<div className="layout-modes" role="group" aria-label="定位方式">
			<Button variant="tool" size="tool" type="button" aria-pressed={!absolute} onClick={() => {
				if (absolute || style.position === 'relative') { change({ position: undefined, top: undefined, right: undefined, bottom: undefined, left: undefined, zIndex: undefined }); }
			}}>跟随布局</Button>
			<Button variant="tool" size="tool" type="button" aria-pressed={absolute} onClick={() => {
				if (absolute) { return; }
				const { left, top } = active?.current ? insets(active.current) : { left: 0, top: 0 };
				change({ position: 'absolute', left, top });
			}}>自由定位</Button>
		</div>
		{style.position === 'relative' && (style.left != null || style.top != null || style.right != null || style.bottom != null) &&
			<Button type="button" variant="outline" size="sm" onClick={() => change({ position: undefined, left: undefined, right: undefined, top: undefined, bottom: undefined })}>清除对齐偏移</Button>}
		{absolute && <>
			<small>拖动吸附，Alt 暂停。方向键微调 1 px，按住 Shift 移动 10 px。</small>
			<div className="layout-modes" role="group" aria-label="锚点">
				{anchors.map(([horizontal, vertical, title]) =>
					<Button variant="tool" size="tool" type="button" key={title} aria-pressed={horizontal === x && vertical === y} onClick={() => {
						if (horizontal === x && vertical === y) { return; }
						const distances = active?.current && insets(active.current);
						change({ [x]: undefined, [y]: undefined,
							[horizontal]: distances ? distances[horizontal] : style[x],
							[vertical]: distances ? distances[vertical] : style[y] });
					}}>{title}</Button>)}
			</div>
			<div className="site-grid">
				<Length label={x === 'left' ? '距左' : '距右'} value={style[x]} signed apply={offset => change({ [x]: offset ?? 0 })} />
				<Length label={y === 'top' ? '距上' : '距下'} value={style[y]} signed apply={offset => change({ [y]: offset ?? 0 })} />
				<Length label="层级" value={style.zIndex} signed apply={zIndex => change({ zIndex })} />
			</div>
		</>}
	</>;
}

/** Split the authored shorthand before editing one edge. React cannot update a shorthand and
 * its longhands in the same render without overwriting adjacent values. */
function Edges({ style, change, property }: Settings & { property: 'padding' | 'margin' }) {
	const edges = [['Top', '上'], ['Right', '右'], ['Bottom', '下'], ['Left', '左']] as const;
	const label = property === 'padding' ? '内边距' : '外边距';
	const values = edges.map(([key], index) =>
		style[property + key] ?? style[property + (index % 2 ? 'Inline' : 'Block')] ?? style[property]);
	return <details>
		<summary>分别设置{label}</summary>
		<div className="site-grid">
			{edges.map(([edge, name], index) => <Length key={edge} label={name + label} signed={property === 'margin'}
				value={values[index]} apply={value => {
					const patch: Style = { [property]: undefined, [property + 'Block']: undefined, [property + 'Inline']: undefined };
					for (const [i, [side]] of edges.entries()) { patch[property + side] = i === index ? value : values[i]; }
					change(patch);
				}} />)}
		</div>
	</details>;
}

/** Common surface controls stay collapsed until the author wants to restyle a component. */
function Appearance({ node, style, change }: Settings & { node: DesignerNode }) {
	const border = style.borderStyle;
	return <details className="appearance">
		<summary>外观与细节</summary>
		<div className="site-grid">
			{node.componentName !== 'Button' && node.componentName !== 'Image' &&
				<Length label="圆角" value={style.borderRadius} apply={borderRadius => change({ borderRadius })} />}
			<label>不透明度 %<NumberSetter min={0} max={100} value={Math.round(Number(style.opacity ?? 1) * 100)}
				onChange={(value: number | '') => change({ opacity: value === '' ? undefined : Math.max(0, Math.min(value, 100)) / 100 })} /></label>
			<Options label="边框" choices={[['none', '无'], ['solid', '实线'], ['dashed', '虚线'], ['dotted', '点线']]}
				value={border ?? 'none'} apply={borderStyle => change({
					borderStyle, borderWidth: borderStyle === 'none' ? 0 : style.borderWidth || 1,
					borderColor: style.borderColor ?? '#d7dfe8'
				})} />
			{border && border !== 'none' && <Length label="边框宽度" value={style.borderWidth} apply={borderWidth => change({ borderWidth })} />}
			<Options label="阴影" value={style.boxShadow ?? 'none'} choices={[
				['none', '无'], ['0 2px 6px #11284b14', '轻微'], ['0 6px 20px #11284b21', '柔和'], ['0 12px 32px #11284b33', '突出']
			]} apply={boxShadow => change({ boxShadow })} />
			<Options label="溢出内容" value={style.overflow ?? 'visible'} choices={[['visible', '显示'], ['hidden', '裁切'], ['auto', '滚动']]}
				apply={overflow => change({ overflow })} />
			{(node.componentName === 'Button' || node.componentName === 'Text') && <>
				<Length label="字间距" value={style.letterSpacing} signed apply={letterSpacing => change({ letterSpacing })} />
				<label>行高倍数<NumberSetter value={typeof style.lineHeight === 'number' ? style.lineHeight : ''} placeholder={String(style.lineHeight ?? '自动')} step={0.1} min={0}
					onChange={(value: number | '') => change({ lineHeight: value === '' ? undefined : value })} /></label>
			</>}
		</div>
		{border && border !== 'none' && <Color label="边框颜色" value={String(style.borderColor ?? '#d7dfe8')}
			change={borderColor => change({ borderColor })} />}
	</details>;
}

/** Both the inspector and the canvas edit the selected node at the active viewport only. */
export function LayoutSettings({ node, change, active }: { node: DesignerNode; change: Change } & Selection) {
	const style = node.style ?? {};
	/** Uniform spacing replaces split edges, including overrides inherited from desktop. */
	function uniform(key: 'margin' | 'padding', value?: number) {
		const patch: Style = { [key]: value };
		patch[key + 'Block'] = undefined;
		patch[key + 'Inline'] = undefined;
		for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
			if (style[key + side] !== undefined) { patch[key + side] = undefined; }
		}
		change(patch);
	}
	return <div className="layout-settings">
		<h3>布局与尺寸</h3>
		{node.id !== 'root' && <Position style={style} change={change} active={active} />}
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
			<Length label="内边距" value={style.padding} apply={value => uniform('padding', value)} />
			<Length label="外边距" value={style.margin} signed apply={value => uniform('margin', value)} />
		</div>
		<Edges style={style} change={change} property="padding" />
		<Edges style={style} change={change} property="margin" />
		<Appearance node={node} style={style} change={change} />
	</div>;
}
