/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { defaultPage, emptyApp } from '../out/application.js';
import { snapshot } from '../out/applicationProject.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { buildSource } from '../out/generation.js';
import { planImport } from '../out/projectImport.js';
import { blankSitePage, cardPage, collectionBlock, group, siteBlock } from '../out/site.js';
import { writeStarter } from '../out/start.js';
import { contentStudio } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';

test('空白工程的活动门户共享首屏，单组卡片独立翻页，场地标题和分组看板保留完整数据', async t => {
	using database = new DatabaseSync(':memory:');
	const app = emptyApp();
	app.tables.push({
		id: 'venues', name: '场地', x: 32, y: 32, fields: [
			{ id: 'name', label: '场地名称', type: 'text', required: true, unique: false }
		]
	}, {
		id: 'events', name: '活动', x: 394, y: 32, fields: [
			{ id: 'title', label: '活动主题', type: 'text', required: true, unique: false },
			{ id: 'speaker', label: '主讲人', type: 'text', required: true, unique: false },
			{ id: 'venueId', label: '场地', type: 'reference', reference: 'venues', required: true, unique: false }
		]
	});
	const [venues, events] = app.tables;
	app.pages = app.tables.map(defaultPage);
	const home = cardPage('开放日', events, ['title', 'venueId'], 'home');
	home.components[0].children.unshift({ ...collectionBlock('cards', venues), id: 'venues' });
	home.components[0].children.push(
		{ ...collectionBlock('cards', events, undefined, ['speaker']), id: 'speakers' },
		collectionBlock('metric', events)
	);
	const schedule = cardPage('分场安排', events, ['title'], 'schedule');
	schedule.components[0].children.push(collectionBlock('board', events, 'venueId'));
	app.site = { pages: [home, schedule], accent: '#136e65', footer: '' };
	const api = endpoint(database, materialize(app));
	for (let id = 1; id <= 14; id++) {
		await api('/api/venues', 201, undefined, 'POST', { name: id === 1 ? '湖畔草坪' : '会议室' + id });
	}
	for (let id = 1; id <= 25; id++) {
		await api('/api/events', 201, undefined, 'POST', { title: '讲座' + id, speaker: '嘉宾' + id, venueId: 1 });
	}
	const requests = [];
	const document = openApp(t, (path, ...args) => {
		requests.push(new URL(path, 'https://offline.invalid/'));
		return api(path, ...args);
	});
	const find = selector => document.querySelector(selector);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	const list = () => find('[data-renderer-id="collection-cards"]');
	const button = label => [...list().querySelectorAll('.record-pager button')].find(item => item.textContent === label);
	const first = id => wait(() => list()?.querySelector('.site-card-item')?.dataset.recordId === String(id));
	const visits = path => requests.filter(url => url.pathname === path);
	await first(25);
	assert.equal(list().querySelectorAll('.site-card-item').length, 12);
	assert.match(list().textContent, /湖畔草坪/);
	assert.equal(find('.site-metric strong').textContent, '25');
	assert.equal(visits('/api/events').length, 1);
	const params = visits('/api/events')[0].searchParams;
	assert.equal(params.get('$limit'), '13');
	assert.equal(params.get('$select'), 'id,title,venueId,speaker');
	assert.equal(visits('/api/venues')[0].searchParams.has('$limit'), false);
	button('下一页').click();
	await first(13);
	assert.equal(visits('/api/events').at(-1).searchParams.get('$before'), '14');
	assert.equal(find('[data-renderer-id="speakers"] .site-card-item').dataset.recordId, '25');
	button('下一页').click();
	await first(1);
	assert.equal(list().querySelectorAll('.site-card-item').length, 1);
	assert.equal(button('下一页').disabled, true);
	button('上一页').click();
	await first(13);
	button('首页').click();
	await first(25);
	assert.equal(visits('/api/events').length, 4);
	assert.equal(visits('/api/events/count').length, 1);
	assert.equal(visits('/api/venues').length, 1);
	button('下一页').click();
	await first(13);
	list().querySelector('button[data-detail]').click();
	await wait(() => find('dialog h3')?.textContent === '讲座13');
	find('dialog button[title="关闭"]').click();
	await wait(() => !find('dialog'));
	find('nav a[href="#/schedule"]').click();
	await wait(() => document.querySelectorAll('.site-board .site-card').length === 25);
	assert.equal(visits('/api/events').at(-1).searchParams.has('$limit'), false);
});

/** Keep the public homepage grant while replacing the starter content with two independent article layouts. */
function layoutArticles(app) {
	const [articles] = app.tables;
	const home = cardPage('首页', articles, ['title', 'category'], app.site.pages[0].meta.id);
	const internal = blankSitePage('编辑指南');
	const editor = app.access.roles.find(role => role.grants.some(grant => grant.actions.includes('create')));
	editor.grants.push({ pageId: internal.meta.id, actions: ['view'] });
	const [headlines] = home.components[0].children;
	const [title, category, detail] = headlines.children;
	headlines.children = [
		category, group('story', '文章', [title, detail, siteBlock('button', internal.meta.id)])
	];
	const authors = collectionBlock('cards', articles, undefined, ['author']);
	authors.id = 'authors';
	authors.props['data-columns'] = 2;
	home.meta.path = 'journal/home';
	internal.meta.path = 'staff/help';
	home.components[0].children.push(authors, collectionBlock('metric', articles));
	app.site.pages = [home, internal];
}

