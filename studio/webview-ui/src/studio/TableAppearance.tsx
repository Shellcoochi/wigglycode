/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Application, Table } from '../../../src/application';
import type { DesignerNode } from '../../../src/pageModel';
import type { NodePatch } from '../components/web-designer/types';
import { Color } from './Color';
import { Length, Options } from './LayoutSettings';
import { fieldFor, pageFor } from './RecordFields';
import { ActionButton } from './controls';
import './tableAppearance.css';

const alignment = [['left', '居左'], ['center', '居中'], ['right', '居右']] as const;
const sizes = [
	['--table-header-size', '表头字号', 13], ['--table-font-size', '正文字号', 14],
	['--table-padding-x', '左右内边距', 18], ['--table-padding-y', '上下内边距', 15],
	['--table-row-height', '最小行高', undefined], ['--table-radius', '圆角', 0]
] as const;

/** Column overrides follow the field identifier when a column is moved, hidden or shown again. */
export function TableAppearance({ app, table, node, patch, initialColumn }: {
	app: Application; table: Table; node: DesignerNode; patch: (change: NodePatch) => void;
	initialColumn?: { id: string };
}) {
	const { columns } = pageFor(app, table);
	const [selected, selectColumn] = useState(columns[0]);
	// A change in the field list or a history jump can remove the previous selection.
	const column = columns.includes(selected) ? selected : columns[0];
	const settings = useRef<HTMLDetailsElement>(null);
	// Each canvas click carries a new selection, even when the user reopens the same column.
	useLayoutEffect(() => {
		if (!initialColumn) { return; }
		selectColumn(initialColumn.id);
		settings.current!.open = true;
		settings.current!.scrollIntoView({ block: 'nearest' });
	}, [initialColumn]);
	const style = node.style ?? {};
	const stripe = style['--table-stripe'];
	const width = '--table-width-' + column;
	const align = '--table-align-' + column;
	const custom = Object.keys(style).filter(key => key.startsWith('--table-'));

	/** Clearing a property returns it to the stylesheet, without copying any other computed styles. */
	const set = (name: string, value?: string) => patch({ style: { [name]: value } });
	const length = (name: string, value?: number) => set(name, value === undefined ? undefined : value + 'px');
	const color = (name: string, label: string, initial: string) =>
		<Color label={label} value={String(style[name] ?? initial)} change={value => set(name, value)} />;

	return <div className="table-appearance">
		<div className="row">
			<h3 className="grow">表格样式</h3>
			<ActionButton icon="history" variant="ghost" title="重置表格样式" disabled={!custom.length}
				onClick={() => patch({ style: Object.fromEntries(custom.map(key => [key, undefined])) })}>重置</ActionButton>
		</div>
		{color('--table-header-bg', '表头背景', '#f7f9fa')}
		{color('--table-header-color', '表头文字', '#62707b')}
		<div className="site-grid">
			<Options label="表格对齐" value={style['--table-align'] ?? 'left'} choices={alignment}
				apply={value => set('--table-align', value)} />
			<Options label="操作列" value={style['--table-actions'] ?? 'right'} choices={[['left', '最左侧'], ['right', '最右侧']]}
				apply={value => set('--table-actions', value)} />
		</div>
		<div className="row">
			<label><Checkbox checked={stripe !== undefined}
				onCheckedChange={isChecked => set('--table-stripe', isChecked ? '#f7f9fa' : undefined)} />斑马纹</label>
			<label><Checkbox checked={style['--table-rule'] !== '0px'}
				onCheckedChange={isChecked => set('--table-rule', isChecked ? undefined : '0px')} />横向分隔线</label>
			<label><Checkbox checked={style['--table-grid'] === '1px'}
				onCheckedChange={isChecked => set('--table-grid', isChecked ? '1px' : undefined)} />竖向分隔线</label>
		</div>
		{stripe !== undefined && color('--table-stripe', '隔行背景', '#f7f9fa')}
		<details ref={settings}>
			<summary>单列样式</summary>
			<label>选择数据列<NativeSelect aria-label="选择数据列" value={column} onChange={event => selectColumn(event.target.value)}>
				{columns.map(id => <option key={id} value={id}>{fieldFor(table, id).label}</option>)}
			</NativeSelect></label>
			<div className="site-grid">
				<Length label="列宽" value={style[width]} apply={value => length(width, value)} />
				<Options label="列对齐" value={style[align] ?? ''} choices={[['', '跟随表格'], ...alignment]}
					apply={value => set(align, value || undefined)} />
			</div>
		</details>
		<details>
			<summary>字号与间距</summary>
			<div className="site-grid">
				{sizes.map(([property, label, initial]) =>
					<Length key={property} label={label} value={style[property] ?? initial}
						apply={value => length(property, value)} />)}
			</div>
		</details>
		<details>
			<summary>更多配色</summary>
			{color('--table-row-bg', '行背景', '#ffffff')}
			{color('--table-row-color', '正文颜色', '#1b2b34')}
			{color('--table-hover', '悬停背景', '#f9fbfb')}
			{color('--table-border', '分隔线颜色', '#eaf0f2')}
			{color('--table-action-color', '操作文字', app.site?.accent ?? '#097567')}
		</details>
	</div>;
}
