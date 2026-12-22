/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { z } from 'zod';
import type { Application, Table } from './application';
import { identifier } from './pageModel';

const name = z.string().trim().min(1, '请填写流程状态和操作名称').refine(value => !value.includes('\0'), '状态或操作名称不能包含空字符');
const transition = z.object({ id: identifier, name, from: name, to: name, roleId: identifier }).strict();
export const workflowSchema = z.object({
	fieldId: identifier, initial: name, transitions: z.array(transition).min(1, '请至少添加一个流转操作')
}).strict();
export type Workflow = z.infer<typeof workflowSchema>;

/** A grant to view the record is required before a role can execute a transition. */
export function participants(app: Application, pageId: string) {
	return app.access?.roles.filter(role => role.id !== app.access!.publicRoleId &&
		role.grants.some(grant => grant.pageId === pageId && grant.actions.includes('view'))) ?? [];
}

/** Reject disconnected paths before publishing. A return to an earlier state is a valid resubmission. */
export function validateWorkflow(app: Application, table: Table, pageId: string) {
	const flow = table.workflow;
	if (!flow) { return; }
	const field = table.fields.find(item => item.id === flow.fieldId);
	if (!field || field.type !== 'text' || field.required || field.unique) {
		throw new Error(table.name + ' · 流程状态需要一个非必填、非唯一的文本字段');
	}
	const roles = participants(app, pageId);
	const ids = new Set<string>();
	const outgoing = new Map<string, Set<string>>();
	for (const transition of flow.transitions) {
		const { id, name, from, to, roleId } = transition;
		if (!roles.some(role => role.id === roleId)) {
			throw new Error(table.name + ' · 请为「' + name + '」分配可查看该表的成员角色');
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
