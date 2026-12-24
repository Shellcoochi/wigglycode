/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { Textarea } from '../components/ui/textarea';
import { useState } from 'react';
import { workspaces, icons, displays, readDisplay, type Display } from '../../../src/displayData';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import { ActionButton, Dialog } from './controls';

/** Filter the bundled set by localized name or Lucide identifier and preview the exact mask. */
function IconPicker({ value, choose }: { value: string; choose: (value: string) => void }) {
	const [query, filter] = useState('');
	const matches = Object.entries(icons).filter(([name, label]) => (name + label).includes(query.trim().toLowerCase()));
	return <>
		<Input type="search" placeholder="搜索图标" aria-label="搜索图标" value={query} onChange={event => filter(event.target.value)} />
		<div className="glyph-picker">
			{matches.map(([name, label]) => <Button variant="tool" size="tool" key={name} type="button" aria-pressed={name === value}
				data-icon-name={name} title={label} onClick={() => choose(name)}>
				<span className="page-glyph"><i data-glyph={name} /></span>{label}
			</Button>)}
		</div>
		{!matches.length && <small>没有匹配的图标</small>}
	</>;
}

/** Keep incomplete spreadsheet edits inside the dialog until all columns have passed validation. */
export function DisplaySettings({ node, save, pages }: { pages: PageSchema[]; node: DesignerNode; save: (props: Record<string, string | boolean>) => void }) {
	const [open, show] = useState(false);
	if (node.componentName === 'Glyph') {
		return <IconPicker value={String(node.props!.name)} choose={name => save({ name })} />;
	}
	return <>
		<ActionButton icon="table" onClick={() => show(true)}>编辑展示数据</ActionButton>
		{open && <DisplayForm pages={pages} node={node} save={save} close={() => show(false)} />}
	</>;
}

/** Mount a fresh draft on every open so cancel and undo never leak previous inputs. */
function DisplayForm({ node, save, close, pages }: {
	pages: PageSchema[];
	node: DesignerNode; save: (props: Record<string, string | boolean>) => void; close: () => void;
}) {
	const [kind, choose] = useState(node.props!.kind as Display);
	const [caption, setCaption] = useState(String(node.props!.caption));
	const [subtitle, setSubtitle] = useState(node.props!.subtitle === true);
	const linked = node.props!.linkedSheet === true;
	const [dataset, setDataset] = useState(String(node.props!.dataset ?? ''));
	const [destination, setDestination] = useState(String(node.props!.destination ?? ''));
	const [text, edit] = useState(String(node.props!.text));
	const [hint, setHint] = useState(String(node.props!.hint));
	return <Dialog expandable title="编辑展示数据" confirm="应用数据" close={close} onConfirm={() => {
		readDisplay(kind, text);
		save({ kind, text, hint, caption, subtitle, dataset, destination });
		close();
	}}>
		<label>展示标题<Input aria-label="展示标题" value={caption} onChange={event => setCaption(event.target.value)} /></label>
		<label>展示形式<NativeSelect aria-label="展示形式" disabled={linked} value={kind} onChange={event => choose(event.target.value as Display)}>
			{Object.entries(displays).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
		</NativeSelect></label>
		{kind === 'table' && <label>搜索提示<Input aria-label="搜索提示" value={hint} onChange={event => setHint(event.target.value)} /></label>}
		{kind === 'table' && <label className="text-action"><Checkbox checked={subtitle} onCheckedChange={isChecked => setSubtitle(isChecked)} />第二列显示为首列副标题</label>}
		{Object.hasOwn(workspaces, kind) && <>
			{linked ? <small>字段和初始记录会同步到配对页面，撤销可同时恢复。</small> :
				<label>本地数据集名称<Input value={dataset} onChange={event => setDataset(event.target.value)} /></label>}
			{kind === 'entry' && <label>保存后前往<NativeSelect value={destination} onChange={event => setDestination(event.target.value)}>
				<option value="">停留在当前页</option>{pages.map(page => <option key={page.meta.id} value={page.meta.id}>{page.meta.name}</option>)}
			</NativeSelect></label>}
			<small>本地改动仅在当前预览中保留。相同数据集需保持列顺序一致。</small>
		</>}
		<p>从表格粘贴，第一行为表头。内容随页面公开，请勿粘贴私密数据。</p>
		<small>{Object.hasOwn(workspaces, kind) ? '日历首列填写 YYYY-MM-DD，分栏看板按首列分组，会话依次为联系人、消息、回复。' : kind === 'feed' ? '依次为分类、标题、内容、时间。左上角填写全部分类按钮名称。'
			: kind === 'table' ? '支持全表搜索。百分数自动显示进度。'
			: (kind === 'ring' || kind === 'horizontal' ? '分类和数值共两列。' : '首列为分类，其余列为数值。') + '多组数据用空行隔开，左上角填写切换名称。'}</small>
		<Textarea aria-label="表格数据" rows={10} wrap="off" value={text} onChange={event => edit(event.target.value)} />
	</Dialog>;
}
