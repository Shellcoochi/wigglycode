/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerApp, emptyApp, tablePageId, validateApplication } from '../out/application.js';
import { exportDesign, materialize, parseDesignArchive } from '../out/forms.js';
import { applyPageOperations, findNode, validatePage } from '../out/pageModel.js';
import { bindCollection, blankSitePage, collectionBlock, portalTemplate, siteBlock } from '../out/site.js';

test('无表门户直接通过工程校验，封面、插画、导航与排列在设计包往返后保持一致', () => {
	const app = validateApplication({ ...emptyApp(), site: portalTemplate() });
	const design = materialize(app);
	assert.deepEqual(design.forms, {});
	const archive = exportDesign(design, []);
	const { design: restored } = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	assert.deepEqual(restored, design);
	const [home, work, about] = restored.app.site.pages;
	assert.equal(findNode('explore', home.components).props['data-page'], work.meta.id);
	assert.equal(findNode('about-us', work.components).props['data-page'], about.meta.id);
	assert.equal(findNode('go-home', about.components).props['data-page'], home.meta.id);
	assert.match(findNode('cover', home.components).props.src, /^data:image\/svg\+xml,/);
});

test('空白页可按次序添加、编辑和移动物料，链接同时支持站内页与业务页', () => {
	const app = customerApp();
	const page = blankSitePage('项目简介');
	const second = blankSitePage('项目介绍');
	assert.notEqual(page.meta.id, second.meta.id);
	const blocks = ['heading', 'paragraph', 'image', 'button', 'group'];
	const edited = applyPageOperations(page, [
		...blocks.map(kind => ({ type: 'insert', parentId: 'root', node: siteBlock(kind, second.meta.id) })),
		{ type: 'update', id: 'heading', patch: { props: { children: '关于新展览' } } },
		{ type: 'move', id: 'photo', parentId: 'container', index: 0 },
		{ type: 'update', id: 'button', patch: { props: { 'data-page': tablePageId(app.tables[0].id) } } },
		{ type: 'remove', id: 'paragraph' }
	]);
	assert.deepEqual(page.components[0].children, []);
	assert.deepEqual(edited.components[0].children.map(item => item.id), ['heading', 'button', 'container']);
	assert.equal(findNode('heading', edited.components).props.children, '关于新展览');
	assert.equal(findNode('container', edited.components).children[0].id, 'photo');
	validateApplication({ ...app, site: { pages: [edited, second], accent: '#1f5c52', footer: '' } });
});

test('数据区块切换表或视图时清除旧的分组字段，原始页面与区块布局不变', () => {
	const app = customerApp();
	const [customers, followups] = app.tables;
	const page = blankSitePage('统计');
	const board = collectionBlock('board', customers, 'active');
	const added = applyPageOperations(page, [{ type: 'insert', parentId: 'root', node: board }]);
	const summary = applyPageOperations(added, [
		{ type: 'insert', parentId: 'root', node: collectionBlock('metric', customers) }
	]);
	const site = { pages: [summary], accent: '#1f5c52', footer: '' };
	validateApplication({ ...app, site });
	const rebound = bindCollection(added, board.id, 'board', followups, 'owner');
	const before = findNode(board.id, added.components);
	assert.equal(before.props['data-group'], 'active');
	assert.equal(findNode(board.id, rebound.components).props['data-group'], 'owner');
	for (const view of ['metric', 'cards']) {
		const result = bindCollection(rebound, board.id, view, followups);
		const block = findNode(board.id, result.components);
		assert.deepEqual(block.style, before.style);
		assert.equal(block.props['data-collection'], followups.id);
		assert.equal(block.props['data-view'], view);
		assert.equal(Object.hasOwn(block.props, 'data-group'), false);
		validateApplication({ ...app, site: { ...site, pages: [result] } });
	}
	assert.throws(() => bindCollection(page, 'root', 'cards', customers), /数据区块/);
	assert.deepEqual(validatePage(added), added);
});
