/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application, Table } from './application';
import { autofillFields } from './formEvents';
import { identifier } from './pageModel';

/** File contents, paths and user credentials never enter the design. */
export const fileSources = z.array(z.object({
	id: identifier,
	name: z.string().trim().min(1, '请填写来源名称'),
	format: z.enum(['csv', 'json']),
	key: identifier,
	mappings: z.array(z.object({
		column: z.string().trim().min(1, '请填写来源列名'), field: identifier
	}).strict()).min(1, '请映射来源列')
}).strict()).min(1, '请至少添加一个数据源');

export type SyncSource = z.infer<typeof fileSources>[number];

/** The synchronization key must identify at most one row in the target table. */
export function importFields(table: Table) {
	const derived = autofillFields(table);
	const fields = table.fields.filter(field => field.id !== table.activeFieldId && !derived.has(field.id));
	const keys = fields.filter(field => field.unique && (field.type === 'text' || field.type === 'number'));
	return { fields, keys };
}

/** Require a complete insert mapping and at least one member who may use it. */
export function validateSources(app: Application, table: Table, pageId: string) {
	if (!table.sources) { return; }
	if (!app.access || table.workflow || table.catalog || table.publication) {
		throw new Error('文件同步需要开启权限，且仅适用于普通数据表');
	}
	const { fields, keys } = importFields(table);
	const ids = new Set<string>();
	for (const source of table.sources) {
		const prefix = table.name + ' · ' + source.name + ' · ';
		if (ids.has(source.id)) { throw new Error(prefix + '来源标识重复'); }
		ids.add(source.id);
		const targets = new Set(source.mappings.map(pair => pair.field));
		if (targets.size !== source.mappings.length || new Set(source.mappings.map(pair => pair.column)).size !== targets.size) {
			throw new Error(prefix + '来源列或目标字段重复');
		}
		if (!keys.some(key => key.id === source.key) || !targets.has(source.key)) {
			throw new Error(prefix + '请映射一个唯一的文本或数字字段作为匹配键');
		}
		for (const id of targets) {
			if (!fields.some(field => field.id === id)) { throw new Error(prefix + '字段不可同步 · ' + id); }
		}
		for (const field of fields) {
			if (field.required && !targets.has(field.id)) { throw new Error(prefix + '请映射必填字段 · ' + field.label); }
		}
		// A configured source can remain dormant while all operators have sync turned off.
		const operator = app.access.roles.some(role => role.grants.some(grant => grant.pageId === pageId &&
			grant.actions.includes('open') && grant.actions.includes('create') && grant.actions.includes('update') &&
			source.mappings.every(({ field }) => (!grant.readFields || grant.readFields.includes(field)) &&
				(!grant.writeFields || grant.writeFields.includes(field)))));
		if (!operator) { throw new Error(prefix + '请为一个角色开放管理页、新增、编辑和全部映射字段的读写权限'); }
	}
}
