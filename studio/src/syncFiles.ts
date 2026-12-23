/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Field, Table } from './application';
import type { SyncSource } from './dataSync';
import { fieldFor } from './recordFields';

type Scalar = string | number | boolean | null;
type InputRow = Record<string, Scalar>;
export interface SyncRequest {
	requestId: string;
	sourceId: string;
	rows: InputRow[];
	retryOf?: number;
}

export interface SyncRun {
	id: number;
	sourceId: string;
	createdAt: string;
	inserted: number;
	updated: number;
	unchanged: number;
	total: number;
	retryOf?: number;
	failure?: { row: number; message: string };
}

/** Read CSV with a header, quoted newlines and escaped quotes. Reject broken delimiters
 * before a shifted column can be mistaken for another mapped value. */
function csvRows(text: string): InputRow[] {
	const rows: InputRow[] = [];
	let header: string[] | undefined;
	let offset = 0;
	while (offset < text.length) {
		const cells: string[] = [];
		for (;;) {
			let cell = '';
			if (text[offset] === '"') {
				offset++;
				for (;;) {
					const end = text.indexOf('"', offset);
					if (end < 0) { throw new Error('CSV 引号未闭合'); }
					cell += text.slice(offset, end);
					offset = end + 1;
					if (text[offset] !== '"') { break; }
					cell += '"';
					offset++;
				}
				if (offset < text.length && !',\r\n'.includes(text[offset])) { throw new Error('CSV 引号后需要分隔符'); }
			} else {
				const start = offset;
				while (offset < text.length && !',\r\n'.includes(text[offset])) {
					if (text[offset] === '"') { throw new Error('包含引号的 CSV 内容须用双引号包裹'); }
					offset++;
				}
				cell = text.slice(start, offset);
			}
			cells.push(cell);
			if (text[offset] !== ',') { break; }
			offset++;
		}
		if (text[offset] === '\r') { offset++; }
		if (text[offset] === '\n') { offset++; }
		if (cells.length === 1 && !cells[0]) { continue; }
		if (!header) {
			header = cells.map(item => item.trim());
			if (header.some(key => !key) || new Set(header).size !== header.length) { throw new Error('CSV 表头不能留空或重复'); }
			continue;
		}
		if (cells.length !== header.length) { throw new Error('第 ' + (rows.length + 1) + ' 条的列数与表头不一致'); }
		rows.push(Object.fromEntries(header.map((key, i) => [key, cells[i]])));
		if (rows.length > 1000) { throw new Error('请拆分成每批最多 1000 条'); }
	}
	return rows;
}

/** Read a local sample. Neither the designer nor the runtime sends ignored columns to the server. */
export function readSource(format: SyncSource['format'], input: string): InputRow[] {
	const text = input.replace(/^\uFEFF/, '');
	let rows: InputRow[];
	if (format === 'csv') { rows = csvRows(text); }
	else {
		try { rows = JSON.parse(text); }
		catch { throw new Error('JSON 格式错误，请使用对象数组'); }
	}
	if (!Array.isArray(rows) || !rows.length || rows.length > 1000 || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
		throw new Error('需要 1 至 1000 条数据，JSON 文件须为对象数组');
	}
	return rows;
}

/** Retain text exactly, especially leading zeros. Only CSV requires scalar type conversion. */
function cellValue(value: Scalar, field: Field, csv: boolean) {
	if (value === null || value === '') { return null; }
	if (field.type === 'text') {
		if (typeof value === 'string') { return value; }
	} else if (field.type === 'datetime') {
		// Apply the runtime's ISO contract before preview records reach Intl.DateTimeFormat.
		if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)?$/.test(value)
			&& Number.isFinite(Date.parse(value))) {
			const day = value.slice(0, 10);
			if (new Date(day).toISOString().startsWith(day)) { return value; }
		}
	} else if (field.type === 'boolean') {
		if (typeof value === 'boolean') { return value; }
		if (csv && (value === 'true' || value === 'false')) { return value === 'true'; }
	} else {
		const number = csv && typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) ? Number(value) : value;
		if (typeof number === 'number' && Number.isFinite(number) &&
			(field.type !== 'reference' || (Number.isSafeInteger(number) && number > 0))) { return number; }
	}
	throw new Error('字段类型不符 · ' + field.label);
}

/** Keep original column labels in the payload, so the server can enforce its own mapping. */
export function projectSource(table: Table, source: SyncSource, rows: InputRow[]): InputRow[] {
	const keys = new Set<Scalar>();
	return rows.map((row, index) => {
		try {
			return Object.fromEntries(source.mappings.map(({ column, field }) => {
				if (!Object.hasOwn(row, column)) { throw new Error('缺少来源列 · ' + column); }
				const target = fieldFor(table, field);
				const value = cellValue(row[column], target, source.format === 'csv');
				if ((target.required || field === source.key) && (value === null || typeof value === 'string' && !value.trim())) {
					throw new Error('缺少必填值 · ' + target.label);
				}
				if (field === source.key) {
					if (keys.has(value)) { throw new Error('匹配键重复 · ' + target.label); }
					keys.add(value);
				}
				return [column, value];
			}));
		} catch (error) {
			throw new Error('第 ' + (index + 1) + ' 条 · ' + error.message);
		}
	});
}

/** Use the same source labels, types and key across samples so two sources demonstrate an update. */
export function sourceExample(table: Table, source: SyncSource) {
	const sample = Object.fromEntries(source.mappings.map(({ column, field }) => {
		const target = fieldFor(table, field);
		const text = field === source.key ? 'A001' : target.label + ' · ' + source.name;
		const value = { text, boolean: true, datetime: '2027-03-01T09:00', number: 1, reference: 1 }[target.type];
		return [column, value];
	}));
	if (source.format === 'json') { return JSON.stringify([sample], null, 2); }
	const quote = (value: Scalar) => '"' + String(value).replaceAll('"', '""') + '"';
	return [Object.keys(sample), Object.values(sample)].map(row => row.map(quote).join(',')).join('\n');
}