/** Run the delivered bundle as a guest. Only the network hop and missing browser APIs are simulated. */
function loadGuestPage(t, files, api) {
	const { window } = new JSDOM(files['public/index.html'], { runScripts: 'outside-only', url: 'https://offline.invalid/' });
	t.after(() => window.close());
	window.scrollTo = () => {};
	window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	window.fetch = async (path, { method = 'GET', headers }) => {
		assert.equal(method, 'GET');
		assert.equal(headers.has('authorization'), false);
		return Response.json(await api(path, 200));
	};
	window.eval(files['public/app.js']);
	return window.document;
}

test('卡片经保存、重开、跨工程导入和生成后保留独立排版，访客从第二条记录打开最新详情', async t => {
	using source = mkdtempDisposableSync(join(tmpdir(), 'cards-source-'));
	using target = mkdtempDisposableSync(join(tmpdir(), 'cards-target-'));
	await writeStarter(source.path, contentStudio());
	const session = await snapshot(source.path);
	const edited = structuredClone(session.app);
	layoutArticles(edited);
	await session.save(session.prepare(edited));
	const reopened = await snapshot(source.path);
	assert.deepEqual(reopened.app.site, edited.site);

	const archive = exportDesign(reopened.prepare(reopened.app), reopened.pages);
	const incoming = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	await writeStarter(target.path, emptyApp());
	const destination = await snapshot(target.path);
	await destination.save(incoming.design, planImport(destination.pages, incoming.pages));
	const imported = await snapshot(target.path);
	const { files } = await buildSource(join(import.meta.dirname, '..'), process.execPath, join(target.path, 'build'),
		imported.projectId, imported.prepare(imported.app));
	const app = JSON.parse(files['application.json']);
	assert.deepEqual(app.site, edited.site);

	using database = new DatabaseSync(':memory:');
	const api = endpoint(database, { app, forms: JSON.parse(files['public/forms.json']) });
	const [organization] = app.access.organizations;
	const editor = issueMember(database, app.access, '编辑', organization.id, organization.roleIds[0]);
	const reviewer = issueMember(database, app.access, '审核人', organization.id, organization.roleIds[1]);
	async function publish(id, version) {
		const path = '/api/articles/' + id + '/versions';
		await api(path, 200, editor, 'POST', { version, action: 'submit' });
		await api(path, 200, reviewer, 'POST', { version, action: 'approve' });
	}
	assert.deepEqual((await api('/api/schema', 200, editor)).site, edited.site);
	for (const number of [1, 2, 3]) {
		await api('/api/articles', 201, editor, 'POST', {
			title: '游记' + number, category: '栏目' + number, author: '作者' + number, body: '正文' + number
		});
		await publish(number, 1);
	}
	const paths = [];
	const document = loadGuestPage(t, files, (path, status) => {
		paths.push(path);
		return api(path, status);
	});
	await t.waitFor(() => assert.equal(document.querySelectorAll('.site-card-item').length, 6, document.body.textContent));
	assert.doesNotMatch(document.querySelector('nav').textContent, /编辑指南/);
	assert.equal(document.querySelector('nav a').hash, '#/journal/home');
	assert.equal(document.querySelector('.site-metric strong').textContent, '3');
	assert.equal(paths.filter(path => path === '/api/articles/count').length, 1);
	const lists = paths.filter(path => path.startsWith('/api/articles?'));
	assert.equal(lists.length, 1);
	assert.equal(new URL(lists[0], document.URL).searchParams.get('$select'), 'id,category,title,author');
	const [headline, author] = document.querySelectorAll('[data-record-id="2"]');
	assert.equal(headline.querySelector('[data-renderer-id="story"] [data-field="title"]').textContent, '游记2');
	assert.equal(headline.querySelector('[data-page], [data-field="author"]'), null);
	assert.equal(author.querySelector('[data-field="author"]').textContent, '作者2');
	assert.equal(author.querySelector('[data-field="title"]'), null);

	// Change the record after rendering to distinguish the detail request from the cached list row.
	await api('/api/articles/2', 200, editor, 'PATCH', { $version: 1, body: '修订后的第二篇正文' });
	assert.equal((await api('/api/articles/2', 200)).body, '正文2');
	await publish(2, 2);
	headline.querySelector('button[data-detail]').click();
	await t.waitFor(() => assert.ok(document.querySelector('dialog[open] dl'), document.body.textContent));
	const dialog = document.querySelector('dialog[open]');
	assert.equal(dialog.querySelector('h3').textContent, '游记2');
	assert.match(dialog.querySelector('dl').textContent, /修订后的第二篇正文/);
	assert.equal(dialog.querySelector('.identity button'), null);
});
