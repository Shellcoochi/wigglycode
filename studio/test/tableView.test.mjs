/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaultPage, emptyApp, tablePageId } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { recordLayout } from '../out/recordLayout.js';
import { collectionBlock, group, siteBlock, sitePage } from '../out/site.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

/** Visitors compare two views of the calendar. Only staff can open the record editor. */
function eventCalendar() {
	const app = emptyApp();
	const table = {
		id: 'events', name: '活动', x: 0, y: 0, fields: [
			{ id: 'name', label: '活动名称', type: 'text', required: true, unique: true },
			{ id: 'owner', label: '内部负责人', type: 'text', required: false, unique: false }
		]
	};
	const route = tablePageId(table.id);
	const page = defaultPage(table);
	page.filters = ['owner'];
	page.hideNavigation = true;
	page.layout = recordLayout(page, table);
	// Move query away from the form and place the create action in a separate area after the table.
	const root = page.layout.components[0];
	const [heading, records] = root.children;
	const [toolbar, grid] = records.children;
	const [query] = toolbar.children.splice(1, 1);
	const [create] = heading.children.splice(1, 1, query);
	create.props.children = '登记活动';
	root.children.push(group('operations', '操作', [create, siteBlock('button', 'calendar')]));
	grid.style = { '--table-header-bg': '#183652', '--table-actions': 'left', '--table-align-name': 'center' };
	app.tables.push(table);
	app.pages.push(page);
	const first = collectionBlock('table', table);
	first.style['--table-width-owner'] = '180px';
	const second = { ...collectionBlock('table', table), id: 'comparison' };
	const calendar = sitePage('calendar', '活动日历', [first, second, siteBlock('button', route)]);
	app.site = { pages: [calendar], accent: '#126b69', footer: '' };
	const calendarGrant = { pageId: 'calendar', actions: ['view'] };
	app.access = {
		publicRoleId: 'visitor',
		roles: [
			{ id: 'visitor', name: '访客', grants: [calendarGrant, { pageId: route, actions: ['view'], readFields: ['name'] }] },
			{ id: 'staff', name: '运营', grants: [calendarGrant, { pageId: route, actions: ['view', 'open', 'create', 'update'] }] }
		],
		organizations: [{ id: 'office', name: '活动中心', roleIds: ['staff'] }]
	};
	return materialize(app);
}

test('同页两个表格独立查询翻页，运营从移动后的按钮登记活动，访客只能看公开列', async t => {
	using database = new DatabaseSync(':memory:');
	const design = eventCalendar();
	const api = endpoint(database, design);
	const token = issueMember(database, design.app.access, '小林', 'office', 'staff');
	for (let id = 1; id <= 31; id++) {
		await api('/api/events', 201, token, 'POST', { name: '场次' + id, owner: '活动组' });
	}
	const document = openApp(t, api);
	const find = selector => document.querySelector(selector);
	const button = (title, parent = document) => [...parent.querySelectorAll('button')].find(item => item.textContent === title);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	const first = () => find('[data-renderer-id="collection-table"]');
	const second = () => find('[data-renderer-id="comparison"]');
	const name = parent => parent?.querySelector('td[data-column="name"]')?.textContent;
	await wait(() => name(first()) === '场次31' && name(second()) === '场次31');
	assert.equal(first().querySelector('[data-renderer-id]'), null);
	assert.equal(first().style.getPropertyValue('--table-width-owner'), '');
	assert.equal(find('[data-column="owner"], input[name="owner"], [data-page], [data-create]'), null);
	assert.equal(button('编辑'), undefined);
	button('下一页', first()).click();
	await wait(() => name(first()) === '场次1');
	second().querySelector('input[name="q"]').value = '场次25';
	button('查询', second()).click();
	await wait(() => name(second()) === '场次25');
	assert.equal(name(first()), '场次1');
	assert.equal(second().querySelectorAll('tbody tr').length, 1);

	button('成员登录').click();
	await wait(() => find('input[name="token"]'));
	find('input[name="token"]').value = token;
	button('登录').click();
	await wait(() => first()?.querySelector('td[data-column="owner"]'));
	assert.equal(first().style.getPropertyValue('--table-width-owner'), '180px');
	find('[data-page="table:events"]').click();
	await wait(() => find('.record-full tbody tr'));
	assert.equal(find('.site-header'), null);
	assert.equal(find('.record-table').style.getPropertyValue('--table-header-bg'), '#183652');
	assert.equal(find('th').textContent, '操作');
	assert.equal(find('.page-heading [data-record-part="query"]').form, find('.record-filters'));
	find('[data-renderer-id="operations"] [data-create]').click();
	await wait(() => find('dialog input[name="name"]'));
	find('dialog input[name="name"]').value = '夜场分享';
	find('dialog input[name="owner"]').value = '运营组';
	find('dialog button[type="submit"]').click();
	await wait(() => name(document) === '夜场分享');
	find('.record-filters input[name="owner"]').value = '运营组';
	button('查询').click();
	await wait(() => document.querySelectorAll('tbody tr').length === 1);
	assert.equal(name(document), '夜场分享');
	await api('/api/events', 201, token, 'POST', { name: '夏日市集', owner: '运营组' });
	button('刷新列表').click();
	await wait(() => name(document) === '夏日市集');
	assert.equal(document.querySelectorAll('tbody tr').length, 2);
	assert.equal(find('.record-filters input[name="owner"]').value, '运营组');
	button('清除筛选').click();
	await wait(() => document.querySelectorAll('tbody tr').length === 30);
	assert.equal(find('.record-filters input[name="owner"]').value, '');
	find('[data-page="calendar"]').click();
	await wait(() => name(first()) === '夏日市集');
	button('退出登录').click();
	await wait(() => button('成员登录') && name(second()) === '夏日市集');
	assert.equal(find('[data-column="owner"], input[name="owner"], [data-page]'), null);
	assert.doesNotMatch(document.body.textContent, /运营组|活动组/);
});
