/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RequestError } from './database.mjs';
import { projectForms, projectSchema, readable } from './projection.mjs';

/** Resolve the current role assignment on every request, including after organization changes. */
function assignment(access, organizationId, roleId) {
	const organization = access.organizations.find(item => item.id === organizationId);
	const role = access.roles.find(item => item.id === roleId);
	if (role && organization?.roleIds.includes(roleId)) {
		return { organization, role };
	}
}

function tokenHash(token) {
	return createHash('sha256').update(token).digest('hex');
}

/** Run only from the deployment CLI. Reissuing a credential invalidates the previous one atomically. */
export function issueMember(database, access, name, organizationId, roleId) {
	if (!/^[\p{L}\p{N}_-]+$/u.test(name)) {
		throw new Error('成员名仅允许字母、数字、下划线和短横线');
	}
	if (!assignment(access, organizationId, roleId)) {
		throw new Error('该组织未分配此角色，请检查组织和角色标识');
	}
	const token = randomBytes(32).toString('base64url');
	// Rotation keeps the original identity. Reusing a revoked member's display name creates a new buyer.
	database.prepare(`INSERT INTO _wiggly_members (id, name, organizationId, roleId, tokenHash) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET organizationId = excluded.organizationId, roleId = excluded.roleId, tokenHash = excluded.tokenHash`
	).run(randomUUID(), name, organizationId, roleId, tokenHash(token));
	return token;
}

export function revokeMember(database, name) {
	if (!database.prepare('DELETE FROM _wiggly_members WHERE name = ?').run(name).changes) {
		throw new Error('成员不存在 · ' + name);
	}
}

/** Only the authenticated member's organization can seed a subtree. Keep IDs off the public session. */
function descendants(organizations, root) {
	const result = new Set([root]);
	const children = new Map();
	for (const item of organizations) {
		if (!item.parentId) { continue; }
		if (!children.has(item.parentId)) { children.set(item.parentId, []); }
		children.get(item.parentId).push(item.id);
	}
	for (const id of result) {
		for (const child of children.get(id) ?? []) { result.add(child); }
	}
	return [...result];
}

function viewPages(grants) {
	return new Set(grants.filter(grant => grant.actions.includes('view') && !grant.summaryOnly).map(grant => grant.pageId));
}

/** A published artifact can be edited outside the designer. Never reveal foreign keys to hidden pages. */
function checkedGrants(application, role) {
	const visible = viewPages(role.grants);
	for (const table of application.tables) {
		const grant = role.grants.find(item => item.pageId === 'table:' + table.id);
		if (!grant) { continue; }
		if (grant.summaryOnly && (grant.actions.length !== 1 || table.workflow || table.catalog || table.publication)) {
			throw new RequestError(403, '仅汇总权限不允许明细操作');
		}
		if (table.fields.some(field => field.reference && readable(grant, field.id) && !visible.has('table:' + field.reference))) {
			throw new RequestError(403, '当前角色缺少关联页面的查看权限');
		}
		if (table.catalog && grant.actions.some(action => action === 'order' || action === 'manageOrders') &&
			[...Object.values(table.catalog), table.activeFieldId].some(id => id && !readable(grant, id))) {
			throw new RequestError(403, '当前角色缺少商品交易所需的字段权限');
		}
	}
	return role.grants;
}

