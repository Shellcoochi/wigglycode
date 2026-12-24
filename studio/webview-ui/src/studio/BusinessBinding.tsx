/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import { defaultPage, validateApplication, type Application, type Field, type Table } from '../../../src/application';
import { pastedRows } from '../../../src/displayData';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import { collectionBlock, recordFormButton, text } from '../../../src/site';
import { tableFor } from './RecordFields';
import { nextTablePosition, types } from './Model';
import { ActionButton, Dialog, nextId } from './controls';

const sources = new Set(['records', 'cards', 'pipeline', 'calendar']);
type Source = { page: PageSchema; node: DesignerNode };
type View = 'table' | 'cards' | 'board' | 'chart';
type Props = { app: Application; current?: string; close: () => void; save: (app: Application) => void };

/** Only standalone, top-level lists are eligible. Shared and nested layouts retain their own bindings. */
function candidates(app: Application): Source[] {
	return app.site!.pages.flatMap(page => (page.components[0].children ?? [])
		.filter(node => !node.shared && node.componentName === 'DisplayData' && sources.has(String(node.props!.kind)))
		.map(node => ({ page, node })));
}

/** Replace the local dataset at its original position. Sibling layout, navigation and routes stay intact. */
function bind(page: PageSchema, node: DesignerNode, table: Table, view: View, group: string, create: boolean) {
	const children = page.components[0].children!;
	const collection = collectionBlock(view, table, group);
	collection.id = node.id;
	const heading = text(crypto.randomUUID(), '标题', String(node.props!.caption || page.meta.name),
		{ fontSize: 24, fontWeight: 650, color: '#172132', lineHeight: 1.25 }, 'h2');
	const action = recordFormButton(table);
	if (node.props!.kind === 'entry' || node.props!.addLabel) {
		action.title = String(node.props!.addLabel || page.meta.name);
		action.props!.children = action.title;
	}
	const metric = collectionBlock('metric', table);
	metric.id = crypto.randomUUID();
	const content = [heading, metric];
	if (create) { content.push(action); }
	children.splice(children.indexOf(node), 1, ...content, collection);
}

/** All changes, including the paired entry, are validated before committing a single undo step. */
export function BusinessBinding({ app, current, save, close }: Props) {
	const choices = candidates(app);
	const [index, select] = useState(() => Math.max(0, choices.findIndex(item => item.page.meta.id === current)));
	if (!choices.length) {
		return <Dialog title="绑定业务表" confirm="知道了" onConfirm={close} close={close}>当前没有可转换的独立本地列表、卡片、日历或看板。</Dialog>;
	}
	return <BindingForm key={index} app={app} close={close} save={save} choices={choices} index={index} select={select} />;
}

