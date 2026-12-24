/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { useMemo, useRef, useState } from 'react';
import { changeLayout, copyLayout, layoutStyle, type Device } from '../../../src/pageLayout';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import { ActionButton, Dialog } from './controls';

type Style = NonNullable<DesignerNode['style']>;
const panels = {
	'尺寸与留白': {
		width: '宽度', maxWidth: '最大宽度', minWidth: '最小宽度', height: '高度', minHeight: '最小高度', aspectRatio: '宽高比',
		padding: '内边距', margin: '外边距', gap: '间距', rowGap: '行间距'
	},
	'排列与叠放': {
		display: '显示方式', flex: '伸缩', flexDirection: '排列方向', flexWrap: '换行', alignItems: '交叉轴', justifyContent: '主轴',
		alignSelf: '自身对齐', gridTemplateColumns: '网格列', position: '定位', top: '上', right: '右', bottom: '下', left: '左',
		zIndex: '层级', transform: '变换', overflow: '溢出', overflowX: '横向溢出', scrollSnapType: '滚动吸附', scrollSnapAlign: '吸附位置'
	},
	'表面与装饰': {
		backgroundColor: '底色', backgroundImage: '背景渐变', border: '边框', borderRadius: '圆角', boxShadow: '阴影',
		opacity: '不透明度', clipPath: '裁剪路径', borderBottom: '下边框', scrollbarWidth: '滚动条宽度'
	},
	'排版': {
		color: '文字颜色', fontFamily: '字体', fontWeight: '字重', fontSize: '字号', lineHeight: '行高', whiteSpace: '空白处理',
		letterSpacing: '字间距', textAlign: '文字对齐'
	}
};

const widths = { desktop: '桌面', tablet: '平板', mobile: '手机' } as const;
const devices = Object.keys(widths) as Device[];
type Draft = Partial<Record<Device, Record<string, string>>>;
const lengths = new Set(['width', 'height', 'minHeight', 'minWidth', 'maxWidth', 'padding', 'margin', 'gap', 'rowGap',
	'top', 'right', 'bottom', 'left', 'borderRadius', 'fontSize', 'letterSpacing']);

