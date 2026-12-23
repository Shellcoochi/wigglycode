/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import type { DesignerNode } from '../../../src/pageModel';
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

/** Edit the selected breakpoint in one undo step. Untouched fields retain their inherited values. */
export function AdvancedStyle({ style, change }: { style: Style; change: (delta: Style) => void }) {
	const [draft, setDraft] = useState<Record<string, string>>();
	function apply() {
		const delta: Style = {};
		for (const [key, input] of Object.entries(draft!)) {
			const value = input.trim();
			if (String(style[key] ?? '') === value) { continue; }
			if (key === 'backgroundImage' && value && !/^(linear|radial|conic)-gradient\(/i.test(value)) {
				throw new Error('背景渐变请填写渐变函数，例如 linear-gradient(90deg, #84fc6a, #48d6f2)');
			}
			// Check one property at a time. No stylesheet or selector is evaluated.
			const property = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
			if (value && (!CSS.supports(property, value) || /url\s*\(|[;{}\\]/i.test(value))) {
				throw new Error('请检查 ' + property + ' 的值和单位');
			}
			// Preserve the numeric representation expected by the basic dimension controls.
			const pixels = /^(-?[0-9]+(?:[.][0-9]+)?)px$/.exec(value);
			if (pixels && !['lineHeight', 'flex'].includes(key)) { delta[key] = Number(pixels[1]); }
			else if (value && ['lineHeight', 'fontWeight', 'opacity', 'zIndex'].includes(key) && Number.isFinite(Number(value))) {
				delta[key] = Number(value);
			} else { delta[key] = value || undefined; }
		}
		if (Object.keys(delta).length) { change(delta); }
		setDraft(undefined);
	}
	return <>
		<ActionButton icon="layout" onClick={() => setDraft({})}>精细样式</ActionButton>
		{draft && <Dialog title="精细样式" confirm="应用样式" close={() => setDraft(undefined)} onConfirm={apply}>
			<small>长度请带单位，例如 16px、50% 或 clamp(16px, 3vw, 36px)。留空清除该值。</small>
			{Object.entries(panels).map(([name, fields]) => <section key={name}>
				<h3>{name}</h3>
				<div className="site-grid">{Object.entries(fields).map(([key, label]) => <label key={key}>{label}
					<input name={key} defaultValue={style[key] ?? ''} onChange={event => {
						const value = event.target.value;
						setDraft(previous => ({ ...previous, [key]: value }));
					}} />
				</label>)}</div>
			</section>)}
		</Dialog>}
	</>;
}
