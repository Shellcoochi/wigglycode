/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { defaultPage } from '../out/application.js';
import { collectionBlock, sitePage } from '../out/site.js';
import { contentStudio, productTable, storefront } from '../out/starters.js';
import { setupEditor } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act, useState } from 'react';
			import { createRoot } from 'react-dom/client';
			import { PageWorkspace } from './webview-ui/src/studio/PageWorkspace';
			import { ApplicationView } from './webview-ui/src/ApplicationView';
			import { previewRecords } from './webview-ui/src/applicationRecords';
			const root = createRoot(document.getElementById('root'));
			window.simulate = action => act(async () => action());
			window.design = initial => {
				function Editor() {
					const [app, update] = useState(initial);
					const [route, navigate] = useState('');
					const [layout, setLayout] = useState({ viewports: {} });
					return <PageWorkspace layout={layout} setLayout={setLayout} scopeRef={{}} app={app} update={update} base={initial} layouts={{ forms: {} }}
						route={route} navigate={navigate} />;
				}
				return window.simulate(() => root.render(<Editor />));
			};
			window.publish = (app, session) => window.simulate(() => root.render(
				<ApplicationView app={app} forms={{}} navigation={{ pageId: '', selectPage: () => {} }}
					records={previewRecords(app)} {...session} />
			));
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

/** Exercise the inspector and the published renderer in separate documents without a live service. */
function fixture(t) {
	const editor = setupEditor(t, {}, bundle, '');
	editor.window.scrollTo = () => {};
	const canvas = selector => editor.find('iframe').contentDocument.querySelector(selector);
	const hit = selector => editor.window.simulate(() => canvas(selector).click());
	return { ...editor, canvas, hit };
}

test('手机封面默认纵排，明确横排后不会被模板折叠，恢复继承后回到纵排', async t => {
	const { window, canvas, hit, click, find } = fixture(t);
	const app = contentStudio();
	const cover = '[data-renderer-id="masthead"]';
	app.site.pages[0].components[0].children[0].style.flexDirection = 'row';
	await window.design(app);
	await click('手机');
	await hit(cover);
	const mode = () => find('[aria-label="内容排列"] [aria-pressed="true"]').textContent;
	assert.equal(mode(), '纵向排列');
	assert.equal(canvas(cover).style.flexDirection, 'column');
	await click('横向排列');
	assert.equal(mode(), '横向排列');
	assert.equal(canvas(cover).style.flexDirection, 'row');
	await click('恢复继承');
	assert.equal(mode(), '纵向排列');
	assert.equal(canvas(cover).style.flexDirection, 'column');
	await click('桌面');
	assert.equal(canvas(cover).style.flexDirection, 'row');
});

test('文字对齐和卡片列数按断点继承，手机选择自动不影响桌面列数', async t => {
	const { window, canvas, click, hit, choose, find } = fixture(t);
	await window.design(contentStudio());
	const columns = () => canvas('.site-cards').style.getPropertyValue('--card-columns');
	const title = '[data-field="title"]';
	await hit('[data-view="cards"]');
	await click('3 列');
	await click('平板');
	await click('2 列');
	await hit(title);
	await choose(find('[aria-label="文字对齐"]'), 'center');
	await click('手机');
	assert.equal(canvas(title).style.textAlign, 'center');
	assert.equal(columns(), '2');
	await choose(find('[aria-label="文字对齐"]'), 'right');
	await hit('[data-view="cards"]');
	await click('自动');
	assert.equal(columns(), '');
	assert.equal(canvas('[data-view="cards"]').hasAttribute('data-columns'), false);
	await click('桌面');
	assert.equal(columns(), '3');
	assert.equal(canvas(title).style.textAlign, '');
	await click('手机');
	assert.equal(canvas(title).style.textAlign, 'right');
	await click('恢复继承');
	assert.equal(columns(), '2');
	assert.equal(canvas('[data-view="cards"]').style.getPropertyValue('--card-min-width'), '0px');
});

test('手机橱窗列数同步到内部商品网格，切回桌面仍为自动布局', async t => {
	const { window, canvas, click, hit } = fixture(t);
	await window.design(storefront());
	await click('手机');
	await hit('[data-view="shop"]');
	await click('2 列');
	assert.equal(canvas('.shop-catalog').dataset.columns, '2');
	assert.equal(canvas('.shop-catalog .site-cards').style.getPropertyValue('--card-columns'), '2');
	await click('桌面');
	assert.equal(canvas('.shop-catalog').dataset.columns, undefined);
});

const member = { name: '小林', organization: '编辑部', role: '会员' };

test('无导航页保留登录和退出，发布端随浏览器宽度更新模板方向', async t => {
	const { window, find, click } = fixture(t);
	const app = contentStudio();
	app.site.pages[0].meta.header = 'hidden';
	const actions = [];
	window.innerWidth = 640;
	await window.publish(app, { account: { guest: true, grants: [] }, login: () => actions.push('登录') });
	assert.equal(find('.site-header, nav'), null);
	assert.equal(find('.site-row').style.flexDirection, 'column');
	await click('成员登录');
	window.innerWidth = 641;
	await window.simulate(() => window.dispatchEvent(new window.Event('resize')));
	assert.equal(find('.site-row').style.flexDirection, '');
	await window.publish(app, { account: { member, grants: [] }, logout: () => actions.push('退出') });
	await click('退出登录');
	assert.deepEqual(actions, ['登录', '退出']);
	await window.publish(app);
	assert.equal(find('.site-account, .member'), null);
});

test('商品详情仅在可见页面有同表橱窗且会员可下单时显示加购', async t => {
	const { window, click, find } = fixture(t);
	const app = storefront();
	const shop = app.site.pages[0];
	const list = sitePage('list', '商品介绍', [collectionBlock('cards', app.tables[0])]);
	const gifts = productTable('gifts', '礼品', 380, 48);
	app.tables.push(gifts);
	app.pages.push(defaultPage(gifts));
	const otherShop = sitePage('gifts', '礼品店', [collectionBlock('shop', gifts)]);
	for (const [pages, actions, allowed] of [
		[[list], ['view', 'order'], false],
		[[list, otherShop], ['view', 'order'], false],
		[[list, shop], ['view'], false],
		[[list, shop], ['view', 'order'], true]
	]) {
		const account = { member, grants: [{ pageId: 'table:products', actions }] };
		await window.publish({ ...app, site: { ...app.site, pages } }, { account });
		await click('查看详情');
		const detail = find('dialog[open]');
		assert.ok(detail.querySelector('dl'));
		assert.equal(detail.textContent.includes('加入购物车'), allowed);
		await click('关闭');
	}
});
