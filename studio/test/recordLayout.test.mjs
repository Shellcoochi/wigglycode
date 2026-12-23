/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	applyApplicationOperations, changeColumnField, defaultPage, emptyApp, referencesFor, renameField, validateApplication
} from '../out/application.js';
import { modelContext } from '../out/applicationAI.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { applyPageOperations, findNode } from '../out/pageModel.js';
import { moveIssue } from '../out/placement.js';
import { recordLayout, recordPart } from '../out/recordLayout.js';
import { bindCollection, collectionBlock, siteBlock, sitePage } from '../out/site.js';
import { projectSchema } from '../runtime/projection.mjs';

/** Start with two independent data sources, without any website or management templates. */
function bookings() {
	const app = emptyApp();
	app.tables.push({
		id: 'bookings', name: '场地申请', x: 30, y: 30, fields: [
			{ id: 'title', label: '主题', type: 'text', required: true, unique: false },
			{ id: 'cost', label: '预算', type: 'number', required: false, unique: false }
		]
	}, {
		id: 'employees', name: '员工', x: 420, y: 30, fields: [
			{ id: 'name', label: '姓名', type: 'text', required: true, unique: false }
		]
	});
	app.pages = app.tables.map(defaultPage);
	return app;
}

test('管理页首次编辑使用稳定节点，跨容器移动和清空设计都可以原样导出', () => {
	const app = bookings();
	const page = app.pages[0];
	const layout = recordLayout(page, app.tables[0]);
	assert.deepEqual(recordLayout(page, app.tables[0]), layout);
	assert.equal('layout' in page, false);
	page.layout = applyPageOperations(layout, [
		{ type: 'move', id: 'create', parentId: 'toolbar', index: 0 },
		{ type: 'insert', parentId: 'root', index: 0, node: siteBlock('paragraph', '') }
	]);
	const restored = parseDesign(exportDesign(materialize(app), [])).app;
	assert.equal(findNode('toolbar', restored.pages[0].layout.components).children[0].props['data-create'], 'bookings');
	assert.equal('layout' in restored.pages[1], false);
	page.layout.components[0].children = [];
	const cleared = parseDesign(exportDesign(materialize(app), [])).app;
	assert.deepEqual(recordLayout(cleared.pages[0], cleared.tables[0]).components[0].children, []);
});

test('列表部件有明确页面作用域，不能移入记录卡片或改变绑定目标', () => {
	const app = bookings();
	const layout = recordLayout(app.pages[0], app.tables[0]);
	const card = collectionBlock('cards', app.tables[1]);
	layout.components[0].children.push(card);
	app.pages[0].layout = layout;
	assert.match(moveIssue(layout, { kind: 'move', id: 'toolbar' }, card.id), /列表组件/);
	const invalid = (change, pattern) => {
		const attempt = structuredClone(app);
		change(attempt.pages[0].layout);
		assert.throws(() => validateApplication(attempt), pattern);
	};
	for (const part of ['filters', 'table']) {
		invalid(item => item.components[0].children.push({ ...recordPart(part), id: 'copy' }), /只能放置一个/);
	}
	invalid(item => findNode(card.id, item.components).children.push({ ...recordPart('reset'), id: 'copy' }), /普通容器/);
	invalid(item => { findNode('query', item.components).props['data-create'] = 'bookings'; }, /操作不匹配/);
	invalid(item => { findNode('reset', item.components).props['data-record-part'] = 'destroy'; }, /未知列表组件/);
	invalid(item => { findNode('filters', item.components).bindings = { 'data-record-part': { type: 'static' } }; }, /固定的目标/);
	invalid(item => { findNode('heading', item.components).instanceOf = 'shared'; }, /共享组件/);
	app.site = { pages: [sitePage('home', '首页', [recordPart('table')])], accent: '#126958', footer: '' };
	assert.throws(() => validateApplication(app), /管理页面/);
});

/** The inline table and the management table both bind to the same fields, with independent styles. */
function styledBookings() {
	const app = bookings();
	const page = app.pages[0];
	page.hideNavigation = true;
	page.layout = recordLayout(page, app.tables[0]);
	const embedded = collectionBlock('table', app.tables[0]);
	app.site = { pages: [sitePage('home', '首页', [embedded])], accent: '#126958', footer: '' };
	for (const node of [embedded, findNode('table', page.layout.components)]) {
		node.style = { ...node.style, '--table-width-cost': '144px', '--table-header-bg': '#304050' };
		node.breakpoints = { mobile: { '--table-width-cost': null, '--table-align-cost': 'right' } };
	}
	return validateApplication(app);
}

