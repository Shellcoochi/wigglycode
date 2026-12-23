/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application, Table } from './application';
import { autofillFields } from './formEvents';
import { identifier } from './pageModel';

const name = z.string().trim().min(1, '请填写名称');
const action = z.enum(['view', 'open', 'export', 'create', 'update', 'disable', 'enable', 'order', 'manageOrders', 'fulfill']);
const grant = z.object({
	pageId: z.string().min(1), actions: z.array(action),
	pendingOnly: z.boolean().optional(), summaryOnly: z.boolean().optional(), sync: z.boolean().optional(),
	scope: z.enum(['all', 'own', 'organization', 'subtree']).optional(),
	readFields: z.array(identifier).optional(), writeFields: z.array(identifier).optional()
}).strict();
const role = z.object({ id: identifier, name, grants: z.array(grant) }).strict();
const organization = z.object({ id: identifier, name, roleIds: z.array(identifier), parentId: identifier.optional() }).strict();

/** Designs contain policy only. Member credentials belong to the deployment's data directory. */
export const accessSchema = z.object({
	roles: z.array(role), organizations: z.array(organization), publicRoleId: identifier.optional()
}).strict();
export type Access = z.infer<typeof accessSchema>;
export type Role = z.infer<typeof role>;
export type Organization = z.infer<typeof organization>;
export type Grant = z.infer<typeof grant>;
export type AccessAction = z.infer<typeof action>;
type Editable = (table: Table, id: string) => boolean;

/** An omitted projection reads all business columns. An explicit empty list leaves only system columns. */
export function readableFields(table: Table, grant: Grant): string[] {
	return grant.readFields ?? table.fields.map(field => field.id);
}

/** Lifecycle fields always use the corresponding service operation. */
export function writableFields(table: Table, grant: Grant, editable: Editable): string[] {
	return grant.writeFields ?? readableFields(table, grant).filter(id => editable(table, id));
}

/** A guest has no ownership or organization identity and cannot open an administration page. */
export function publicGrant(grant: Grant): boolean {
	return grant.actions.length === 1 && grant.actions[0] === 'view' && !grant.writeFields?.length &&
		(grant.scope === undefined || grant.scope === 'all');
}

/** Include the organization itself. The editor uses the same path to exclude cyclic parent choices. */
export function organizationPath(organizations: Map<string, Organization>, item: Organization) {
	const path = new Set([item.id]);
	let current = item;
	while (current.parentId) {
		const parent = organizations.get(current.parentId);
		if (!parent) { throw new Error(current.name + ' 的上级组织不存在'); }
		if (path.has(parent.id)) { throw new Error('组织层级不能循环 · ' + parent.name); }
		path.add(parent.id);
		current = parent;
	}
	return path;
}

const workflowEditHint = '编辑或停用须先授权查看流程状态';

/** Only records in the initial workflow state can be edited or disabled. */
function needsInitialState(action: AccessAction) {
	return action === 'update' || action === 'disable' || action === 'enable';
}

/** Transitions also require enablement when a table has an active field. */
export function requiredWorkflowFields(table: Table, grant: Grant, roleId: string) {
	const fields = new Map<string, string>();
	const { workflow, activeFieldId } = table;
	if (!workflow) { return fields; }
	if (workflow.transitions.some(step => step.roleId === roleId)) {
		fields.set(workflow.fieldId, '流程处理人须能查看流程状态');
		if (activeFieldId) { fields.set(activeFieldId, '流程处理人须能查看启用状态'); }
	} else if (grant.actions.some(needsInitialState)) {
		fields.set(workflow.fieldId, workflowEditHint);
	}
	return fields;
}

/** Keep the permission editor's disabled actions consistent with design validation on import. */
export function actionIssue(table: Table, grant: Grant, action: AccessAction, editable: Editable): string | undefined {
	const read = readableFields(table, grant);
	if (needsInitialState(action) && table.workflow && !read.includes(table.workflow.fieldId)) {
		return workflowEditHint;
	}
	if (action === 'disable' || action === 'enable') {
		if (!table.activeFieldId) { return '未设置启用状态，不能授权停用'; }
		if (!read.includes(table.activeFieldId)) { return '停用须先授权查看启用状态'; }
	}
	if (action === 'fulfill' && !grant.actions.includes('manageOrders')) {
		return '收款与履约须先授权查看全部订单';
	}
	if (action === 'order' || action === 'manageOrders' || action === 'fulfill') {
		if (!table.catalog) { return '只有商品表能授权下单与查看全部订单'; }
		const { nameField, priceField, stockField } = table.catalog;
		const required = [nameField, priceField, stockField];
		if (table.activeFieldId) { required.push(table.activeFieldId); }
		if (required.some(id => !read.includes(id))) {
			return '订单操作须先授权查看商品名称、单价、库存和已设置的启用状态';
		}
	}
	if (action === 'update') {
		const derived = autofillFields(table);
		const writable = writableFields(table, grant, editable);
		if (!writable.some(id => !derived.has(id) && !table.workflow?.nodeOnly?.includes(id))) {
			return '编辑须至少有一个可写字段';
		}
	}
	if (action === 'create') {
		const write = writableFields(table, grant, editable);
		const derived = autofillFields(table);
		const missing = table.fields.filter(field => field.required && editable(table, field.id) && !derived.has(field.id) && !write.includes(field.id));
		if (missing.length) { return '新增须先授权填写必填字段 · ' + missing.map(field => field.label).join('、'); }
	}
	return undefined;
}

