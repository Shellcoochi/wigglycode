/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ComponentProps } from 'react';
import { renderDisplay, type Application, type Field, type Table } from '../../../src/application';
import { TextInput } from '../components/web-designer/material/text-input/text-input';

export type Value = string | number | boolean | null;
export type Row = Record<string, Value> & { id: number; createdAt: string };
export type Choices = Record<string, Row[]>;

export const pageFor = (app: Application, table: Table) => app.pages.find(page => page.tableId === table.id)!;
export const tableFor = (app: Application, id: string) => app.tables.find(table => table.id === id)!;
export const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

/** Matching IDs let synthetic foreign keys resolve without recursive lookups. */
export function sample(table: Table): Row {
	const row: Row = { id: 1, createdAt: '2026-01-01T10:00:00.000Z' };
	for (const field of table.fields) {
		row[field.id] = { text: field.label + '示例', datetime: row.createdAt, number: 123, boolean: true, reference: 1 }[field.type];
	}
	if (table.workflow) { row[table.workflow.fieldId] = table.workflow.initial; }
	return row;
}

/** The storefront illustration and these products belong to the canvas, never the generated database. */
export function sampleRows(table: Table): Row[] {
	if (!table.catalog) { return [sample(table)]; }
	const { nameField, priceField, stockField } = table.catalog;
	const products = [
		{ name: '搪瓷咖啡杯', price: 39, stock: 12, category: '餐具', description: '轻巧的卷边杯口，配一枚好握的宽把手。' },
		{ name: '不锈钢保温壶', price: 119, stock: 6, category: '水具', description: '双层真空壶身，壶盖也是一只随行杯。' },
		{ name: '暖光营灯', price: 89, stock: 8, category: '照明', description: '提手可挂可拎，旋钮调节灯光明暗。' }
	];
	return products.map(({ name, price, stock, category, description }, index) => {
		const row = sample(table);
		row.id = index + 1;
		for (const field of table.fields) {
			if (field.type === 'text' && field.id === 'category') { row[field.id] = category; }
			if (field.type === 'text' && field.id === 'description') { row[field.id] = description; }
		}
		return { ...row, [nameField]: name, [priceField]: price, [stockField]: stock };
	});
}

export function fieldFor(table: Table, id: string): Field {
	if (id === 'createdAt' || id === 'id') {
		return { id, type: id === 'id' ? 'number' : 'datetime', label: id === 'id' ? 'ID' : '创建时间', required: true, unique: false };
	}
	return table.fields.find(field => field.id === id)!;
}

/** The same expression identifies a row in the list, foreign-key picker and linked records. */
export function caption(app: Application, table: Table, row: Row) {
	const { display } = pageFor(app, table);
	if (display) { return renderDisplay(display, row); }
	const text = table.fields.find(field => field.type === 'text' && row[field.id]);
	return text ? String(row[text.id]) : '#' + row.id;
}

export function valueOf(app: Application, table: Table, field: Field, row: Row, choices: Choices) {
	const value = row[field.id];
	if (value === null || value === '') { return <span className="muted">—</span>; }
	if (field.reference) {
		const linked = choices[field.reference].find(record => record.id === value);
		return linked ? caption(app, tableFor(app, field.reference), linked) : '#' + value;
	}
	if (field.id === table.activeFieldId) {
		return <span className={value ? 'status active' : 'status'}>{value ? '启用中' : '已停用'}</span>;
	}
	if (field.id === table.workflow?.fieldId) {
		return <span className="status workflow">{value}</span>;
	}
	if (typeof value === 'boolean') { return value ? '是' : '否'; }
	if (field.type === 'datetime') { return dateFormat.format(new Date(String(value))); }
	return value;
}

interface InputSpec {
	app: Application;
	table: Table;
	field: Field;
	choices: Choices;
	filter?: boolean;
	initial?: Value;
	props?: ComponentProps<typeof TextInput> & { 'data-renderer-id'?: string; multiline?: boolean };
}

/** A datetime-local control cannot display a timezone suffix. Keep the server's instant across an unchanged edit. */
function localDateTime(value: string) {
	const date = new Date(value);
	return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
}

export function FieldInput({ app, table, field, choices, initial, filter, props }: InputSpec) {
	const required = field.required && !filter;
	const label = field.id === table.activeFieldId ? '状态' : field.label;
	const name = field.id;
	const value = String(initial ?? '');
	const common = { name, required, 'aria-label': label, style: props?.style, className: props?.className,
		'data-renderer-id': props?.['data-renderer-id'], 'data-field': field.id };
	if (field.type === 'reference' || field.type === 'boolean') {
		const related = field.reference && tableFor(app, field.reference);
		const active = field.id === table.activeFieldId;
		return <select {...common} defaultValue={value}>
			<option value="">{filter ? '全部' : '请选择'}{label}</option>
			{related ? choices[related.id].map(row => {
				const disabled = related.activeFieldId && !row[related.activeFieldId];
				return <option key={row.id} value={row.id}>{caption(app, related, row)}{disabled && '（已停用）'}</option>;
			}) : <>
				<option value="true">{active ? '启用中' : '是'}</option>
				<option value="false">{active ? '已停用' : '否'}</option>
			</>}
		</select>;
	}
	const type = field.type === 'number' ? 'number' : field.type === 'datetime' ? 'datetime-local' : 'text';
	const initialText = type === 'datetime-local' && value ? localDateTime(value) : value;
	const defaultValue = initial === undefined ? props?.value : initialText;
	const placeholder = props?.placeholder ?? (filter ? label : '请输入' + label);
	// The form binding opts into paragraph editing. A list filter stays a single line.
	if (props?.multiline) {
		return <textarea {...common} rows={8} defaultValue={defaultValue} placeholder={placeholder}
			maxLength={props.maxLength} disabled={props.disabled} readOnly={props.readOnly} />;
	}
	const price = !filter && table.catalog?.priceField === field.id;
	const stock = !filter && table.catalog?.stockField === field.id;
	return <TextInput {...props} {...common} type={type} step={price ? 0.01 : stock ? 1 : type !== 'text' ? 'any' : undefined}
		min={price ? 0.01 : stock ? 0 : props?.min}
		value={undefined} defaultValue={defaultValue} placeholder={placeholder} />;
}