test('普通页面和管理页中的列样式跟随字段，绑定别的表或删除字段后移除专属样式', () => {
	const app = styledBookings();
	const next = validateApplication(renameField(app, 'bookings', 'cost', 'budget'));
	assert.doesNotMatch(JSON.stringify(next), /-cost/);
	assert.equal(findNode('table', next.pages[0].layout.components).breakpoints.mobile['--table-width-budget'], null);
	assert.equal(findNode('collection-table', next.site.pages[0].components).style['--table-width-budget'], '144px');
	const rebound = bindCollection(next.site.pages[0], 'collection-table', 'table', next.tables[1]);
	assert.doesNotMatch(JSON.stringify(rebound), /-budget/);
	assert.equal(findNode('collection-table', rebound.components).style['--table-header-bg'], '#304050');
	changeColumnField(next, 'bookings', 'budget');
	assert.doesNotMatch(JSON.stringify(next), /-budget/);
	findNode('collection-table', next.site.pages[0].components).style['--table-width-missing'] = '80px';
	assert.throws(() => validateApplication(next), /没有字段 missing/);
});

test('只有数据访问权时保留前台表格，隐藏管理布局、不可读列的样式和未授权操作', () => {
	const app = styledBookings();
	app.pages[0].layout.components[0].children.push(
		collectionBlock('cards', app.tables[1]), siteBlock('button', 'table:employees')
	);
	const bookings = { pageId: 'table:bookings', actions: ['view'], readFields: ['title'] };
	const session = { grants: [{ pageId: 'home', actions: ['view'] }, bookings] };
	const publicView = projectSchema(validateApplication(app), session);
	assert.equal(publicView.pages[0].layout, undefined);
	assert.equal(publicView.pages[0].hideNavigation, undefined);
	assert.equal(findNode('collection-table', publicView.site.pages[0].components).style['--table-header-bg'], '#304050');
	assert.doesNotMatch(JSON.stringify(publicView), /cost/);
	bookings.actions.push('open');
	const member = projectSchema(app, session);
	assert.equal(member.pages[0].hideNavigation, true);
	assert.deepEqual(member.pages[0].columns, ['title']);
	assert.ok(findNode('table', member.pages[0].layout.components));
	assert.doesNotMatch(JSON.stringify(member), /cost|employees|data-create/);
	bookings.actions.push('create');
	assert.ok(findNode('create', projectSchema(app, session).pages[0].layout.components));
	assert.match(JSON.stringify(app), /--table-width-cost/);
});

test('管理页的跨表数据卡片支持字段改名，调整页面绑定不会外发或覆盖自定义布局', () => {
	const app = bookings();
	const page = app.pages[0];
	const binding = { ...page, columns: ['title'] };
	page.layout = recordLayout(page, app.tables[0]);
	page.hideNavigation = true;
	page.layout.components[0].children.push(collectionBlock('cards', app.tables[1]));
	assert.ok(referencesFor(app, 'employees', 'name').some(reference => reference.includes('数据卡片')));
	const next = validateApplication(renameField(app, 'employees', 'name', 'staffName'));
	assert.match(JSON.stringify(next.pages[0].layout), /"data-field":"staffName"/);
	assert.equal(modelContext(next).pages[0].layout, undefined);
	const updated = applyApplicationOperations(next, [{ type: 'setPage', page: binding }]).app.pages[0];
	assert.deepEqual(updated.columns, ['title']);
	assert.equal(updated.hideNavigation, true);
	assert.deepEqual(updated.layout, next.pages[0].layout);
	assert.throws(() => applyApplicationOperations(next, [{ type: 'patchPage', tableId: 'bookings', patch: { layout: page.layout } }]));
	assert.throws(() => applyApplicationOperations(next, [
		{ type: 'setFieldLabel', tableId: 'employees', fieldId: 'staffName', label: '成员姓名' }
	], { kind: 'table', tableId: 'employees' }), /范围外的管理页面/);
});