/** Bare lengths use the same pixel convention as the basic inspector. Unitless properties keep their own semantics. */
function propertyValue(key: string, label: string, input: string) {
	const raw = input.trim();
	if (!raw) { return undefined; }
	const value = lengths.has(key) && /^-?\d+(?:\.\d+)?$/.test(raw) ? raw + 'px' : raw;
	if (key === 'backgroundImage' && !/^(linear|radial|conic)-gradient\(/i.test(value)) {
		throw new Error('请使用渐变函数，或在属性面板选择渐变色块');
	}
	const property = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
	if (!CSS.supports(property, value) || /url\s*\(|[;{}\\]/i.test(value)) {
		throw new Error('请检查「' + label + '」的值和单位');
	}
	const pixels = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
	if (pixels && lengths.has(key)) { return Number(pixels[1]); }
	if (['lineHeight', 'fontWeight', 'opacity', 'zIndex'].includes(key) && Number.isFinite(Number(value))) {
		return Number(value);
	}
	return value;
}

/** Keep mobile and tablet overrides separate from inherited values, and commit all three widths together. */
function WidthEditor({ page, node, commit, close, device }: StyleProps & { close: () => void }) {
	const [draft, setDraft] = useState<Draft>({});
	const [filter, setFilter] = useState('');
	const [onlySet, setOnlySet] = useState(false);
	const cells = useRef<HTMLDivElement>(null);
	function apply() {
		let next = page;
		for (const width of devices) {
			const delta: Style = {};
			for (const [key, input] of Object.entries(draft[width] ?? {})) {
				const label = labels[key];
				try {
					delta[key] = propertyValue(key, label, input);
				} catch (error) {
					setOnlySet(false);
					setFilter('');
					requestAnimationFrame(() => cells.current?.querySelector<HTMLInputElement>('[name="' + width + '-' + key + '"]')?.focus());
					throw new Error(widths[width] + ' · ' + error.message);
				}
			}
			if (Object.keys(delta).length) { next = changeLayout(next, node.id, width, delta); }
		}
		if (next !== page) { commit(next); }
		close();
	}
	const effective = devices.map(width => layoutStyle(node, width));
	// Project drafts through the renderer's layout rules, omitting the current width's own overrides.
	const desktop = { ...node.style, ...draft.desktop };
	const tablet = { ...node.breakpoints?.tablet, ...draft.tablet };
	const inherited = [
		{}, desktop, layoutStyle({ ...node, style: desktop, breakpoints: { tablet } }, 'mobile')
	] as Style[];
	const term = filter.trim().toLowerCase();
	return <Dialog expandable title="精细样式" confirm="应用样式" close={close} onConfirm={apply}>
		<div className="width-editor" ref={cells}>
			<div className="width-head">
				<div className="row">
					<Input type="search" aria-label="查找样式" placeholder="查找字号、间距、背景…" value={filter} onChange={e => setFilter(e.target.value)} />
					<label><Checkbox checked={onlySet} onCheckedChange={isChecked => setOnlySet(isChecked)} />已有样式</label>
				</div>
				<small>长度默认 px。浅色提示为继承值，填入新值可单独设置该宽度。清空已设值会移除该样式。</small>
				<div className="width-row"><strong>属性</strong>{devices.map(width => <strong key={width} data-current={device === width}>{widths[width]}</strong>)}</div>
			</div>
			{Object.entries(panels).map(([name, fields]) => {
				const matched = Object.entries(fields).filter(([key, label]) => (label + key + name).toLowerCase().includes(term) &&
					(!onlySet || node.breakpoints?.tablet?.[key] === null || node.breakpoints?.mobile?.[key] === null || effective.some(style => style[key] !== undefined) || devices.some(width => draft[width]?.[key] !== undefined)));
				return matched.length > 0 && <div key={name}><h3>{name}</h3>
					{matched.map(([key, label]) => <div className="width-row" key={key}>
						<span title={key}>{label}</span>
						{devices.map((width, index) => {
							const value = (width === 'desktop' ? node.style : node.breakpoints?.[width])?.[key];
							return <Input key={width} name={width + '-' + key} aria-label={widths[width] + ' · ' + label}
								placeholder={value === null ? '已清除' : String(inherited[index][key] ?? '') || '自动'} value={draft[width]?.[key] ?? value ?? ''}
								onChange={event => {
									const input = event.target.value;
									setDraft(previous => {
										const changes = { ...previous[width] };
										if (input === String(value ?? '')) { delete changes[key]; }
										else { changes[key] = input; }
										return { ...previous, [width]: changes };
									});
								}} />;
						})}
					</div>)}
				</div>;
			})}
		</div>
	</Dialog>;
}

const labels: Record<string, string> = Object.assign({}, ...Object.values(panels));
interface StyleProps {
	node: DesignerNode;
	page: PageSchema;
	device: Device;
	commit: (page: PageSchema) => void;
}

/** A style source contributes presentation only. Exclude repeated data, table columns and shared instances. */
function sourcesFor(page: PageSchema, target: DesignerNode) {
	const sources: { node: DesignerNode; name: string }[] = [];
	function collect(node: DesignerNode, parent?: string) {
		if (node.shared || node.instanceOf || node.props?.['data-record-part'] || node.props?.['data-collection']) { return; }
		if (node !== target && node.id !== 'root' && node.componentName === target.componentName && (node.style || node.breakpoints)) {
			const label = String(node.props?.children || node.props?.alt || node.title).slice(0, 28);
			const details = [node.style?.fontSize, node.style?.color, node.style?.backgroundColor].filter(Boolean);
			sources.push({ node, name: [(parent ? parent + ' / ' : '') + label, ...details].join(' · ') });
		}
		node.children?.forEach(child => collect(child, node.id === 'root' ? undefined : node.title));
	}
	collect(page.components[0]);
	return sources;
}

/** Reuse an existing layer's look without copying its content, actions, IDs or descendants. */
export function AdvancedStyle(props: StyleProps) {
	const { page, node, commit } = props;
	const [open, show] = useState(false);
	const [query, search] = useState('');
	const sources = useMemo(() => node.id === 'root' || node.props?.['data-collection'] || node.props?.['data-record-part']
		? [] : sourcesFor(page, node), [node, page]);
	const term = query.trim().toLowerCase();
	const matches = sources.filter(source => source.name.toLowerCase().includes(term));
	return <>
		<ActionButton icon="layout" onClick={() => show(true)}>精细样式</ActionButton>
		{sources.length > 0 && <div className="style-sources">
			<Input type="search" aria-label="筛选样式来源" placeholder="搜图层、文字、字号或颜色" value={query} onChange={event => search(event.target.value)} />
			<NativeSelect aria-label="套用同类样式" disabled={!matches.length} value="" onChange={event => {
				commit(copyLayout(page, node.id, event.target.value));
			}}>
				<option disabled value="">{matches.length ? '套用同类样式 · 含平板和手机' : '没有匹配的样式'}</option>
				{matches.map(({ node, name }) => <option key={node.id} value={node.id}>{name}</option>)}
			</NativeSelect>
		</div>}
		{open && <WidthEditor {...props} close={() => show(false)} />}
	</>;
}
