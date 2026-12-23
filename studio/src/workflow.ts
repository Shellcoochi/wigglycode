/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import { readableFields, writableFields, type Grant } from './access';
import type { Application, Table } from './application';
import { autofillFields, formDependencies } from './formEvents';
import { identifier } from './pageModel';

const name = z.string().trim().min(1, '请填写流程状态和操作名称').refine(value => !value.includes('\0'), '状态或操作名称不能包含空字符');
const fieldIds = z.array(identifier).refine(ids => new Set(ids).size === ids.length, '流程配置中同一字段不能重复选择');
const transition = z.object({
	id: identifier, name, from: name, to: name, roleId: identifier,
	handler: z.enum(['role', 'owner', 'organization']).optional(), assignment: z.boolean().optional(),
	fields: fieldIds.optional(), required: fieldIds.optional()
}).strict();
export const workflowSchema = z.object({
	reservation: z.object({ resource: identifier, start: identifier, end: identifier.optional(), state: name }).strict().optional(),
	fieldId: identifier, initial: name, nodeOnly: fieldIds.optional(),
	transitions: z.array(transition).min(1, '请至少添加一个流转操作')
}).strict();
export type Workflow = z.infer<typeof workflowSchema>;

/** A grant to view the record is required before a role can execute a transition. */
export function participants(app: Application, pageId: string) {
	return app.access?.roles.filter(role => role.id !== app.access!.publicRoleId &&
		role.grants.some(grant => grant.pageId === pageId && grant.actions.includes('view'))) ?? [];
}

/** Node edits require field access but do not grant ordinary edit access to the record. */
export function transitionFields(table: Table, fieldId: string, grant: Grant) {
	const autofill = autofillFields(table);
	const readable = new Set(readableFields(table, grant));
	const editable = (source: Table, id: string) => id !== fieldId && id !== source.activeFieldId && !autofill.has(id);
	const writable = new Set(writableFields(table, grant, editable));
	return table.fields.filter(field => editable(table, field.id) && readable.has(field.id) && writable.has(field.id));
}

/** Reject disconnected paths before publishing. A return to an earlier state is a valid resubmission. */
export function validateWorkflow(app: Application, table: Table, pageId: string) {
	const flow = table.workflow;
	if (!flow) { return; }
	if (flow.reservation) {
		const { resource, start, end, state } = flow.reservation;
		const valid = (id: string, types: string[]) => table.fields.some(item => item.id === id && item.required && types.includes(item.type));
		if (!valid(resource, ['text', 'reference']) || !valid(start, ['datetime']) ||
			end && (!valid(end, ['datetime']) || end === start) || flow.initial === state || !flow.transitions.some(step => step.to === state)) {
			throw new Error('预约防冲突需要必填资源、有效时间字段和非初始的占用状态');
		}
	}
	const field = table.fields.find(item => item.id === flow.fieldId);
	if (!field || field.type !== 'text' || field.required || field.unique) {
		throw new Error(table.name + ' · 流程状态需要一个非必填、非唯一的文本字段');
	}
	const dependencies = formDependencies(table);
	if (dependencies.has(flow.fieldId)) {
		throw new Error(table.name + ' · 状态字段仍用于表单事件，请先调整事件 · ' + field.label);
	}
	for (const id of flow.nodeOnly ?? []) {
		const column = table.fields.find(item => item.id === id);
		if (!column || column.required || id === flow.fieldId || id === table.activeFieldId) {
			throw new Error(table.name + ' · 仅流程可填的字段必须是已有的非必填业务字段 · ' + id);
		}
		if (dependencies.has(id)) {
			throw new Error(table.name + ' · 请先移除使用该字段的表单事件 · ' + column.label);
		}
	}
	const roles = participants(app, pageId);
	const ids = new Set<string>();
	const outgoing = new Map<string, Set<string>>();
	for (const transition of flow.transitions) {
		const { id, name, from, to, roleId } = transition;
		const role = roles.find(item => item.id === roleId);
		if (!role) {
			throw new Error(table.name + ' · 请为「' + name + '」分配可查看该表的成员角色');
		}
		const grant = role.grants.find(item => item.pageId === pageId)!;
		if (transition.assignment && (transition.handler !== 'organization' || grant.scope === 'own' ||
			flow.transitions.some(other => other !== transition && other.from === from))) {
			throw new Error(name + ' · 领单需要仅记录所属组织、可查看同事记录及该状态唯一的出口');
		}
		const permitted = new Set(transitionFields(table, flow.fieldId, grant).map(item => item.id));
		for (const id of transition.fields ?? []) {
			if (!permitted.has(id)) {
				throw new Error('「' + name + '」请为' + role.name + '选择有读写权限的业务字段，不能写入状态或自动回填字段 · ' + id);
			}
		}
		for (const id of transition.required ?? []) {
			if (!transition.fields?.includes(id)) {
				throw new Error('「' + name + '」必填项须先允许填写 · ' + id);
			}
		}
		if (from === to) { throw new Error('「' + name + '」的前后状态相同'); }
		if (ids.has(id)) { throw new Error('流程操作标识重复 · ' + id); }
		ids.add(id);
		const targets = outgoing.get(from) ?? new Set<string>();
		targets.add(to);
		outgoing.set(from, targets);
	}
	const reachable = new Set([flow.initial]);
	for (const state of reachable) {
		for (const next of outgoing.get(state) ?? []) { reachable.add(next); }
	}
	for (const state of outgoing.keys()) {
		if (!reachable.has(state)) { throw new Error('从初始状态「' + flow.initial + '」无法到达「' + state + '」'); }
	}
}