/**
 * Referenced records are used by filters and choice labels as well as the edit form.
 * Require explicit read access to each dependency instead of silently granting it.
 */
export function validateAccess(app: Application, tablePageId: (id: string) => string,
	distinct: (ids: string[], at: string) => void, editable: Editable): void {
	if (!app.access) { return; }
	const { roles, organizations } = app.access;
	const tables = new Map(app.tables.map(table => [tablePageId(table.id), table]));
	const site = new Set(app.site?.pages.map(page => page.meta.id));
	const ids = roles.map(item => item.id);
	distinct(ids, '角色');
	distinct(organizations.map(item => item.id), '组织');
	if (app.access.publicRoleId && !ids.includes(app.access.publicRoleId)) {
		throw new Error('公开访问引用了不存在的角色 · ' + app.access.publicRoleId);
	}
	const byId = new Map(organizations.map(item => [item.id, item]));
	for (const item of organizations) {
		organizationPath(byId, item);
		distinct(item.roleIds, item.name + ' 的角色');
		for (const id of item.roleIds) {
			if (!ids.includes(id)) {
				throw new Error(item.name + ' 引用了不存在的角色 · ' + id);
			}
		}
	}
	for (const { id, name, grants } of roles) {
		const pages = grants.map(item => item.pageId);
		distinct(pages, name + ' 的授权页面');
		for (const permission of grants) {
			const { pageId, actions, readFields, writeFields, scope } = permission;
			distinct(actions, name + ' 的页面操作');
			if (!actions.includes('view')) {
				const table = tables.get(pageId);
				throw new Error(name + ' 须先授权查看' + (table ? '数据 · ' + table.name : '页面 · ' + pageId));
			}
			if (app.access.publicRoleId === id && !publicGrant(permission)) {
				throw new Error('公开角色仅支持查看权限，记录范围须为全部 · ' + name);
			}
			if (site.has(pageId)) {
				if (permission.pendingOnly || permission.summaryOnly || permission.sync !== undefined || actions.length !== 1 || readFields || writeFields || scope) {
					throw new Error('网站页面仅支持查看权限 · ' + pageId);
				}
				continue;
			}
			const table = tables.get(pageId);
			if (!table) {
				throw new Error(name + ' 引用了不存在的页面 · ' + pageId);
			}
			const at = name + ' · ' + table.name;
			const read = new Set(readableFields(table, permission));
			const fields = new Set(table.fields.map(field => field.id));
			distinct(readFields ?? [], at + ' 的可读字段');
			distinct(writeFields ?? [], at + ' 的可写字段');
			for (const field of read) {
				if (!fields.has(field)) { throw new Error(at + ' 的可读字段不存在 · ' + field); }
			}
			for (const field of writeFields ?? []) {
				if (!read.has(field)) { throw new Error(at + ' 的可写字段须先授权查看 · ' + field); }
				if (!editable(table, field)) { throw new Error(at + ' 不能直接写入启用状态或流程状态 · ' + field); }
			}
			if (permission.pendingOnly && (scope !== 'organization' || actions.some(action => !['view', 'open', 'export'].includes(action)) ||
				!table.workflow?.transitions.some(step => step.assignment && step.roleId === id))) {
				throw new Error(at + ' · 仅看待办需要本组织范围、领单节点，且不能同时授权普通增改或启停');
			}
			if (permission.summaryOnly && (actions.length !== 1 || writeFields?.length || table.workflow || table.publication || table.catalog)) {
				throw new Error(at + ' · 仅汇总适用于只读普通表，不能同时授权明细操作');
			}
			for (const action of actions) {
				const issue = actionIssue(table, permission, action, editable);
				if (issue) { throw new Error(at + ' · ' + issue); }
			}
			for (const [field, reason] of requiredWorkflowFields(table, permission, id)) {
				if (!read.has(field)) { throw new Error(at + ' · ' + reason); }
			}
			for (const field of table.fields) {
				if (read.has(field.id) && field.reference && !grants.some(item => item.pageId === tablePageId(field.reference!) && !item.summaryOnly)) {
					const parent = tables.get(tablePageId(field.reference))!;
					throw new Error(name + ' 查看' + table.name + '前须先授权查看' + parent.name);
				}
			}
		}
	}
}
