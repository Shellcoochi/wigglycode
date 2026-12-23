/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { RequestError } from './database.mjs';

/** Organizations constrain role assignment. They do not partition business records. */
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

function viewPages(grants) {
	return new Set(grants.filter(grant => grant.actions.includes('view')).map(grant => grant.pageId));
}

/** A published artifact can be edited outside the designer. Never reveal foreign keys to hidden pages. */
function checkedGrants(application, role) {
	const visible = viewPages(role.grants);
	for (const table of application.tables) {
		if (visible.has('table:' + table.id) && table.fields.some(field => field.reference && !visible.has('table:' + field.reference))) {
			throw new RequestError(403, '当前角色缺少关联页面的查看权限');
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
		if (!guest?.grants.length || guest.grants.some(grant => grant.actions.length !== 1 || grant.actions[0] !== 'view')) {
			return { required: true };
		}
		return { required: true, guest: true, grants: checkedGrants(application, guest) };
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
		grants: checkedGrants(application, role)
	};
}

/** A transition is a separate permission: a reviewer need not have general edit access. */
export function authorizeWorkflow(session, table, transitionId) {
	authorize(session, table, 'view');
	if (!session.member) {
		throw new RequestError(403, '仅登录成员可访问流程');
	}
	if (transitionId === undefined) { return; }
	const step = table.workflow.transitions.find(item => item.id === transitionId && item.roleId === session.roleId);
	if (!step) {
		throw new RequestError(403, '当前角色不能执行该流转操作');
	}
	return step;
}

function visibleTable(table, session) {
	const workflow = table.workflow;
	if (!workflow) { return table; }
	const transitions = workflow.transitions.filter(step => session.member && step.roleId === session.roleId);
	return { ...table, workflow: { ...workflow, transitions } };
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

/** Remove inaccessible nested actions and live data blocks without mutating another member's layout. */
function visibleNodes(nodes, pages) {
	return nodes.filter(node => {
		const link = node.props?.['data-page'];
		const table = node.props?.['data-collection'];
		return (!link || pages.has(link)) && (!table || pages.has('table:' + table));
	}).map(({ shared, instanceOf, slot, customSlot, ...node }) => {
		// A projected page is a standalone render tree. Its authoring links can reference
		// definitions that this member must never receive.
		return node.children ? { ...node, children: visibleNodes(node.children, pages) } : node;
	});
}

function visiblePage(page, pages) {
	return { ...page, components: visibleNodes(page.components, pages) };
}

export function visibleSchema(application, session) {
	authorize(session);
	if (!session.required) { return application; }
	const visible = viewPages(session.grants);
	const schema = {
		version: application.version, name: application.name,
		tables: application.tables.filter(table => visible.has('table:' + table.id)).map(table => visibleTable(table, session)),
		pages: application.pages.filter(page => visible.has('table:' + page.tableId)),
		rules: application.rules.filter(rule => visible.has('table:' + rule.tableId))
	};
	const pages = application.site?.pages.filter(page => visible.has(page.meta.id)).map(page => visiblePage(page, visible));
	if (pages?.length) {
		// A shared header carries presentation only. Navigation comes from the caller's visible pages.
		const { accent, footer, header } = application.site;
		schema.site = { accent, footer, ...(header && { header }), pages };
	}
	return schema;
}

export function visibleForms(forms, session) {
	authorize(session);
	if (!session.required) { return forms; }
	const visible = viewPages(session.grants);
	return Object.fromEntries(Object.entries(forms)
		.filter(([id]) => visible.has('table:' + id))
		.map(([id, page]) => [id, visiblePage(page, visible)]));
}
