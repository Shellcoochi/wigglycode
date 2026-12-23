/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application, Field, Table } from './application';
import { identifier } from './pageModel';

const mapping = z.object({ source: identifier, target: identifier }).strict();
const comparison = z.object({
	field: identifier, operator: z.enum(['lte', 'gte', 'eq']), source: identifier,
	message: z.string().trim().min(1, '请填写校验失败时的提示')
}).strict();
const lookup = z.object({
	field: identifier, tableId: identifier, match: identifier, assign: z.array(mapping), checks: z.array(comparison)
}).strict();

/** Data events have a fixed order. The success branch runs only after a committed write. */
export const formSchema = z.object({
	lookups: z.array(lookup),
	success: z.object({ action: z.enum(['close', 'detail', 'again']), message: z.string().trim().optional() }).strict().optional()
}).strict();
export type FormLookup = z.infer<typeof lookup>;

/** A derived value is visible on the form, but never accepted from the client. */
export function autofillFields(table: Table): Set<string> {
	return new Set(table.form?.lookups.flatMap(rule => rule.assign.map(item => item.target)));
}

/** Inputs and output controls involved in a rule must stay in the document together. */
export function formDependencies(table: Table): Set<string> {
	const fields = autofillFields(table);
	for (const rule of table.form?.lookups ?? []) {
		fields.add(rule.field);
		for (const check of rule.checks) { fields.add(check.field); }
	}
	return fields;
}

/** References use a stable record ID. Text and numbers must match an explicit unique column. */
export function lookupMatches(field: Field, source: Table): string[] {
	if (field.type === 'reference') { return field.reference === source.id ? ['id'] : []; }
	if (field.type !== 'text' && field.type !== 'number') { return []; }
	return source.fields.filter(candidate => candidate.unique && !candidate.organizationUnique && candidate.type === field.type).map(candidate => candidate.id);
}

/** Keep the editor and the importer on the same set of comparable field types. */
export function compatibleFields(field: Field, source: Table): Field[] {
	return source.fields.filter(item => item.type === field.type && item.type !== 'reference');
}

/** Validate the entire rule graph before a partially configured form can be saved or published. */
export function validateFormEvents(app: Application, table: Table, bound: string[], pageId: (id: string) => string) {
	if (!table.form) { return; }
	const targets = autofillFields(table);
	const destinations = new Set<string>();
	const at = table.name + ' · 表单事件 · ';
	function fieldOf(owner: Table, id: string) {
		const field = owner.fields.find(item => item.id === id);
		if (!field) { throw new Error(at + owner.name + ' 缺少字段 ' + id); }
		return field;
	}
	for (const id of formDependencies(table)) {
		if (!bound.includes(id)) { throw new Error(at + '请保留控件「' + fieldOf(table, id).label + '」或先移除所用规则'); }
	}
	for (const rule of table.form.lookups) {
		const source = app.tables.find(item => item.id === rule.tableId);
		if (!source || source === table) { throw new Error(at + '请选择另一张数据表'); }
		const input = fieldOf(table, rule.field);
		if (!lookupMatches(input, source).includes(rule.match)) { throw new Error(at + '请选择类型一致的唯一匹配字段'); }
		if (targets.has(input.id)) { throw new Error(at + '回填结果不能触发另一项查询'); }
		if (!rule.assign.length && !rule.checks.length) { throw new Error(at + '请添加回填或校验'); }
		for (const { source: from, target } of rule.assign) {
			const field = fieldOf(table, target);
			if (!compatibleFields(field, source).some(item => item.id === from)) { throw new Error(at + '回填字段类型不一致 · ' + field.label); }
			if (destinations.has(target)) { throw new Error(at + '同一字段不能重复回填 · ' + field.label); }
			if (!input.required && field.required) { throw new Error(at + '回填必填项时，查询条件也须必填'); }
			if (table.workflow?.transitions.some(step => step.fields?.includes(target))) {
				throw new Error(at + '流程操作正在填写此字段 · ' + field.label);
			}
			destinations.add(target);
		}
		for (const check of rule.checks) {
			const field = fieldOf(table, check.field);
			if (targets.has(field.id) || !compatibleFields(field, source).some(item => item.id === check.source) ||
				(check.operator !== 'eq' && field.type !== 'number')) {
				throw new Error(at + '请选择同类型的输入值和校验字段，范围比较仅支持数字');
			}
		}
		const inputs = [rule.field, ...rule.checks.map(check => check.field)];
		const needed = [rule.match, ...rule.assign.map(pair => pair.source), ...rule.checks.map(check => check.source)];
		// A submitter may never use an autofill as a way to read an unauthorized directory.
		for (const role of app.access?.roles ?? []) {
			const grant = role.grants.find(item => item.pageId === pageId(table.id));
			if (!grant) { continue; }
			const writable = grant.writeFields ?? grant.readFields;
			const edits = grant.actions.includes('create') || (grant.actions.includes('update') &&
				inputs.some(id => !writable || writable.includes(id)));
			const handles = table.workflow?.transitions.some(step => step.roleId === role.id && (step.from === table.workflow!.initial || step.fields?.some(id => inputs.includes(id))));
			if (!edits && !handles) { continue; }
			const read = role.grants.find(item => item.pageId === pageId(source.id));
			if (!read || needed.some(id => id !== 'id' && read.readFields && !read.readFields.includes(id))) {
				throw new Error(at + '请为「' + role.name + '」开放「' + source.name + '」的查询和来源字段');
			}
			if ([...inputs, ...rule.assign.map(pair => pair.target)].some(id => grant.readFields && !grant.readFields.includes(id))) {
				throw new Error(at + '请为「' + role.name + '」开放本表参与回填和校验的字段读取权限');
			}
		}
	}
}
