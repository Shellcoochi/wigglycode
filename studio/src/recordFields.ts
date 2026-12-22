/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Field, Table } from './application';

/** Resolve the same readable fields for the design, preview and exported application. */
export function fieldFor(table: Table, id: string): Field {
	if (id === 'createdAt' || id === 'id') {
		return { id, type: id === 'id' ? 'number' : 'datetime', label: id === 'id' ? 'ID' : '创建时间', required: true, unique: false };
	}
	const field = table.fields.find(item => item.id === id);
	if (!field) {
		throw new Error('数据表「' + table.name + '」中没有字段 ' + id);
	}
	return field;
}
