/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RequestError } from './database.mjs';
import { editorialRole } from './publication.mjs';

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

/** Primary keys and creation times are system fields. Business fields follow the allowlist. */
function readable(grant, id) {
	return id === 'id' || id === 'createdAt' || !grant.readFields || grant.readFields.includes(id);
}

function viewPages(grants) {
	return new Set(grants.filter(grant => grant.actions.includes('view')).map(grant => grant.pageId));
}

/** A published artifact can be edited outside the designer. Never reveal foreign keys to hidden pages. */
function checkedGrants(application, role) {
	const visible = viewPages(role.grants);
	for (const table of application.tables) {
		const grant = role.grants.find(item => item.pageId === 'table:' + table.id);
		if (!grant) { continue; }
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
		allowedOrganizations: descendants(application.access.organizations, organization.id),
		grants: checkedGrants(application, role)
	};
}

/** Keep references and label lookups on the same edition as direct reads. Never send this map to clients. */
function liveEditions(application, roleId) {
	const result = new Map();
	for (const table of application.tables) {
		const policy = table.publication;
		if (policy && roleId !== policy.authorRoleId && roleId !== policy.reviewerRoleId) { result.set(table.id, table); }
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

/** Never disclose a source mapping unless the member can write every mapped field. */
export function allowedSources(table, session, grant) {
	if (!session.member || table.publication || table.workflow || table.catalog ||
		!['open', 'create', 'update'].every(action => grant.actions.includes(action))) { return []; }
	return (table.sources ?? []).filter(source => source.mappings.every(({ field }) =>
		readable(grant, field) && (!grant.writeFields || grant.writeFields.includes(field))));
}

/** Project field metadata together with lifecycle bindings so clients cannot infer hidden columns. */
function visibleTable(table, grant, session) {
	const { workflow, activeFieldId, catalog, form, publication, ...result } = table;
	if (publication && editorialRole(table, session)) { result.editorialRole = editorialRole(table, session); }
	result.fields = table.fields.filter(field => readable(grant, field.id));
	if (table.sources) {
		const allowed = allowedSources(table, session, grant);
		if (allowed.length) { result.sources = allowed; }
		else { delete result.sources; }
	}
	if (activeFieldId && readable(grant, activeFieldId)) { result.activeFieldId = activeFieldId; }
	if (catalog && Object.values(catalog).every(id => readable(grant, id)) && (!activeFieldId || result.activeFieldId)) {
		result.catalog = catalog;
	}
	if (workflow && readable(grant, workflow.fieldId)) {
		const transitions = workflow.transitions.filter(step => session.member && step.roleId === session.roleId);
		const { nodeOnly, ...definition } = workflow;
		result.workflow = { ...definition, transitions, ...(nodeOnly && { nodeOnly: nodeOnly.filter(id => readable(grant, id)) }) };
	}
	return result;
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

/** The binding model is also used by cards, dialogs and foreign-key labels. Administrative
 * routes and form inputs have separate grants, even when a website uses the same table. */
function projection(application, session) {
	const tables = new Map();
	const routes = new Set();
	for (const grant of session.grants) {
		if (!grant.actions.includes('view')) { continue; }
		if (!grant.pageId.startsWith('table:') || grant.actions.includes('open')) { routes.add(grant.pageId); }
	}
	for (const table of application.tables) {
		const grant = session.grants.find(item => item.pageId === 'table:' + table.id && item.actions.includes('view'));
		if (!grant) { continue; }
		const model = visibleTable(table, grant, session);
		const fields = new Set(model.fields.map(field => field.id));
		const writable = new Set();
		const editing = grant.actions.includes('create') || grant.actions.includes('update');
		const derived = new Set();
		const targets = new Set(table.form?.lookups.flatMap(rule => rule.assign.map(pair => pair.target)));
		if (table.form) {
			// Publish only the rules used by this role. A read-only detail never needs
			// the match key, source table name or administrative success message.
			const allowed = grant.writeFields ?? grant.readFields;
			const lookups = table.form.lookups.filter(rule => {
				const inputs = [rule.field, ...rule.checks.map(check => check.field)];
				const relevant = grant.actions.includes('create') || grant.actions.includes('update') &&
					inputs.some(id => !allowed || allowed.includes(id)) ||
					model.workflow?.transitions.some(step => step.from === model.workflow.initial || step.fields?.some(id => inputs.includes(id)));
				const source = session.grants.find(item => item.pageId === 'table:' + rule.tableId && item.actions.includes('view'));
				return relevant && source && inputs.every(id => fields.has(id)) && rule.assign.every(pair => fields.has(pair.target)) &&
					readable(source, rule.match) && [...rule.assign, ...rule.checks].every(pair => readable(source, pair.source));
			});
			if (editing || lookups.length) {
				model.form = { lookups, ...(editing && table.form.success && { success: table.form.success }) };
			}
			for (const rule of lookups) {
				for (const mapping of rule.assign) { derived.add(mapping.target); }
			}
		}
		if (editing) {
			for (const id of fields) {
				if (id !== table.activeFieldId && id !== table.workflow?.fieldId && !table.workflow?.nodeOnly?.includes(id) &&
					(targets.has(id) ? derived.has(id) : !grant.writeFields || grant.writeFields.includes(id))) {
					writable.add(id);
				}
			}
		}
		tables.set(table.id, { model, grant, fields, writable, formFields: new Set(table.fields.map(field => field.id)) });
	}
	return { tables, routes };
}

/** Filter before serializing the page. A link requires a route, a collection only requires data.
 * Never send authoring links to main components owned by a different page. */
function visibleNodes(nodes, policy, owner, form = false) {
	const result = [];
	for (const { shared, instanceOf, slot, customSlot, ...node } of nodes) {
		const props = node.props ?? {};
		const link = props['data-page'];
		if (link && !policy.routes.has(link)) { continue; }
		const collection = props['data-collection'];
		const source = collection ? policy.tables.get(collection) : owner;
		if (collection && (!source || props['data-view'] === 'shop' && !source.model.catalog)) { continue; }
		if (['data-group', 'data-drill', 'data-measure'].some(key => props[key] && !source.fields.has(props[key]))) { continue; }
		if (props['data-create'] && !policy.tables.get(props['data-create'])?.grant.actions.includes('create')) { continue; }
		if (props['data-edit'] && !source.grant.actions.includes('update')) { continue; }
		if ((props['data-shop-action'] || props['data-favorites']) && !source.grant.actions.includes('order')) { continue; }
		const field = props['data-field'];
		if (field && !(form ? source.writable.has(field) : readable(source.grant, field))) { continue; }
		if (node.children) { node.children = visibleNodes(node.children, policy, source, form); }
		if (form) {
			const prefix = node.componentName === 'Container' ? 'field_' : node.componentName === 'Text' ? 'label_' : undefined;
			const group = prefix && node.id.startsWith(prefix) && node.id.slice(prefix.length);
			if (group && source.formFields.has(group) && !source.writable.has(group)) {
				// Removing a generated group must not remove other permitted inputs moved into it.
				if (node.children) { result.push(...node.children); }
				continue;
			}
		}
		result.push(node);
	}
	return result;
}

/** Discard display expressions atomically when even one placeholder would reference a hidden field. */
function visibleBinding(page, policy) {
	const { model, grant, writable } = policy.tables.get(page.tableId);
	const allowed = id => readable(grant, id);
	const placeholders = page.display.matchAll(/\{\{\s*(?<id>\w+)\s*\}\}/g);
	const display = Array.from(placeholders).every(match => allowed(match.groups.id)) ? page.display : '';
	const open = policy.routes.has(grant.pageId);
	const columns = page.columns.filter(allowed);
	return {
		tableId: page.tableId, title: open ? page.title : model.name,
		fields: page.fields.filter(id => writable.has(id)), columns: columns.length || display ? columns : ['id'],
		filters: open ? page.filters.filter(allowed) : [],
		display, refresh: page.refresh, ...(page.errorMode && { errorMode: page.errorMode }),
		...(open && page.path && { path: page.path })
	};
}

/** The caller gets only authorized business metadata. Server validation rules stay on the server. */
export function visibleSchema(application, session) {
	authorize(session);
	if (!session.required) { return application; }
	const policy = projection(application, session);
	const schema = {
		version: application.version, name: application.name,
		tables: Array.from(policy.tables.values(), entry => entry.model),
		pages: application.pages.filter(page => policy.tables.has(page.tableId)).map(page => visibleBinding(page, policy)),
		rules: []
	};
	const pages = application.site?.pages.filter(page => policy.routes.has(page.meta.id))
		.map(page => ({ ...page, components: visibleNodes(page.components, policy) }));
	if (pages?.length) {
		const { accent, footer, header } = application.site;
		schema.site = { accent, footer, ...(header && { header }), pages };
	}
	return schema;
}

/** Read-only roles can open record details without downloading an administrative edit form. */
export function visibleForms(forms, session, application) {
	authorize(session);
	if (!session.required) { return forms; }
	const policy = projection(application, session);
	const visible = [];
	for (const [id, page] of Object.entries(forms)) {
		const source = policy.tables.get(id);
		if (source && source.grant.actions.some(action => action === 'create' || action === 'update')) {
			visible.push([id, { ...page, components: visibleNodes(page.components, policy, source, true) }]);
		}
	}
	return Object.fromEntries(visible);
}
