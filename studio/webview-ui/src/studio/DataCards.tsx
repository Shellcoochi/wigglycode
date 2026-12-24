/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import { displayFields, type Application, type Table } from '../../../src/application';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import { fieldFor } from '../../../src/recordFields';
import { cardBindings, changeCardSource } from '../../../src/site';
import { ActionButton, Dialog, Icon } from './controls';
import { pageFor, tableFor } from './RecordFields';

/** System fields are opt-in, just like the table's own fields. */
export function cardFields(table: Table) {
	return [...table.fields, fieldFor(table, 'id'), fieldFor(table, 'createdAt')];
}

export interface CardSource {
	table: Table;
	fields: string[];
}

/** Seed a new design from the existing view once. Subsequent edits belong to the card. */
export function initialCards(app: Application, table: Table): CardSource {
	const { display, columns } = pageFor(app, table);
	// List headings may use fields absent from the remaining columns, e.g. an article title.
	return { table, fields: [...new Set([...displayFields(display), ...columns])] };
}

/** Field selection is a draft until the containing dialog commits it as a single edit. */
export function CardFields({ source, change }: { source: CardSource; change: (source: CardSource) => void }) {
	const { table, fields } = source;
	return <fieldset className="card-fields">
		<legend>显示字段 · 已选 {fields.length} 项</legend>
		<div>{cardFields(table).map(field => <label key={field.id}>
			<Checkbox checked={fields.includes(field.id)} onCheckedChange={isChecked => change({
				table, fields: isChecked ? [...fields, field.id] : fields.filter(id => id !== field.id)
			})} />
			<span>{field.label}</span>
		</label>)}</div>
		<small>这里选择卡片展示的字段。成员能在卡片和详情中看到哪些字段，由角色权限决定。</small>
	</fieldset>;
}

/** Regeneration replaces the whole item design. Keep that change out of the live page until confirmed. */
export function CardDialog({ app, current, close, save }: {
	app: Application;
	current?: Table;
	close: () => void;
	save: (source: CardSource) => void;
}) {
	const [source, change] = useState(() => initialCards(app, current ?? app.tables[0]));
	const { table, fields } = source;
	return <Dialog expandable title={current ? '重新生成卡片' : '插入数据卡片'} close={close}
		confirm={current ? '替换卡片内容' : '插入卡片'} disabled={!fields.length} danger={!!current}
		onConfirm={() => save(source)}>
		<label>数据来源<NativeSelect value={table.id} onChange={event => change(initialCards(app, app.tables[event.target.selectedIndex]))}>
			{app.tables.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
		</NativeSelect></label>
		<CardFields source={source} change={change} />
		{current
			? <p className="issue">这会替换当前列表中每一项的排版、字段和按钮。原始记录和其他列表保持不变。</p>
			: <small>每条记录生成一张卡片。插入后可直接调整其中的内容和排版。</small>}
	</Dialog>;
}

/** Keep selections local to this dialog. A new table always requires fresh choices, even for matching field IDs. */
export function ChangeCardSource({ app, page, node, commit }: {
	app: Application; page: PageSchema; node: DesignerNode; commit: (page: PageSchema) => void;
}) {
	const [draft, setDraft] = useState<{ targetId?: string; mapping: Map<string, string> }>();
	const choices = node.props?.['data-view'] === 'shop' ? app.tables.filter(table => table.catalog) : app.tables;
	if (choices.length < 2) { return null; }
	const source = tableFor(app, String(node.props!['data-collection']));
	const target = draft?.targetId && tableFor(app, draft.targetId);
	const bindings = target ? cardBindings(node, source) : [];
	const fields = target ? cardFields(target) : [];
	const close = () => setDraft(undefined);
	return <>
		<ActionButton icon="database" onClick={() => setDraft({ mapping: new Map() })}>更换来源</ActionButton>
		{draft && <Dialog title="更换数据来源" confirm="确认更换" close={close}
			disabled={!target || bindings.some(item => !draft.mapping.has(item.node.id))}
			onConfirm={() => {
				if (!target) { return; }
				commit(changeCardSource(page, node.id, source, target, draft.mapping));
				close();
			}}>
			<label>将「{source.name}」更换为<NativeSelect required value={draft.targetId ?? ''}
				onChange={event => setDraft({ targetId: event.target.value, mapping: new Map() })}>
				<option value="" disabled>选择新表</option>
				{choices.filter(table => table.id !== source.id).map(table =>
					<option key={table.id} value={table.id}>{table.name} · {table.id}</option>)}
			</NativeSelect></label>
			<small>保留原排版。详情入口将打开新表中的当前记录，查看权限由新表决定。</small>
			{bindings.length > 0 && <strong>字段映射 · 已选 {draft.mapping.size} / {bindings.length}</strong>}
			{bindings.map(({ node: item, field, path }, index) => <label key={item.id}>
				{index + 1}. {[...path, item.title || field.label].join(' / ')}{item.title && item.title !== field.label && '（' + field.label + '）'}
				<NativeSelect required value={draft.mapping.get(item.id) ?? ''} onChange={event => setDraft({
					...draft, mapping: new Map(draft.mapping).set(item.id, event.target.value)
				})}>
					<option value="" disabled>选择新字段</option>
					{fields.map(option => <option key={option.id} value={option.id}>{option.label} · {option.id}</option>)}
				</NativeSelect>
			</label>)}
		</Dialog>}
	</>;
}

/** The structure tree stays usable for records with many fields, including fields absent from the initial view. */
export function FieldPicker({ table, insert }: { table: Table; insert: (id: string) => void }) {
	return <label className="card-field-picker">
		<Icon name="add" />
		<NativeSelect aria-label="添加字段到卡片" value="" onChange={event => insert(event.target.value)}>
			<option value="" disabled>添加字段</option>
			{cardFields(table).map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</NativeSelect>
	</label>;
}
