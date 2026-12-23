/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { customerApp, referencesFor, renameField, validateApplication, visitPage } from '../out/application.js';
import { exportDesign, materialize, parseDesign } from '../out/forms.js';
import { openApi } from '../out/openApi.js';
import { bindCollection } from '../out/site.js';
import { salesBoard } from '../out/starters.js';
import { issueMember } from '../runtime/access.mjs';
import { openApp } from './emittedApp.mjs';
import { endpoint } from './http.mjs';
import { workspace } from './workspaceFixture.mjs';

const path = '/api/orders';
const summary = path + '/aggregate?';
const total = summary + '$group=stage&$op=sum&$field=amount';

/** Find the binding rather than relying on a particular heading or position in the starter. */
function chart(app) {
	let selected;
	visitPage(app.site.pages[0].components[0], node => {
		if (node.props?.['data-view'] === 'chart') { selected = node; }
	});
	return selected;
}

/** Both regions contain the same stage. An observer must not infer the other region's order. */
async function setup(database) {
	const app = salesBoard();
	const [viewer, seller] = app.access.roles;
	const [north] = app.access.organizations;
	const south = { ...north, id: 'south', name: '南区' };
	const restricted = structuredClone(viewer);
	restricted.id = 'limited';
	restricted.name = '受限观察员';
	restricted.grants[2].readFields = ['code', 'stage'];
	north.roleIds = [...north.roleIds, restricted.id];
	app.access.organizations.push(south);
	app.access.roles.push(restricted);
	const design = parseDesign(JSON.parse(JSON.stringify(exportDesign(materialize(app), []))));
	const api = endpoint(database, design);
	const member = (name, role, office = north) => issueMember(database, app.access, name, office.id, role.id);
	const viewerToken = member('观察员', viewer);
	const limited = member('受限成员', restricted);
	const primary = member('北区销售', seller);
	const secondary = member('南区销售', seller, south);
	for (const [token, code] of [[primary, 'A'], [secondary, 'B']]) {
		const row = await api('/api/customers', 201, token, 'POST', { code, name: '客户' + code });
		const items = token === primary
			? [['A1', '待发货', 55, '小李'], ['A2', '待发货', 40, '小徐'], ['A3', '已取消', -5, '小徐']]
			: [['B1', '待发货', 7000, '不可见']];
		for (const [code, stage, amount, owner] of items) {
			await api(path, 201, token, 'POST', { code, stage, amount, owner, customerId: row.id });
		}
	}
	return { api, viewerToken, limited };
}

test('聚合与下钻共用授权范围，敏感字段禁止分组、比较、汇总、空值探测或返回配置', async () => {
	using database = new DatabaseSync(':memory:');
	const { api, viewerToken, limited } = await setup(database);
	assert.deepEqual(await api(total, 200, viewerToken), [
		{ key: '待发货', count: 2, value: 95 }, { key: '已取消', count: 1, value: -5 }
	]);
	for (const [op, value] of [['avg', 47.5], ['min', 40], ['max', 55]]) {
		assert.deepEqual(await api(total.replace('sum', op) + '&stage=待发货', 200, viewerToken), [{ key: '待发货', count: 2, value }]);
	}
	assert.deepEqual(await api(summary + '$group=stage&$op=count', 200, limited), [
		{ key: '待发货', count: 2, value: 2 }, { key: '已取消', count: 1, value: 1 }
	]);
	assert.deepEqual(await api(path + '?stage=待发货&owner=不可见', 200, viewerToken), []);
	assert.equal(chart(await api('/api/schema', 200, limited)), undefined);
	for (const url of [total, summary + '$group=owner&$op=count', path + '?owner=小徐', path + '?$null=amount', path + '?$select=amount']) {
		await api(url, 403, limited);
	}
	for (const url of [total + '&$group=owner', total + '&$select=code', total.replace('sum', 'median'),
		total.replace('amount', 'stage'), total.replace('sum', 'count'), path + '?$limit=201', path + '?$before=-1']) {
		await api(url, 400, viewerToken);
	}
});

test('空分组与空字符串独立，布尔键保留类型，明细游标不重不漏，过多分组不能静默截断', async () => {
	using database = new DatabaseSync(':memory:');
	const app = customerApp();
	const api = endpoint(database, materialize(app));
	const insert = database.prepare('INSERT INTO customers(code, name, phone, active) VALUES (?, ?, ?, ?)');
	for (const [code, phone, active] of [['A', null, 1], ['B', '', 0], ['C', null, 1]]) { insert.run(code, code, phone, active); }
	const root = '/api/customers';
	assert.deepEqual(await api(root + '/aggregate?$group=phone&$op=count', 200), [
		{ key: null, count: 2, value: 2 }, { key: '', count: 1, value: 1 }
	]);
	assert.deepEqual(await api(root + '/aggregate?$group=active&$op=count&$null=phone', 200), [{ key: true, count: 2, value: 2 }]);
	const page = root + '?$null=phone&$limit=1&$select=code';
	assert.deepEqual((await api(page, 200)).map(row => row.code), ['C']);
	assert.deepEqual((await api(page + '&$before=3', 200)).map(row => row.code), ['A']);
	insert.run('long', '界'.repeat(342), null, 1);
	assert.match((await api(root + '/aggregate?$group=name&$op=count', 422)).error, /1024 字节/);
	for (let i = 0; i < 198; i++) { insert.run('extra' + i, '额外客户', null, 1); }
	await api(root + '/aggregate?$group=code&$op=count', 422);
});

