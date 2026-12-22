/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { customerApp, emptyApp } = require('../out/application.js');
const { exportDesign, materialize, parseDesign, parseDesignArchive, portable } = require('../out/forms.js');

/** The connection is private. Its identifier and the components referring to it are design data. */
function independent(id) {
	return {
		meta: { id, name: '独立页面 ' + id, version: '1.0.0' },
		variables: [{ id: 'heading', name: 'heading', type: 'string', defaultValue: '客户动态' }],
		dataSources: [{
			id: 'activity', name: '动态', type: 'api',
			config: {
				url: 'https://example.invalid/private-url', headers: { Authorization: 'private-key' },
				params: { tenant: 'private-tenant' }, data: { rows: [{ title: 'private-row' }] }
			}
		}],
		components: [{
			id: 'root', componentName: 'Container', isContainer: true, children: [{
				id: 'heading', componentName: 'Text', bindings: { children: { type: 'variable', variablePath: 'heading' } }
			}, {
				id: 'latest', componentName: 'Text', style: { padding: 12 },
				bindings: { children: { type: 'datasource', datasourceId: 'activity', dataPath: 'rows[0].title' } }
			}]
		}]
	};
}

test('无数据表时独立页面仍可往返，导出和导入都移除连接及样本，原文档不变', () => {
	const design = materialize(emptyApp());
	const pages = [independent('welcome'), independent('news')];
	const original = structuredClone(pages);
	const archive = exportDesign(design, pages);
	assert.equal(archive.format, 'wiggly-design/2');
	assert.doesNotMatch(JSON.stringify(archive), /private-/);
	const restored = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	assert.deepEqual(restored.design, design);
	assert.deepEqual(restored.pages, archive.pages);
	assert.deepEqual(restored.pages[0].components, original[0].components);
	assert.deepEqual(restored.pages[0].variables, original[0].variables);
	assert.deepEqual(restored.pages[0].dataSources[0].config, {});
	assert.deepEqual(parseDesignArchive({ ...archive, pages }), restored);
	assert.deepEqual(pages, original);
});

test('保持清单中独立页和历史布局的相对位置，就地替换活动表单并追加新表单', () => {
	const design = materialize(customerApp());
	const stale = structuredClone(design.forms.followups);
	stale.meta.name = '旧的跟进布局';
	design.forms.followups.meta.name = '最新跟进布局';
	design.forms.followups.dataSources = independent('local').dataSources;
	const pages = [independent('intro'), stale, independent('form_removed'), independent('help')];
	const original = structuredClone({ design, pages });
	const archive = exportDesign(design, pages);
	assert.deepEqual(archive.pages.map(page => page.meta.id), ['intro', 'form_followups', 'form_removed', 'help', 'form_customers']);
	assert.equal(archive.pages[1].meta.name, '最新跟进布局');
	assert.doesNotMatch(JSON.stringify(archive), /private-/);
	const restored = parseDesignArchive(JSON.parse(JSON.stringify(archive)));
	assert.deepEqual(restored.design, portable(design));
	assert.deepEqual(Object.keys(restored.design.forms), ['customers', 'followups']);
	assert.deepEqual(exportDesign(restored.design, restored.pages), archive);
	assert.deepEqual(parseDesign(archive), restored.design);
	assert.deepEqual({ design, pages }, original);
});

test('兼容旧版表单包，使用应用页面顺序并保留原解析入口', () => {
	const { app, forms } = materialize(customerApp());
	forms.customers.dataSources = independent('private').dataSources;
	const input = { format: 'wiggly-design/1', app, forms: { followups: forms.followups, customers: forms.customers } };
	const restored = parseDesignArchive(input);
	assert.deepEqual(restored.pages.map(page => page.meta.id), ['form_customers', 'form_followups']);
	assert.deepEqual(parseDesign(input), restored.design);
	assert.doesNotMatch(JSON.stringify(restored), /private-/);
	assert.equal(input.forms.customers.dataSources[0].config.headers.Authorization, 'private-key');
});

test('拒绝未知版本、错误结构、缺失和错配的表单，不能静默生成替代布局', () => {
	const design = materialize(customerApp());
	const { app, forms } = design;
	const legacy = { format: 'wiggly-design/1', ...design };
	const archive = exportDesign(design, []);
	for (const input of [
		null, { ...archive, format: 'unknown' }, { ...archive, pages: {} }, { ...archive, pages: [null] },
		{ ...archive, pages: [forms.customers] }, { ...archive, forms },
		{ ...legacy, forms: [] }, { ...legacy, forms: { customers: forms.customers } },
		{ ...legacy, forms: { ...forms, customers: null } },
		{ ...legacy, forms: { ...forms, customers: forms.followups } },
		{ ...legacy, forms: { ...forms, extra: independent('extra') } }
	]) {
		assert.throws(() => parseDesignArchive(input));
	}
	assert.throws(() => exportDesign({ app, forms: { followups: forms.followups } }, archive.pages), /缺少表单/);
});

test('页面 ID 必须存在且跨大小写唯一，新增表单也要检查文件名冲突', () => {
	const design = materialize(emptyApp());
	const archive = exportDesign(design, [independent('Home')]);
	for (const id of ['Home', 'home', '../other', '']) {
		const pages = [...archive.pages, independent(id)];
		assert.throws(() => parseDesignArchive({ ...archive, pages }));
		assert.throws(() => exportDesign(design, pages));
	}
	const missing = independent('page');
	delete missing.meta.id;
	assert.throws(() => parseDesignArchive({ ...archive, pages: [missing] }));
	assert.throws(() => exportDesign(materialize(customerApp()), [independent('Form_Customers')]), /重复/);
});

test('独立页面校验数据绑定，表单完整检查输入和提交按钮', () => {
	const bad = independent('broken');
	bad.components[0].children[1].bindings.children.datasourceId = 'unknown';
	assert.throws(() => parseDesignArchive({ format: 'wiggly-design/2', app: emptyApp(), pages: [bad] }), /不存在的数据源/);
	for (const id of ['field_code', 'submit']) {
		const design = materialize(customerApp());
		const root = design.forms.customers.components[0];
		root.children = root.children.filter(node => node.id !== id);
		assert.throws(() => parseDesignArchive({ format: 'wiggly-design/1', ...design }), /输入绑定/);
		assert.throws(() => parseDesignArchive({ format: 'wiggly-design/2', app: design.app, pages: Object.values(design.forms) }), /输入绑定/);
		assert.throws(() => exportDesign(design, []), /输入绑定/);
	}
});
