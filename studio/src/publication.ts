/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import type { Application, Table } from './application';
import { identifier } from './pageModel';

export const publicationSchema = z.object({ authorRoleId: identifier, reviewerRoleId: identifier, firstReviewerRoleId: identifier.optional() }).strict();

/** Editorial roles see the working copy. Every other grant addresses the live edition only. */
export function validatePublication(app: Application, table: Table, pageId: string) {
	const { authorRoleId, reviewerRoleId, firstReviewerRoleId } = table.publication!;
	const at = table.name + ' · 内容发布 · ';
	const stages = [authorRoleId, reviewerRoleId, ...(firstReviewerRoleId ? [firstReviewerRoleId] : [])];
	if (!app.access || new Set(stages).size !== stages.length) {
		throw new Error(at + '请启用权限并分别指定编辑和审核角色');
	}
	if (table.catalog || table.workflow || table.activeFieldId) {
		throw new Error(at + '请使用独立的内容表，不能与库存、停用或业务流程共用');
	}
	for (const id of stages) {
		const role = app.access.roles.find(item => item.id === id);
		const grant = role?.grants.find(item => item.pageId === pageId);
		if (!grant?.actions.includes('open') || id === app.access.publicRoleId) {
			throw new Error(at + '编辑与审核人均须能打开管理页');
		}
		if (grant.readFields && table.fields.some(field => !grant.readFields!.includes(field.id))) {
			throw new Error(at + '请为「' + role!.name + '」开放整篇内容的查看权限');
		}
		if (id === authorRoleId && (grant.scope !== 'own' || !grant.actions.includes('create') || !grant.actions.includes('update'))) {
			throw new Error(at + '编辑须具有新增、编辑权限，数据范围须为本人');
		}
		if (id !== authorRoleId && grant.scope === 'own') {
			throw new Error(at + '审核人须能查看其他成员提交的内容');
		}
	}
	for (const role of app.access.roles) {
		const grant = role.grants.find(item => item.pageId === pageId);
		if (role.id !== authorRoleId && grant?.actions.some(action => action === 'create' || action === 'update')) {
			throw new Error(at + '只有编辑能写入草稿，请取消「' + role.name + '」的新增、编辑权限');
		}
	}
}
