/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyApplicationOperations, customerApp, emptyApp } from '../out/application.js';
import { modelContext } from '../out/applicationAI.js';
import { expenseApproval } from '../out/starters.js';
import { portalTemplate } from '../out/site.js';
import { findNode } from '../out/pageModel.js';

test('AI 按字段顺序生成可编辑卡片，保留后台配置且禁止把绑定值改成文案', () => {
	const base = customerApp();
	const create = { type: 'createCardPage', id: 'directory', name: '通讯录', tableId: 'customers', fields: ['name', 'phone'] };
	const { app, summary } = applyApplicationOperations(base, [create]);
	const list = app.site.pages[0].components[0].children[0];
	assert.deepEqual(list.children.slice(0, -1).map(item => item.props['data-field']), ['name', 'phone']);
	assert.equal(list.children.at(-1).props['data-detail'], true);
	assert.deepEqual(app.pages, base.pages);
	assert.match(summary[0], /客户名称、联系电话.*详情/);
	assert.throws(() => applyApplicationOperations(app, [
		{ type: 'setPageText', pageId: create.id, nodeId: list.children[0].id, text: '改写记录' }
	]), /静态文本/);
	assert.throws(() => applyApplicationOperations(base, [{ ...create, fields: ['name', 'name'] }]), /重复/);
	assert.throws(() => applyApplicationOperations(base, [{ ...create, fields: ['invalid'] }]), /没有字段/);
});

test('门户方案可在一次操作中新建相互链接的页面，保留已有节点与数据', () => {
	const home = { type: 'createPage', id: 'home', name: '首页', sections: [
		{ heading: '介绍', body: '第一段', link: { label: '作品', pageId: 'work' } }
	] };
	const work = { type: 'createPage', id: 'work', name: '作品', sections: [
		{ heading: '项目', body: '第二段', link: { label: '首页', pageId: 'home' } }
	] };
	assert.throws(() => applyApplicationOperations(emptyApp(), [home]), /链接/);
	const { app } = applyApplicationOperations(emptyApp(), [home, work]);
	assert.equal(app.tables.length, 0);
	assert.equal(app.site.pages.length, 2);
	const change = { type: 'setPageText', pageId: 'home', nodeId: 'section_0_title', text: '新标题' };
	const updated = applyApplicationOperations(app, [change]).app;
	assert.equal(findNode(change.nodeId, updated.site.pages[0].components).props.children, '新标题');
	assert.equal(findNode(change.nodeId, app.site.pages[0].components).props.children, '介绍');
	assert.deepEqual(app.site.pages[1], updated.site.pages[1]);
	assert.throws(() => applyApplicationOperations(app, [{ ...change, nodeId: 'root' }]), /静态文本/);
});

test('模型上下文只有可编辑的文字和结构，不发送插图、流程角色或组织', () => {
	const app = { ...expenseApproval(), site: portalTemplate() };
	const prompt = JSON.stringify(modelContext(app));
	assert.match(prompt, /headline/);
	assert.doesNotMatch(prompt, /image\/svg|roleId|organizations|dataSources|workflow|grants/);
	const { app: updated } = applyApplicationOperations(app, [
		{ type: 'setPageText', pageId: 'home', nodeId: 'headline', text: '新文案' }
	]);
	assert.deepEqual(updated.access, app.access);
	assert.deepEqual(updated.tables, app.tables);
	assert.throws(() => applyApplicationOperations(app, [{ type: 'setRole', name: '总监' }]));
});
