/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { Textarea } from '../components/ui/textarea';
import { useState } from 'react';
import { validateApplication, type Application } from '../../../src/application';
import { icons, displays, workspaces, readDisplay, readMetrics, type Display } from '../../../src/displayData';
import type { DesignerNode } from '../../../src/pageModel';
import { MetricTiles } from '../DisplayData';
import { Dialog } from './controls';

/** Skip shared instances whose content must be maintained at the component source. */
function panels(nodes: DesignerNode[]): DesignerNode[] {
	return nodes.flatMap(node => node.shared ? [] : node.componentName === 'DisplayData' ? [node] : panels(node.children ?? []));
}

/** Drafts survive filtering. Only the data grid is shared by a linked list and its entry form. */
export function PageContents({ app, save, close }: { app: Application; save: (next: Application) => void; close: () => void }) {
	const [draft] = useState(() => structuredClone(app));
	const [entries] = useState(() => draft.site!.pages.flatMap(page => panels(page.components).map(node => ({ page, node }))));
	const [query, search] = useState('');
	const [, refresh] = useState(0);
	const quick = draft.site!.pages.filter(page => page.meta.menuSlot === 'quick' && !page.meta.hideNavigation);
	const matches = entries.filter(({ page }) => [page.meta.menuGroup, page.meta.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
	return <Dialog expandable title="逐页编辑" close={close} confirm="应用全部修改" onConfirm={() => {
		for (const { page, node } of entries) {
			const { kind, text, metrics } = node.props!;
			try {
				readDisplay(kind as Display, String(text));
				readMetrics(String(metrics ?? ''));
			} catch (error) { throw new Error(page.meta.name + ' · ' + error.message); }
		}
		save(validateApplication(draft));
		close();
	}}>
		<div className="contents-search">
			<Input type="search" aria-label="筛选展示组件" placeholder="输入分组或页面名称" value={query} onChange={event => search(event.target.value)} />
			<small>共 {matches.length} 个展示组件 · 切换搜索保留修改，配对页面同步表格</small>
		</div>
		{matches.map(({ page, node }) => {
			const props = node.props!;
			const name = page.meta.name;
			const text = String(props.text);
			const kind = props.kind as Display;
			const metrics = String(props.metrics ?? '');
			const facets = String(props.facets ?? '').split('\t').filter(Boolean);
			function change(key: string, value: string | boolean) {
				props[key] = value;
				if (key === 'text' && props.linkedSheet) {
					for (const item of entries) {
						const peer = item.node.props!;
						if (peer.linkedSheet && peer.dataset === props.dataset) { peer.text = value; }
					}
				}
				refresh(version => version + 1);
			}
			let issue = '';
			try { readMetrics(metrics); readDisplay(kind, text); } catch (error) { issue = error.message; }
			return <section className="contents-row" key={page.meta.id + '/' + node.id}>
				<strong>{[page.meta.menuGroup, name].filter(Boolean).join(' / ')} · {displays[kind]}</strong>
				{draft.site!.header?.sidebar && quick.length > 0 && <>
					<label className="row"><Checkbox aria-label={'快捷区 · ' + name} checked={props.shortcuts === true} onCheckedChange={isChecked => change('shortcuts', isChecked)} />显示全站快捷新增区</label>
					{props.shortcuts && quick.map(({ meta }) => <div key={meta.id} className="shortcut-settings">
						<strong>{meta.name}</strong>
						<NativeSelect aria-label={'快捷图标 · ' + meta.name} value={meta.menuIcon ?? ''} onChange={event => {
							meta.menuIcon = event.target.value || undefined;
							refresh(version => version + 1);
						}}>
							<option value="">默认</option>{Object.entries(icons).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
						</NativeSelect>
						<Input placeholder="全站快捷入口说明" aria-label={'快捷说明 · ' + meta.name} value={meta.quickNote ?? ''} onChange={event => {
							meta.quickNote = event.target.value;
							refresh(version => version + 1);
						}} />
					</div>)}
				</>}
				{!props.linkedSheet && Object.hasOwn(workspaces, kind) && <label>展示形式
					<NativeSelect aria-label={'布局 · ' + name} value={kind} onChange={event => change('kind', event.target.value)}>
						{Object.entries(workspaces).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
					</NativeSelect>
				</label>}
				{kind === 'matrix' && <small>首列填写项目，其余列用 1 开启、0 关闭。仅改变本地展示数据，不授予实际权限。</small>}
				{(kind === 'cards' || kind === 'records') && <label className="row"><Checkbox aria-label={'只读 · ' + name} checked={props.viewOnly === true}
					onCheckedChange={isChecked => change('viewOnly', isChecked)} />仅查看和导出</label>}
				{(kind === 'cards' || kind === 'records') && <label className="row"><Checkbox aria-label={'视图切换 · ' + name} checked={props.switchView === true}
					onCheckedChange={isChecked => change('switchView', isChecked)} />允许卡片和列表切换</label>}
				<label>说明<Input aria-label={'说明 · ' + name} value={String(props.description ?? '')} onChange={event => change('description', event.target.value)} /></label>
				<label>指标快照 · 名称、数值、说明（可选），用制表符分隔<Textarea aria-label={'指标 · ' + name} rows={3} value={metrics} onChange={event => change('metrics', event.target.value)} /></label>
				{!issue && metrics && <MetricTiles text={metrics} />}
				<label>首行为字段 · 可直接粘贴表格<Textarea aria-label={'表格 · ' + name} rows={4} wrap="off" value={text} onChange={event => change('text', event.target.value)} /></label>
				{issue && <small role="alert" className="issue">{issue}</small>}
				{Object.hasOwn(workspaces, kind) && kind !== 'entry' && kind !== 'preferences' && kind !== 'matrix' && <div className="row">
					{!props.viewOnly && <label><Checkbox checked={!props.hideAdd} onCheckedChange={isChecked => change('hideAdd', !isChecked)} />显示新增</label>}
					{!props.viewOnly && !props.hideAdd && <Input aria-label={'新增按钮 · ' + name} placeholder="Add" value={String(props.addLabel ?? '')} onChange={event => change('addLabel', event.target.value)} />}
					筛选列
					{text.split('\n')[0].split('\t').map((field, i) => <label key={i}><Checkbox aria-label={name + ' · ' + field} checked={facets.includes(field)}
						onCheckedChange={isChecked => change('facets', (isChecked ? facets.concat(field) : facets.filter(item => item !== field)).join('\t'))} />{field}</label>)}
				</div>}
			</section>;
		})}
	</Dialog>;
}
