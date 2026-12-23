/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Primary keys and creation times are system fields. Business fields follow the allowlist. */
export function readable(grant, id) {
	return id === 'id' || id === 'createdAt' || !grant.readFields || grant.readFields.includes(id);
}

/** Draft visibility belongs to the two assigned roles. A public grant never implies either. */
export function editorialRole(table, session) {
	if (!table.publication || !session?.member) { return; }
	if (session.roleId === table.publication.authorRoleId) { return 'author'; }
	if (table.publication.firstReviewerRoleId && session.roleId === table.publication.firstReviewerRoleId) { return 'firstReviewer'; }
	if (session.roleId === table.publication.reviewerRoleId) { return 'reviewer'; }
}

/** Never disclose a source mapping unless the member can write every mapped field. */
export function allowedSources(table, session, grant) {
	if (grant.sync === false || !session.member || table.publication || table.workflow || table.catalog ||
		!['open', 'create', 'update'].every(action => grant.actions.includes(action))) { return []; }
	return (table.sources ?? []).filter(source => source.mappings.every(({ field }) =>
		readable(grant, field) && (!grant.writeFields || grant.writeFields.includes(field))));
}

/** Project field metadata together with lifecycle bindings so clients cannot infer hidden columns. */
function visibleTable(table, grant, session) {
	const { workflow, activeFieldId, catalog, form, publication, sampleNames, ...result } = table;
	if (grant.summaryOnly) { result.summaryOnly = true; }
	if (publication && editorialRole(table, session)) { result.editorialRole = editorialRole(table, session); if (publication.firstReviewerRoleId) { result.twoStage = true; } }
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
		const { nodeOnly, reservation, ...definition } = workflow;
		result.workflow = { ...definition, transitions, ...(nodeOnly && { nodeOnly: nodeOnly.filter(id => readable(grant, id)) }) };
	}
	return result;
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

/** A hidden column's name must not survive as a CSS variable on any device. */
function visibleStyles(style, grant) {
	return Object.fromEntries(Object.entries(style).filter(([key]) => {
		const field = /^--table-(?:width|align)-(?<id>.+)$/.exec(key)?.groups.id;
		return !field || readable(grant, field);
	}));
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
		if (source?.grant.summaryOnly && !['chart', 'metric'].includes(props['data-view'])) { continue; }
		if (collection && (!source || props['data-view'] === 'shop' && !source.model.catalog)) { continue; }
		if (['data-group', 'data-drill', 'data-measure'].some(key => props[key] && !source.fields.has(props[key]))) { continue; }
		if (props['data-create'] && !policy.tables.get(props['data-create'])?.grant.actions.includes('create')) { continue; }
		if (props['data-edit'] && !source.grant.actions.includes('update')) { continue; }
		if ((props['data-shop-action'] || props['data-favorites']) && !source.grant.actions.includes('order')) { continue; }
		const field = props['data-field'];
		if (field && !(form ? source.writable.has(field) : readable(source.grant, field))) { continue; }
		if (!form && (props['data-record-part'] === 'table' || props['data-view'] === 'table')) {
			if (node.style) { node.style = visibleStyles(node.style, source.grant); }
			if (node.breakpoints) {
				node.breakpoints = Object.fromEntries(Object.entries(node.breakpoints).map(([device, style]) =>
					[device, visibleStyles(style, source.grant)]));
			}
		}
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
		...(open && page.path && { path: page.path }),
		...(open && page.hideNavigation && { hideNavigation: true }),
		...(open && page.layout && { layout: {
			...page.layout, components: visibleNodes(page.layout.components, policy, policy.tables.get(page.tableId))
		} })
	};
}

/**
 * Derive the client schema from a selected role. The server authenticates the session
 * before projection. Studio uses the same policy with a role from the current design.
 */
export function projectSchema(application, session) {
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
export function projectForms(forms, session, application) {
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

/** Use the same business constraints for form submissions, imports and transition fields. */
export function fieldIssue(field, value) {
	if (value === null || value === undefined) { return; }
	if (field.mobile && !/^1[3-9]\d{9}$/.test(value)) { return field.label + '须为中国大陆 11 位手机号'; }
	if (field.minimum !== undefined && value < field.minimum) { return field.label + '不能小于 ' + field.minimum; }
	if (field.maximum !== undefined && value > field.maximum) { return field.label + '不能大于 ' + field.maximum; }
}

/** Accept only the checkout fields used by the fulfillment view. */
export function shippingIssue(value) {
	if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) { return '请填写完整收货信息'; }
	for (const [key, label, limit] of [['recipient', '收件人', 60], ['phone', '联系电话', 32], ['address', '收货地址', 300]]) {
		if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > limit) { return label + '必填且不能超过 ' + limit + ' 字'; }
	}
	if (!/^\+?[\d ()-]+$/.test(value.phone.trim()) || value.phone.replace(/\D/g, '').length < 7) { return '请填写有效的联系电话'; }
}