test('分组、下钻和数值绑定随字段改名，错误配置在导入时拒绝，切换展示方式清除图表配置', () => {
	let app = salesBoard();
	for (const [from, to] of [['stage', 'phase'], ['owner', 'manager'], ['amount', 'cost']]) {
		assert.ok(referencesFor(app, 'orders', from).some(ref => ref.includes('看板')));
		app = validateApplication(renameField(app, 'orders', from, to));
	}
	const { id, props } = chart(app);
	assert.equal(props['data-group'], 'phase');
	assert.equal(props['data-drill'], 'manager');
	assert.equal(props['data-measure'], 'cost');
	const { parameters } = openApi(app).paths['/api/orders/aggregate'].get;
	assert.deepEqual(parameters.find(item => item.name === '$field').schema.enum, ['cost']);
	for (const change of [{ 'data-drill': 'phase' }, { 'data-measure': 'manager' }, { 'data-operation': 'count' }, { 'data-chart': 'invalid' }]) {
		const copy = structuredClone(app);
		Object.assign(chart(copy).props, change);
		assert.throws(() => validateApplication(copy), /下钻字段|图表类型/);
	}
	app.site.pages[0] = bindCollection(app.site.pages[0], id, 'metric', app.tables[1]);
	assert.equal(chart(validateApplication(app)), undefined);
});

test('画布修改图表类型和统计方式，撤销恢复设置，预览中可下钻及清除', async t => {
	const { canvas, hit, click, choose, find, draft, window } = await workspace(t, salesBoard());
	await hit('.site-chart h3');
	const control = title => [...window.document.querySelectorAll('.site-inspector label')].find(item => item.textContent.startsWith(title)).querySelector('select');
	await choose(control('图表类型'), 'table');
	assert.equal(canvas().querySelector('.chart-groups').dataset.bars, 'false');
	await choose(control('统计方式'), 'count');
	assert.equal(chart(draft()).props['data-measure'], undefined);
	await click('撤销');
	assert.equal(chart(draft()).props['data-measure'], 'amount');
	await choose(control('点击分组后'), '');
	assert.equal(chart(draft()).props['data-drill'], undefined);
	await click('预览');
	await hit('.chart-entry');
	assert.ok(canvas().querySelector('.site-chart [aria-haspopup="dialog"]'));
	await hit('.chart-controls button');
	assert.equal(canvas().querySelectorAll('.chart-entry').length, 3);
	assert.ok(find('.artboard'));
});

test('生成应用分两级聚合，选中分组后才请求对应明细，点击明细进入正确记录', async t => {
	using database = new DatabaseSync(':memory:');
	const { api, viewerToken } = await setup(database);
	const requests = [];
	const document = openApp(t, async (url, ...args) => {
		if (url.startsWith(path) || url.startsWith('/api/customers')) { requests.push(new URL(url, 'https://offline.invalid/')); }
		return api(url, ...args);
	});
	const find = selector => document.querySelector(selector);
	const wait = check => t.waitFor(() => assert.ok(check(), document.body.textContent));
	const button = title => [...document.querySelectorAll('button')].find(item => item.textContent === title);
	await wait(() => find('input[name="token"]'));
	find('input[name="token"]').value = viewerToken;
	button('登录').click();
	await wait(() => find('.chart-entry strong')?.textContent === '95');
	assert.ok(requests.every(item => item.pathname.endsWith('/count') || item.pathname.endsWith('/aggregate')));
	find('.chart-entry').click();
	await wait(() => find('.chart-entry strong')?.textContent === '55');
	assert.equal(requests.at(-1).searchParams.get('stage'), '待发货');
	assert.equal(requests.at(-1).pathname, path + '/aggregate');
	find('.chart-entry').click();
	await wait(() => find('.site-chart [aria-haspopup="dialog"]'));
	const next = requests.at(-1);
	assert.equal(next.pathname, path);
	assert.equal(next.searchParams.get('owner'), '小李');
	assert.equal(next.searchParams.get('stage'), '待发货');
	assert.equal(next.searchParams.get('$select'), 'id,code,amount');
	assert.equal(find('.site-chart .chart-entry span').textContent, 'A1');
	button('返回上一级').click();
	await wait(() => find('.chart-entry strong')?.textContent === '55');
	button('清除筛选').click();
	await wait(() => find('.chart-entry strong')?.textContent === '95');
	find('.chart-entry').click();
	await wait(() => find('.chart-entry strong')?.textContent === '55');
	find('.chart-entry').click();
	await wait(() => find('.site-chart [aria-haspopup="dialog"]'));
	find('.chart-entry').click();
	await wait(() => find('dialog')?.textContent.includes('A1'));
});

test('粘贴数据严格检查行列，百分比表格允许末列留空，环形图拒绝全零', async () => {
	const { readDisplay } = await import('../out/displayData.js');
	assert.throws(() => readDisplay('columns', '区域\t数量\n华东'), /第 2 行/);
	assert.throws(() => readDisplay('area', '区域\t数量\n华东\t'), /第 2 列/);
	assert.throws(() => readDisplay('ring', '区域\t数量\n华东\t0'), /大于零/);
	assert.throws(() => readDisplay('feed', '类别\t标题\n新增\t商品'), /四列/);
	assert.deepEqual(readDisplay('table', '地区\t进度\t备注\r\n华东\t20%\t\r\n')[0].rows, [['华东', '20%', '']]);
});