/** Re-read both membership and the current design policy for each request, including after an upgrade. */
export function authenticate(database, application, authorization) {
	if (application.access === undefined) {
		return { required: false };
	}
	if (authorization === undefined) {
		// Only requests without credentials can enter as guests. An invalid token must surface as 401.
		const guest = application.access.roles.find(item => item.id === application.access.publicRoleId);
		if (!guest?.grants.length || guest.grants.some(grant => grant.actions.length !== 1 || grant.actions[0] !== 'view' || grant.writeFields?.length || grant.scope && grant.scope !== 'all')) {
			return { required: true };
		}
		return { required: true, guest: true, grants: checkedGrants(application, guest), editions: liveEditions(application) };
	}
	const match = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(authorization);
	const member = match && database.prepare('SELECT id, name, organizationId, roleId FROM _wiggly_members WHERE tokenHash = ?').get(tokenHash(match[1]));
	const policy = member && assignment(application.access, member.organizationId, member.roleId);
	if (!policy) {
		throw new RequestError(401, '成员令牌无效或已撤销');
	}
	const { organization, role } = policy;
	return {
		required: true, member: { name: member.name, organization: organization.name, role: role.name },
		memberId: member.id, organizationId: organization.id, roleId: role.id,
		editions: liveEditions(application, role.id),
		// Keep node definitions server-side for scoped queries through related tables.
		queues: new Map(application.tables.filter(table => table.workflow && role.grants.some(grant =>
			grant.pageId === 'table:' + table.id && grant.pendingOnly)).map(table => [table.id, table])),
		allowedOrganizations: descendants(application.access.organizations, organization.id),
		grants: checkedGrants(application, role)
	};
}

/** Keep references and label lookups on the same edition as direct reads. Never send this map to clients. */
function liveEditions(application, roleId) {
	const result = new Map();
	for (const table of application.tables) {
		const policy = table.publication;
		if (policy && roleId !== policy.authorRoleId && roleId !== policy.reviewerRoleId && (!policy.firstReviewerRoleId || roleId !== policy.firstReviewerRoleId)) { result.set(table.id, table); }
	}
	return result;
}

/** A transition is a separate permission: a reviewer need not have general edit access. */
export function authorizeWorkflow(session, table, transitionId) {
	const grant = authorize(session, table, 'view');
	if (!session.member || !readable(grant, table.workflow.fieldId)) {
		throw new RequestError(403, '仅登录成员可访问流程');
	}
	if (transitionId === undefined) { return; }
	const step = table.workflow.transitions.find(item => item.id === transitionId && item.roleId === session.roleId);
	if (!step) {
		throw new RequestError(403, '当前角色不能执行该流转操作');
	}
	return step;
}

/** A write grant alone never authorizes reading the returned record. */
export function authorize(session, table, action) {
	if (!session.required) { return; }
	if (!session.member && !session.guest) {
		throw new RequestError(401, '请使用成员令牌登录');
	}
	const grant = session.grants.find(item => item.actions.includes('view') && (!table ||
		item.pageId === 'table:' + table.id && item.actions.includes(action)));
	if (!grant) {
		throw new RequestError(403, '当前角色没有访问权限');
	}
	return grant;
}

/** The server adapter uses a separate token alphabet and cannot impersonate a member. */
export function authorizePayment(authorization) {
	const token = process.env.WIGGLY_PAYMENT_TOKEN;
	if (!token || !/^pay\.[A-Za-z0-9_-]{32,}$/.test(token)) {
		throw new RequestError(503, '服务端尚未配置收款回调');
	}
	const expected = Buffer.from('Bearer ' + token);
	const provided = Buffer.from(authorization ?? '');
	if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
		throw new RequestError(401, '收款回调凭据无效');
	}
}

/** Managing orders never grants access to private favorites or the right to act as a buyer. */
export function authorizeStore(session, table, operation) {
	const grant = authorize(session, table, 'view');
	if (!session.member) {
		throw new RequestError(403, '请使用会员身份访问商城');
	}
	if (operation === 'orders' && grant.actions.includes('manageOrders')) {
		return 'all';
	}
	if (!grant.actions.includes('order')) {
		throw new RequestError(403, '当前角色没有该商品表的会员权限');
	}
	return 'own';
}

/** Authorize before exposing either a role-specific schema or the public application. */
export function visibleSchema(application, session) {
	authorize(session);
	return session.required ? projectSchema(application, session) : application;
}

/** Form controls follow the same authenticated policy as the schema endpoint. */
export function visibleForms(forms, session, application) {
	authorize(session);
	return session.required ? projectForms(forms, session, application) : forms;
}
