/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application } from './application';
import { identifier } from './pageModel';

const name = z.string().trim().min(1, '请填写名称');
const action = z.enum(['view', 'create', 'update', 'disable', 'order', 'manageOrders']);
const grant = z.object({ pageId: z.string().min(1), actions: z.array(action) }).strict();
const role = z.object({ id: identifier, name, grants: z.array(grant) }).strict();
const organization = z.object({ id: identifier, name, roleIds: z.array(identifier) }).strict();

/** Designs contain policy only. Member credentials belong to the deployment's data directory. */
export const accessSchema = z.object({
	roles: z.array(role), organizations: z.array(organization), publicRoleId: identifier.optional()
}).strict();
export type Access = z.infer<typeof accessSchema>;
export type Role = z.infer<typeof role>;
export type Organization = z.infer<typeof organization>;
export type Grant = z.infer<typeof grant>;
export type AccessAction = z.infer<typeof action>;

/**
 * Referenced records are used by filters and choice labels as well as the edit form.
 * Require explicit read access to each dependency instead of silently granting it.
 */
export function validateAccess(app: Application, tablePageId: (id: string) => string, distinct: (ids: string[], at: string) => void): void {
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
	for (const item of organizations) {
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
		for (const { pageId, actions } of grants) {
			distinct(actions, name + ' 的页面操作');
			if (!actions.includes('view')) {
				throw new Error(name + ' 须先授权查看页面 · ' + pageId);
			}
			if (app.access.publicRoleId === id && actions.length !== 1) {
				throw new Error('公开角色仅支持查看权限 · ' + name);
			}
			if (site.has(pageId)) {
				if (actions.length !== 1) {
					throw new Error('网站页面仅支持查看权限 · ' + pageId);
				}
				continue;
			}
			const table = tables.get(pageId);
			if (!table) {
				throw new Error(name + ' 引用了不存在的页面 · ' + pageId);
			}
			if (actions.includes('disable') && !table.activeFieldId) {
				throw new Error(table.name + ' 未设置启用状态，不能授权停用');
			}
			if ((actions.includes('order') || actions.includes('manageOrders')) && !table.catalog) {
				throw new Error('只有商品表能授权下单与查看全部订单 · ' + table.name);
			}
			for (const field of table.fields) {
				if (field.reference && !pages.includes(tablePageId(field.reference))) {
					const parent = tables.get(tablePageId(field.reference))!;
					throw new Error(name + ' 查看' + table.name + '前须先授权查看' + parent.name);
				}
			}
		}
	}
}
