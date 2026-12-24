/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { Textarea } from '../components/ui/textarea';
import { useState } from 'react';
import { pastedRows, workspaces, readDisplay } from '../../../src/displayData';
import { blankSitePage, sitePage } from '../../../src/site';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import type { Application } from '../../../src/application';
import { Dialog } from './controls';

const layouts = { blank: '空白页', records: '列表', cards: '卡片', calendar: '日历', pipeline: '看板', matrix: '开关矩阵', preferences: '设置', conversation: '会话' };
const slots = { main: '侧栏', account: '头像', alerts: '通知', inbox: '消息', appearance: '外观', quick: '快捷新增' };
type Row = { name: string; group: string; layout: keyof typeof layouts; fields: string; entry: string; slot: keyof typeof slots };
const initial: Row = { name: '', group: '', layout: 'blank', fields: '', entry: '', slot: 'main' };

/** Resolve pasted labels against the same choices shown in the visual grid. */
function choice<T extends Record<string, string>>(options: T, label: string, index: number): keyof T {
	const key = Object.keys(options).find(key => options[key] === label);
	if (!key) { throw new Error('第 ' + (index + 1) + ' 行无法识别「' + label + '」，可留空后在表格中选择'); }
	return key;
}

/** Materialize ordinary pages and links once, after the user has reviewed every row. */
function buildPages(rows: Row[], app: Application) {
	const pages: PageSchema[] = [];
	const names = new Set<string>();
	function append(page: PageSchema) {
		const key = JSON.stringify([page.meta.menuSlot, page.meta.menuGroup, page.meta.name]);
		if (names.has(key)) { throw new Error('本次有重复页面 · ' + page.meta.name); }
		names.add(key);
		pages.push(page);
	}
	rows.forEach(({ name, group, fields, entry, layout, slot }, index) => {
		const title = name.trim();
		if (!title) { throw new Error('第 ' + (index + 1) + ' 行缺少页面名称'); }
		const page = blankSitePage(title);
		Object.assign(page.meta, { menuGroup: group.trim(), menuSlot: slot });
		append(page);
		if (layout === 'blank') { return; }
		const columns = fields.split(/[,，、]/).map(field => field.trim());
		if (columns.length < 2 || columns.some(field => !field) || new Set(columns).size !== columns.length) {
			throw new Error(title + ' · 请填写至少两个不同的字段名，用逗号隔开');
		}
		const source = columns.join('\t');
		readDisplay(layout, source);
		const panel: DesignerNode = {
			id: 'sheet', componentName: 'DisplayData', title: workspaces[layout],
			props: { kind: layout, caption: title, text: source, dataset: page.meta.id, hint: '搜索', subtitle: false }
		};
		const children = page.components[0].children!;
		children.push(panel);
		if (entry.trim() && (layout === 'records' || layout === 'cards')) {
			panel.props!.linkedSheet = true;
			const form = sitePage('page_' + crypto.randomUUID(), entry.trim(), [{
				...panel, title: workspaces.entry,
				props: { ...panel.props, kind: 'entry', caption: entry.trim(), destination: page.meta.id }
			}]);
			form.meta.menuSlot = 'quick';
			form.components[0].style = { padding: 24 };
			append(form);
			children.unshift({
				id: 'open', title: entry.trim(), componentName: 'Button',
				props: { children: entry.trim(), 'data-page': form.meta.id },
				style: { width: 'fit-content', backgroundColor: 'var(--site-accent)', color: '#ffffff', padding: '10px 16px' }
			});
		}
	});
	const site = app.site ?? { pages: [], accent: '#2563eb', footer: '' };
	return { ...site, header: { brand: app.name, ...site.header, sidebar: true }, pages: [...site.pages, ...pages] };
}

/** Editing individual cells and pasting a spreadsheet share the same draft and a single undo boundary. */
export function PageBatch({ app, close, save }: { app: Application; close: () => void; save: (site: NonNullable<Application['site']>) => void }) {
	const [rows, set] = useState<Row[]>([initial]);
	const [error, warn] = useState('');
	function patch(index: number, values: Partial<Row>) {
		set(rows.map((row, i) => i === index ? { ...row, ...values } : row));
	}
	const count = rows.length + rows.filter(row => ['records', 'cards'].includes(row.layout) && row.entry.trim()).length;
	return <Dialog expandable title="成组建页" confirm={'创建 ' + count + ' 页'} disabled={!rows.length || !!error} close={close} onConfirm={() => save(buildPages(rows, app))}>
		<p>逐行填写，或粘贴表格的多行内容。列表和卡片可同时创建关联的录入页，自动加入快捷新增。</p>
		<Textarea rows={2} placeholder="按下方列顺序粘贴，不含表头。也可以只粘贴一列页面名称。" aria-label="粘贴页面清单"
			onChange={event => {
				warn('');
				try {
					const input = pastedRows(event.target.value);
					if (!input.length) { return; }
					const batch = input.map((cells, index) => {
						if (cells.length > 6) { throw new Error('第 ' + (index + 1) + ' 行超过六列'); }
						const [name, group = '', layout, fields = '', entry = '', slot] = cells.map(value => value.trim());
						return { name, group, layout: choice(layouts, layout || layouts.blank, index), fields, entry, slot: choice(slots, slot || slots.main, index) };
					});
					set(batch);
				} catch (error) { warn(error.message); }
			}} />
		{error && <small role="alert">{error}</small>}
		<div className="batch-pages">
			<div><b>页面名称</b><b>分组</b><b>布局</b><b>字段（逗号分隔）</b><b>关联录入页</b><b>入口</b></div>
			{rows.map((row, i) => <div key={i}>
				<Input aria-label="页面名称" value={row.name} onChange={event => patch(i, { name: event.target.value })} />
				<Input aria-label="分组" list="batch-groups" value={row.group} onChange={event => patch(i, { group: event.target.value })} />
				<NativeSelect aria-label="布局" value={row.layout} onChange={event => patch(i, { layout: event.target.value as Row['layout'] })}>
					{Object.entries(layouts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
				</NativeSelect>
				<Input aria-label="字段" placeholder="名称，状态" disabled={row.layout === 'blank'} value={row.fields} onChange={event => patch(i, { fields: event.target.value })} />
				<Input aria-label="关联录入页" disabled={!['records', 'cards'].includes(row.layout)} value={row.entry} onChange={event => patch(i, { entry: event.target.value })} />
				<NativeSelect aria-label="入口" value={row.slot} onChange={event => patch(i, { slot: event.target.value as Row['slot'] })}>
					{Object.entries(slots).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
				</NativeSelect>
				<Button variant="tool" size="tool" type="button" title="移除此行" onClick={() => set(rows.filter((_, j) => i !== j))}>×</Button>
			</div>)}
		</div>
		<datalist id="batch-groups">{[...new Set([...(app.site?.pages.map(page => page.meta.menuGroup) ?? []), ...rows.map(row => row.group)])].filter(Boolean).map(name => <option key={name} value={name} />)}</datalist>
		<Button variant="tool" size="tool" type="button" onClick={() => set([...rows, { ...initial, group: rows.at(-1)?.group ?? '' }])}>＋ 添加一行</Button>
		<small>开启共享侧栏。日历首列为日期，次列为事件。会话需联系人、消息和回复三列。本地数据仅在当前预览内保留。</small>
		{app.access && <small>新页面需在角色权限中授权。</small>}
	</Dialog>;
}
