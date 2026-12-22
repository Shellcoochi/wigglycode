/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import type { Application, Table } from '../../../src/application';
import { fieldFor } from '../../../src/recordFields';
import { Dialog, Icon } from './controls';
import { pageFor } from './RecordFields';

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
	return { table, fields: pageFor(app, table).columns };
}

/** Field selection is a draft until the containing dialog commits it as a single edit. */
export function CardFields({ source, change }: { source: CardSource; change: (source: CardSource) => void }) {
	const { table, fields } = source;
	return <fieldset className="card-fields">
		<legend>显示字段 · 已选 {fields.length} 项</legend>
		<div>{cardFields(table).map(field => <label key={field.id}>
			<input type="checkbox" checked={fields.includes(field.id)} onChange={event => change({
				table, fields: event.target.checked ? [...fields, field.id] : fields.filter(id => id !== field.id)
			})} />
			<span>{field.label}</span>
		</label>)}</div>
		<small>这里仅设置卡片显示内容。拥有表查看权限的用户仍能查看完整记录。</small>
	</fieldset>;
}

/** Switching the source replaces a whole item design. Keep that change out of the live page until confirmed. */
export function CardDialog({ app, current, close, save }: {
	app: Application;
	current?: Table;
	close: () => void;
	save: (source: CardSource) => void;
}) {
	const [source, change] = useState(() => initialCards(app, current ?? app.tables[0]));
	const { table, fields } = source;
	return <Dialog title={current ? '重新生成卡片' : '插入数据卡片'} close={close}
		confirm={current ? '替换卡片内容' : '插入卡片'} disabled={!fields.length} danger={!!current}
		onConfirm={() => save(source)}>
		<label>数据来源<select value={table.id} onChange={event => change(initialCards(app, app.tables[event.target.selectedIndex]))}>
			{app.tables.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
		</select></label>
		<CardFields source={source} change={change} />
		{current
			? <p className="issue">这会替换当前列表中每一项的排版、字段和按钮。原始记录和其他列表保持不变。</p>
			: <small>每条记录生成一张卡片。插入后可直接调整其中的内容和排版。</small>}
	</Dialog>;
}

/** The structure tree stays usable for records with many fields, including fields absent from the initial view. */
export function FieldPicker({ table, insert }: { table: Table; insert: (id: string) => void }) {
	return <label className="card-field-picker">
		<Icon name="add" />
		<select aria-label="添加字段到卡片" value="" onChange={event => insert(event.target.value)}>
			<option value="" disabled>添加字段</option>
			{cardFields(table).map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</select>
	</label>;
}
