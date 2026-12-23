/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import assert from 'node:assert/strict';
import { emptyApp } from '../out/application.js';
import { workspace } from './workspaceFixture.mjs';

/** Use only visible palette items and inspectors. IDs below come from the rendered selection. */
export async function buildSpaces(t) {
	const editor = await workspace(t, emptyApp());
	const { window, click, find, edit, choose, draft, canvas, hit } = editor;
	const press = element => window.simulate(() => element.click());
	const label = name => [...find('.site-inspector').querySelectorAll('label')].find(item => item.textContent.startsWith(name));
	const set = (name, value) => edit(label(name).querySelector('input'), String(value));
	const color = (name, value) => edit(find('[aria-label="' + name + '色值"]'), value);
	const id = () => canvas().querySelector('[data-selected]').dataset.rendererId;
	const material = kind => press(find('[data-material="' + kind + '"]'));
	const select = key => hit('[data-renderer-id="' + key + '"]');
	const width = value => edit(find('.layout-dimension input'), String(value));
	const create = async (name, value) => {
		await click(name);
		await edit(find('dialog input'), value);
		await press(find('dialog button[type=submit]'));
	};
	const text = async (key, value, size, ink) => {
		await material(key);
		const selected = canvas().querySelector('[data-selected]');
		await window.simulate(() => selected.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })));
		const input = canvas().querySelector('[aria-label="编辑画布文字"]');
		assert.ok(input);
		await edit(input, value);
		await window.simulate(() => input.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })));
		assert.equal(selected.textContent, value);
		await set('字号', size);
		await color('文字颜色', ink);
	};
	await create('修改应用名称', '栖岸空间');
	await create('添加页面', '预约中心');
	await choose(find('[aria-label="当前页面页头"]'), 'hidden');
	await press(label('全宽画布').querySelector('input'));
	await color('页面背景', 'f3f5f9');
	await set('内边距', 0);
	await set('间距', 0);

	// Make a page header and an asymmetric workspace from nested containers.
	await material('row');
	const header = id();
	await set('内边距', 24);
	await color('背景色', '162b47');
	await choose(label('水平分布').querySelector('select'), 'space-between');
	await text('paragraph', '栖岸空间   /   QIAN  STUDIO', 17, 'ffffff');
	await choose(find('.layout-dimension select'), 'fit-content');
	await select('root');
	await material('two');
	const split = id();
	const [rail, main] = [...canvas().querySelectorAll('[data-selected] > [data-renderer-id]')].map(item => item.dataset.rendererId);
	await set('间距', 0);
	await select(rail);
	await width(238);
	await set('内边距', 24);
	await set('最小高度', 680);
	await color('背景色', 'e6edf4');
	await click('手机');
	await choose(find('.layout-dimension select'), '100%');
	await set('最小高度', 0);
	await click('桌面');
	await text('heading', '场地预约', 25, '162b47');
	await text('paragraph', '填写活动名称、申请场地和联系人。提交后可在右侧查看预约详情。', 14, '4c6278');
	await select(main);
	await set('内边距', 28);
	await text('heading', '预约记录', 28, '162b47');
	await material('table');
	await edit(find('dialog input[placeholder="例如 客户"]'), '场地申请');
	await edit(find('dialog input[placeholder="例如 客户编号"]'), '活动名称');
	await click('创建数据表');
	const grid = id();
	assert.equal(draft().tables.length, 1);
	await color('表头背景', 'dcebe9');
	await color('表头文字', '1a514b');
	await press(label('斑马纹').querySelector('input'));
	await color('隔行背景', 'f2f9f8');
	await set('内边距', 0);
	await click('数据模型');
	for (const name of ['申请场地', '联系人']) {
		await click('添加字段');
		await edit(find('dialog input[placeholder="例如 客户编号"]'), name);
		await click('确定');
	}
	await click('页面设计');
	await select(rail);
	await material('new-record');
	await edit(label('按钮文字').querySelector('input'), '＋  申请场地');
	await color('按钮背景', '08786d');
	await set('内边距', 12);
	const action = id();
	await select(header);
	await material('button');
	await choose(find('[aria-label="点击动作"]'), 'table:' + draft().tables[0].id);
	await edit(label('按钮文字').querySelector('input'), '办理后台  ↗');
	await color('按钮背景', '314b69');
	await set('圆角', 8);
	await select(grid);
	return { ...editor, header, split, rail, main, grid, action };
}