/** Never infer keys, workflow states or relationships from example cell values. */
function BindingForm({ app, save, close, choices, index, select }: Props & { choices: Source[]; index: number; select: (index: number) => void }) {
	const { page, node } = choices[index];
	const [target, choose] = useState('');
	const [id, identify] = useState(() => nextId('table', app.tables));
	const [name, rename] = useState(page.meta.name);
	const [fields, change] = useState<Field[]>(() => pastedRows(String(node.props!.text))[0].map((label, i) =>
		({ label, id: 'field' + (i + 1), type: 'text', required: false, unique: false })));
	const [removed, setRemoved] = useState<Field[]>([]);
	const [view, setView] = useState<View>('table');
	const [group, setGroup] = useState('');
	const [create, setCreate] = useState(!node.props!.hideAdd);
	const existing = app.tables.find(table => table.id === target);
	const columns = existing ? existing.fields : fields;
	const paired = node.props!.linkedSheet && app.site!.pages.find(item => item.components[0].children?.some(child =>
		child.props?.kind === 'entry' && child.props.linkedSheet && child.props.dataset === node.props!.dataset));
	function patch(field: Field, update: Partial<Field>) {
		change(fields.map(item => item === field ? { ...item, ...update } : item));
	}
	return <Dialog expandable title="绑定业务表" confirm="确认绑定" close={close} onConfirm={() => {
		const next = structuredClone(app);
		const table = existing ?? { id, name, fields, ...nextTablePosition(app.tables) };
		if (!existing) {
			next.tables.push(table);
			const binding = defaultPage(table);
			binding.filters = fields.filter(field => field.type === 'reference' || field.type === 'boolean' || field.unique).map(field => field.id);
			next.pages.push(binding);
		}
		const source = candidates(next)[index];
		bind(source.page, source.node, table, view, group, create);
		if (paired) {
			const entry = next.site!.pages.find(item => item.meta.id === paired.meta.id)!;
			const panel = entry.components[0].children!.find(child => child.props?.kind === 'entry' && child.props.dataset === node.props!.dataset)!;
			bind(entry, panel, table, 'table', '', create || !existing);
		}
		save(validateApplication(next));
		close();
	}}>
		<div className="business-binding">
			<label>本地展示<NativeSelect aria-label="本地展示" value={index} onChange={event => select(Number(event.target.value))}>
				{choices.map(({ page, node }, i) => <option key={i} value={i}>{[page.meta.menuGroup, page.meta.name, node.props!.caption !== page.meta.name && node.props!.caption].filter(Boolean).join(' / ')}</option>)}
			</NativeSelect></label>
			<label>业务来源<NativeSelect aria-label="业务来源" value={target} onChange={event => { choose(event.target.value); setGroup(''); }}>
				<option value="">按表头建表</option>{app.tables.map(table => <option key={table.id} value={table.id}>{table.name}</option>)}
			</NativeSelect></label>
			{!existing && <>
				<label>表名<Input required aria-label="业务表名称" value={name} onChange={event => rename(event.target.value)} /></label>
				<label>表标识<Input required aria-label="业务表标识" value={id} onChange={event => identify(event.target.value)} /></label>
				<table><thead><tr><th>字段名</th><th>标识</th><th>类型或关联目标</th><th>必填</th><th>唯一</th><th /></tr></thead>
					<tbody>{fields.map((field, i) => <tr key={i}>
						<td><Input required aria-label={'字段名称 ' + (i + 1)} value={field.label} onChange={event => patch(field, { label: event.target.value })} /></td>
						<td><Input required aria-label={'字段标识 ' + (i + 1)} value={field.id} onChange={event => patch(field, { id: event.target.value })} /></td>
						<td><NativeSelect aria-label={'类型 · ' + field.label} value={field.reference ? ':' + field.reference : field.type} onChange={event => {
							const value = event.target.value;
							patch(field, value.startsWith(':') ? { type: 'reference', reference: value.slice(1) } : { type: value as Field['type'], reference: undefined });
						}}>
							{Object.entries(types).filter(([key]) => key !== 'reference').map(([key, title]) => <option key={key} value={key}>{title}</option>)}
							{app.tables.map(table => <option key={table.id} value={':' + table.id}>关联 · {table.name}</option>)}
						</NativeSelect></td>
						<td><Checkbox aria-label={'必填 · ' + field.label} checked={field.required} onCheckedChange={isChecked => patch(field, { required: isChecked })} /></td>
						<td><Checkbox aria-label={'唯一 · ' + field.label} checked={field.unique} onCheckedChange={isChecked => patch(field, { unique: isChecked })} /></td>
						<td><ActionButton icon="trash" title={'移除 · ' + field.label} disabled={fields.length === 1} onClick={() => {
							setRemoved([...removed, field]);
							change(fields.filter(item => item !== field));
							if (group === field.id) { setGroup(''); }
						}} /></td>
					</tr>)}</tbody>
				</table>
				<ActionButton icon="add" onClick={() => change([...fields, { id: nextId('field', [...fields, ...removed]), label: '', type: 'text', required: false, unique: false }])}>追加字段</ActionButton>
				{!!removed.length && <ActionButton icon="discard" onClick={() => {
					change([...fields, removed[removed.length - 1]]);
					setRemoved(removed.slice(0, -1));
				}}>恢复到末尾 · {removed[removed.length - 1].label}</ActionButton>}
			</>}
			{existing && <small>复用字段 · {columns.map(field => field.label).join('、')}</small>}
			<label>显示方式<NativeSelect aria-label="业务视图" value={view} onChange={event => setView(event.target.value as View)}>
				<option value="table">数据表格</option><option value="cards">数据卡片</option><option value="board">分组看板</option><option value="chart">分类统计</option>
			</NativeSelect></label>
			{(view === 'board' || view === 'chart') && <label>分组依据<NativeSelect required aria-label="分组依据" value={group} onChange={event => setGroup(event.target.value)}>
				<option value="">选择字段</option>{columns.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
			</NativeSelect></label>}
			<label className="row"><Checkbox checked={create} onCheckedChange={isChecked => setCreate(isChecked)} />显示新增记录按钮</label>
			{paired && <small>同步绑定「{paired.meta.name}」{create || !existing ? '的新增表单与列表' : '为已有记录办理入口'}</small>}
			<small>用实时记录总数和业务视图替换本地展示。原示例行和手填指标不入库，可整体撤销。授权请在权限面板配置。</small>
		</div>
	</Dialog>;
}

/** A standalone create button can open on entry. Never start a form from a repeated card or a shared block. */
export function BusinessLayout({ app, close, save }: Props) {
	const pages = app.site!.pages;
	const [compact, setCompact] = useState(false);
	const [buttons, setButtons] = useState(() => pages.flatMap(page => {
		const entries = page.components[0].children?.filter(node => !node.shared && node.props?.['data-create']) ?? [];
		return entries.length === 1 ? [{ page: page.meta, id: entries[0].id, open: !!entries[0].props!['data-open-on-entry'] }] : [];
	}));
	// Only a workflow's initial state is stable across roles with different transition permissions.
	const [queues, setQueues] = useState(() => pages.flatMap(page => (page.components[0].children ?? []).flatMap(node => {
		if (node.shared || node.props?.['data-view'] !== 'table') { return []; }
		const table = tableFor(app, node.props['data-collection'] as string);
		return table.workflow ? [{ page: page.meta, id: node.id, initial: table.workflow.initial, enabled: !!node.props['data-start-filter'] }] : [];
	})));
	const collections = pages.filter(page => page.components[0].children?.some(node => !node.shared && node.props?.['data-collection']));
	return <Dialog expandable title="业务页布局" confirm="应用布局" close={close} onConfirm={() => {
		const next = structuredClone(app);
		for (const page of next.site!.pages) {
			const button = buttons.find(item => item.page.id === page.meta.id);
			for (const node of page.components[0].children ?? []) {
				if (compact && !node.shared && node.props?.['data-collection']) {
					node.style = { ...node.style, paddingBlock: '8px' };
				}
				const queue = queues.find(item => item.page.id === page.meta.id && item.id === node.id);
				if (queue?.enabled) { node.props!['data-start-filter'] = true; }
				else if (queue) { delete node.props!['data-start-filter']; }
				if (button && button.id === node.id) {
					if (button.open) { node.props!['data-open-on-entry'] = true; }
					else { delete node.props!['data-open-on-entry']; }
				}
			}
		}
		save(validateApplication(next));
		close();
	}}>
		<div className="stack">
			<label><Checkbox checked={compact} onCheckedChange={isChecked => setCompact(isChecked)} />
				压缩 {collections.length} 页独立数据区块的上下内边距至 8 px</label>
			<h4>进入页面时直接打开新增表单</h4>
			<small>仅列出有一个独立新增按钮的页面。没有新增权限时不打开，关闭后仍可通过按钮再次录入。</small>
			{buttons.map(button => <label key={button.page.id}>
				<Checkbox checked={button.open} onCheckedChange={isChecked => setButtons(buttons.map(item =>
					item === button ? { ...item, open: isChecked } : item))} />
				{button.page.name}
			</label>)}
			{!!queues.length && <h4>默认筛选初始状态，可在列表清除筛选</h4>}
			{queues.map(queue => <label key={queue.page.id + '/' + queue.id}>
				<Checkbox checked={queue.enabled} onCheckedChange={isChecked => setQueues(queues.map(item =>
					item === queue ? { ...item, enabled: isChecked } : item))} />
				{queue.page.name} · {queue.initial}
			</label>)}
		</div>
	</Dialog>;
}
