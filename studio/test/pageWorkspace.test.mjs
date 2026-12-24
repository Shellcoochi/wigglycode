/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { customerApp, emptyApp } from '../out/application.js';
import { blankSitePage, cardPage, sitePage } from '../out/site.js';
import { contentStudio, storefront } from '../out/starters.js';
import { drag, setupEditor } from './editorFixture.mjs';
import { bundle, stylesheet, workspace } from './workspaceFixture.mjs';

test('网站与管理页路径可独立设置，拒绝地址冲突，撤销保留原页面标识', async t => {
	const app = storefront();
	const { find, click, edit, draft, window } = await workspace(t, app);
	await click('设置页面路径');
	await edit(find('dialog input[placeholder]'), 'store/products');
	await window.simulate(() => find('dialog [role=checkbox]').click());
	await click('确定');
	const page = draft().site.pages[0];
	assert.equal(page.meta.id, app.site.pages[0].meta.id);
	assert.equal(page.meta.path, 'store/products');
	assert.equal(page.meta.hideNavigation, true);
	await click('管理页 / 商品列表');
	await click('设置页面路径');
	await edit(find('dialog input[placeholder]'), 'store/products');
	await click('确定');
	assert.match(find('dialog [role="alert"]').textContent, /页面路径/);
	assert.equal(draft().pages[0].path, undefined);
	await edit(find('dialog input[placeholder]'), 'staff/products');
	await click('确定');
	assert.equal(draft().pages[0].path, 'staff/products');
	await click('撤销');
	assert.equal(draft().pages[0].path, undefined);
	assert.equal(draft().site.pages[0].meta.path, 'store/products');
});

test('从数据表创建列表，改第三张的绑定后可撤销，第二张预览打开自己的详情', async t => {
	const app = customerApp();
	const { find, click, edit, choose, canvas, hit, draft, window } = await workspace(t, app);
	await click('添加页面');
	await edit(find('dialog input[placeholder]'), '跟进动态');
	await window.simulate(() => [...window.document.querySelectorAll('dialog button')].find(item => item.textContent === '数据卡片').click());
	await choose(find('dialog select'), 'followups');
	await click('创建页面');
	assert.equal(canvas().querySelectorAll('[data-record-id]').length, 3);
	await click('2 列');
	assert.equal(canvas().querySelector('.site-cards').style.getPropertyValue('--card-columns'), '2');
	await hit('[data-record-id="3"] [data-field="owner"]');
	await choose(find('.site-inspector section select'), 'id');
	assert.equal(canvas().querySelectorAll('[data-field="id"]').length, 3);
	assert.equal(canvas().querySelector('[data-selected]').closest('[data-record-id]').dataset.recordId, '3');
	assert.equal(canvas().querySelectorAll('[data-repeated]').length, 2);
	assert.deepEqual(structuredClone(draft().pages), app.pages);
	await click('撤销');
	assert.equal(canvas().querySelectorAll('[data-field="owner"]').length, 3);
	await click('重做');
	assert.equal(canvas().querySelectorAll('[data-field="id"]').length, 3);
	const order = () => [...canvas().querySelectorAll('[data-record-id]')].map(item => item.dataset.recordId);
	const designOrder = order();
	await click('预览');
	assert.deepEqual(order(), designOrder);
	await hit('[data-record-id="2"] [data-detail]');
	assert.match(canvas().querySelector('dialog[open] dl').textContent, /跟进内容示例 2/);
	await click('退出预览');
	assert.equal(canvas().querySelector('dialog[open]'), null);
});

test('独立按钮可打开指定表单，切换点击动作和撤销均不会残留第二个目标', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('登记')], accent: '#136e65', footer: '' };
	const { click, canvas, hit, choose, draft, find } = await workspace(t, app);
	await click('新增表单');
	await choose(find('dialog [aria-label="选择数据表"]'), 'followups');
	await click('插入按钮');
	const props = () => draft().site.pages[0].components[0].children[0].props;
	assert.equal(props()['data-create'], 'followups');
	await choose(find('[aria-label="点击动作"]'), app.site.pages[0].meta.id);
	assert.equal(props()['data-page'], app.site.pages[0].meta.id);
	assert.equal(props()['data-create'], undefined);
	await click('撤销');
	assert.equal(props()['data-page'], undefined);
	await click('预览');
	await hit('[data-create="followups"]');
	assert.ok(canvas().querySelector('dialog[aria-label="新增跟进记录"] select[name="customerId"]'));
});

test('同页新增与第三张卡片编辑复用表单并刷新列表，不跳转管理页', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('客户工作台')], accent: '#136e65', footer: '' };
	app.pages[0].refresh = false;
	const { click, canvas, hit, choose, edit, find } = await workspace(t, app);
	await click('操作按钮');
	await choose(find('[aria-label="点击动作"]'), ':create:customers');
	assert.equal(canvas().querySelector('[data-create="customers"]').textContent, '新增客户');
	await click('数据卡片');
	await click('插入卡片');
	await click('编辑按钮');
	await choose(find('[aria-label="点击动作"]'), ':detail');
	assert.equal(canvas().querySelector('[data-edit]'), null);
	await choose(find('[aria-label="点击动作"]'), ':edit');
	await click('预览');
	const formField = name => canvas().querySelector('dialog[open] input[name="' + name + '"]');
	const row = id => canvas().querySelector('[data-record-id="' + id + '"] [data-field="name"]');
	assert.equal(canvas().querySelectorAll('[data-edit]').length, 3);
	await hit('[data-record-id="3"] [data-edit]');
	assert.equal(formField('name').value, '客户名称示例 3');
	await edit(formField('name'), '小满商行');
	await hit('dialog button[type="submit"]');
	assert.match(row(3).textContent, /小满商行/);
	assert.match(row(2).textContent, /客户名称示例 2/);
	await hit('[data-create="customers"]');
	await edit(formField('code'), 'A004');
	await edit(formField('name'), '青禾贸易');
	await hit('dialog button[type="submit"]');
	assert.equal(canvas().querySelectorAll('.site-card-item').length, 4);
	assert.match(row(4).textContent, /青禾贸易/);
	assert.equal(canvas().querySelector('dialog[open]'), null);
});

test('空白页就地建表和插入卡片作为一次编辑，重建取消后保留自定义内容', async t => {
	const page = blankSitePage('活动');
	const app = { ...emptyApp(), site: { pages: [page], accent: '#136e65', footer: '' } };
	const { find, edit, click, draft, canvas } = await workspace(t, app);
	await click('新建表并插入数据卡片');
	await edit(find('dialog input[placeholder="例如 客户"]'), '日程');
	await edit(find('dialog input[placeholder="例如 客户编号"]'), '名称');
	await click('创建数据表');
	assert.equal(draft().tables.length, 1);
	assert.equal(draft().site.pages[0].components[0].children.length, 1);
	await click('撤销');
	assert.equal(draft(), null);
	await click('重做');
	await click('向卡片插入组件');
	await click('正文');
	await edit(find('.site-inspector textarea'), '仅限本人参加');
	await click('返回上层');
	await click('重新生成');
	await click('取消');
	assert.equal(canvas().querySelectorAll('.site-card-item').length, 3);
	assert.match(canvas().querySelector('.site-card-item').textContent, /仅限本人参加/);
});

test('在卡片内用键盘将字段移进容器，切换文字和绑定，不能把字段移出记录', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('工作台')], accent: '#136e65', footer: '' };
	const { window, click, canvas, choose, draft, find } = await workspace(t, app);
	await click('数据卡片');
	await click('插入卡片');
	const items = () => draft().site.pages[0].components[0].children[0].children;
	const firstId = items()[0].id;
	const layer = () => find(`[data-page-node="${firstId}"]`);
	const arrow = key => window.simulate(() => layer().dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: true, bubbles: true })));
	await arrow('ArrowLeft');
	assert.equal(items()[0].id, firstId);
	assert.match(find('.layer-tree [role=status]').textContent, /原列表/);
	await click('向卡片插入组件');
	await click('容器');
	const container = items().at(-1).id;
	await click('返回上层');
	await window.simulate(() => layer().click());
	const moves = items().length - 1;
	for (let index = 0; index < moves; index++) {
		await arrow('ArrowDown');
		assert.equal(items()[index + 1].id, firstId);
	}
	await arrow('ArrowRight');
	assert.equal(items().find(node => node.id === container).children[0].id, firstId);
	const binding = () => find('.site-inspector section select');
	await choose(binding(), '');
	assert.equal(canvas().querySelectorAll('[data-field="code"]').length, 0);
	await choose(binding(), 'phone');
	assert.equal(canvas().querySelectorAll(`[data-renderer-id="${container}"] [data-field="phone"]`).length, 3);
	await click('撤销');
	assert.equal(find('.site-inspector textarea').value, '客户编号');
});

test('新卡片从列表的显示表达式取标题，再排列其余字段', async t => {
	const { window, click, find, edit, draft } = await workspace(t, contentStudio());
	await click('添加页面');
	await edit(find('dialog input[placeholder]'), '文章归档');
	await window.simulate(() => [...window.document.querySelectorAll('dialog button')].find(item => item.textContent === '数据卡片').click());
	await click('创建页面');
	const card = draft().site.pages.at(-1).components[0].children[0];
	assert.equal(card.children[0].props['data-field'], 'title');
});

test('更换数据来源前须逐项指定新字段，提交后布局和详情按钮保留，撤销还原原表', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('目录')], accent: '#136e65', footer: '' };
	const { click, choose, button, find, draft, window, canvas } = await workspace(t, app);
	await click('数据卡片');
	await click('插入卡片');
	await click('2 列');
	const card = () => draft().site.pages[0].components[0].children[0];
	const ids = card().children.map(node => node.id);
	await click('更换来源');
	await choose(find('dialog select'), 'followups');
	assert.ok(button('确认更换').disabled);
	await click('取消');
	assert.equal(card().props['data-collection'], 'customers');
	await click('更换来源');
	await choose(find('dialog select'), 'followups');
	for (const select of [...window.document.querySelectorAll('dialog select')].slice(1)) {
		await choose(select, 'content');
	}
	await click('确认更换');
	assert.equal(card().props['data-collection'], 'followups');
	assert.equal(card().props['data-columns'], 2);
	assert.deepEqual(card().children.map(node => node.id), ids);
	assert.match(canvas().querySelector('[data-record-id="2"]').textContent, /跟进内容示例 2/);
	await click('撤销');
	assert.equal(card().props['data-collection'], 'customers');
});

test('组件搜索、拖入第三条记录、跨画布和结构树调整位置共用一份选区和历史', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('名录')], accent: '#136e65', footer: '' };
	const { click, find, canvas, window, draft, edit } = await workspace(t, app);
	await click('数据卡片');
	await click('插入卡片');
	const items = () => draft().site.pages[0].components[0].children[0].children;
	const search = find('.page-palette input');
	await edit(search, '电话');
	assert.equal(find('[data-material="heading"]'), null);
	const target = () => canvas().querySelector('[data-record-id="3"] [data-field="code"]');
	const drop = (from, to) => window.simulate(() => drag(from, to).drop());
	await drop(find('[data-material="field-phone"]'), target());
	const phone = items()[1];
	assert.equal(phone.props['data-field'], 'phone');
	assert.equal(canvas().querySelectorAll('[data-field="phone"]').length, 6);
	const selected = () => canvas().querySelector('[data-selected]');
	assert.equal(selected().closest('[data-record-id]').dataset.recordId, '3');
	const layer = id => find(`[data-page-node="${id}"]`);
	await drop(selected(), layer(items().at(-1).id));
	assert.equal(items().at(-1).id, phone.id);
	await drop(layer(phone.id), target());
	assert.equal(items()[1].id, phone.id);
	await drop(layer(phone.id), target());
	await click('撤销');
	assert.equal(items().at(-1).id, phone.id);
	await edit(search, '标题');
	await drop(find('[data-material="heading"]'), layer(items()[0].id));
	assert.equal(items()[1].title, '标题');
});

test('拖入数据卡片的落点保留到确认，取消不产生撤销记录', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('目录')], accent: '#136e65', footer: '' };
	const { click, find, canvas, window, draft } = await workspace(t, app);
	await click('标题');
	await click('正文');
	const items = () => draft().site.pages[0].components[0].children;
	const insert = () => window.simulate(() => drag(find('[data-material="cards"]'),
		canvas().querySelector(`[data-renderer-id="${items()[0].id}"]`)).drop());
	await insert();
	await click('取消');
	assert.equal(items().length, 2);
	await insert();
	await click('插入卡片');
	assert.equal(items()[1].props['data-collection'], 'customers');
	await click('撤销');
	assert.equal(items().length, 2);
	await click('撤销');
	assert.equal(items().length, 1);
});

test('画布内撤销删除会重新选中原卡片，路径可以回到列表，输入框保留本地快捷键', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('名录')], accent: '#136e65', footer: '' };
	const { click, canvas, hit, window, find } = await workspace(t, app);
	await click('数据卡片');
	await click('插入卡片');
	await hit('[data-record-id="3"] [data-field="name"]');
	assert.equal(find('.selection-path').textContent, '名录客户列表每项客户名称');
	await click('删除');
	assert.equal(canvas().querySelector('[data-field="name"]'), null);
	const undo = (element, shiftKey = false) => window.simulate(() => {
		const view = element.ownerDocument.defaultView;
		element.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, shiftKey }));
	});
	await undo(find('.palette-search input'));
	assert.equal(canvas().querySelector('[data-field="name"]'), null);
	await undo(canvas().body);
	assert.ok(canvas().querySelector('[data-record-id="3"] [data-field="name"][data-selected]'));
	await undo(canvas().body, true);
	assert.equal(canvas().querySelector('[data-field="name"]'), null);
	await click('撤销');
	await window.simulate(() => find('.selection-path li:nth-child(2) button').click());
	assert.ok(canvas().querySelector('[data-view="cards"][data-selected]'));
});

test('把卡片标题设为详情入口，设计中可继续选择，预览按点击的记录打开', async t => {
	const { window, find, canvas, hit, click } = await workspace(t, contentStudio());
	const title = '[data-record-id="2"] [data-field="title"]';
	await hit('[data-record-id="3"] [data-field="title"]');
	const toggle = () => window.simulate(() => find('.text-action [role=checkbox]').click());
	await toggle();
	assert.equal(canvas().querySelectorAll('.site-text-detail').length, 3);
	await hit(title + ' .site-text-detail');
	assert.equal(canvas().querySelector('dialog[open]'), null);
	assert.ok(canvas().querySelector(title + '[data-selected]'));
	await toggle();
	assert.equal(canvas().querySelector('.site-text-detail'), null);
	await click('撤销');
	await click('预览');
	await hit(title + ' .site-text-detail');
	assert.match(canvas().querySelector('dialog[open] dl').textContent, /标题示例 2/);
});

test('桌面首页可直接创建自由页面或从表开始，两个入口都不依赖模板', async t => {
	let created;
	const { click, edit, find, window } = setupEditor(t, {
		listen(receive) {
			receive({ command: 'document', payload: { app: emptyApp(), version: 1 } });
			return () => {};
		},
		postMessage(message) {
			if (message.command === 'createProject') { created = message.payload.app; }
		}
	}, bundle, stylesheet, 'file:///studio.html?view=home');
	await window.renderStudio();
	assert.equal(find('.start-examples').open, false);
	assert.equal(find('.start-actions').querySelectorAll('button').length, 3);
	await click('新建空白应用');
	assert.equal(created.site.pages[0].components[0].children.length, 0);
	assert.equal(created.tables.length, 0);
	await click('从数据表开始');
	await edit(find('dialog input[placeholder="例如 客户"]'), '活动');
	await edit(find('dialog input[placeholder="例如 客户编号"]'), '主题');
	await click('创建数据表');
	assert.equal(created.tables[0].name, '活动');
	assert.equal(created.pages[0].tableId, created.tables[0].id);
	assert.equal(created.site, undefined);
	await click('从表单开始');
	await edit(find('dialog [placeholder="例如 场地申请"]'), '场地登记');
	await click('单行文本');
	await edit(find('[aria-label="字段名 1"]'), '申请人');
	await click('核对数据表');
	await click('创建表单');
	assert.equal(created.tables[0].name, '场地登记');
	// The mock host leaves the current window open, as it does if folder selection is cancelled.
	assert.match(find('dialog').textContent, /申请人/);
	await click('返回编辑');
	assert.equal(find('[aria-label="字段名 1"]').value, '申请人');
});

test('专题页隐藏导航，其他页面共享页头，跨断点调整字号后能恢复继承', async t => {
	const site = { pages: [blankSitePage('专题'), blankSitePage('主页')], accent: '#136e65', footer: '' };
	const { pickOption, click, find, choose, edit, canvas, draft } = await workspace(t, { ...emptyApp(), site });
	await edit(find('.site-inspector input[placeholder="我的应用"]'), '园区服务');
	assert.equal(canvas().querySelector('.site-brand').textContent, '园区服务');
	await pickOption('当前页面页头', '无导航专题页');
	assert.equal(canvas().querySelector('.site-header'), null);
	await click('主页');
	assert.equal(canvas().querySelector('.site-brand').textContent, '园区服务');
	await click('专题');
	await click('标题');
	const size = () => find('.site-inspector input[type="number"]');
	const title = () => canvas().querySelector('[data-selected]');
	const base = title().style.fontSize;
	await click('平板');
	await edit(size(), '24');
	await click('手机');
	assert.equal(title().style.fontSize, '24px');
	await edit(size(), '18');
	const width = find('input[aria-label="画布宽度"]');
	const document = draft();
	for (const [value, expected] of [[640, '18px'], [641, '24px'], [880, '24px'], [881, base]]) {
		await edit(width, String(value));
		assert.equal(title().style.fontSize, expected);
		assert.equal(draft(), document);
	}
	await click('手机');
	await click('恢复继承');
	assert.equal(title().style.fontSize, '24px');
	await click('撤销');
	assert.equal(title().style.fontSize, '18px');
	await click('预览');
	assert.equal(canvas().querySelector('.site-header'), null);
	assert.equal(canvas().querySelector('.site-content [data-renderer-id="root"] > *').style.fontSize, '18px');
});

test('橱窗复用卡片编辑，给第三个商品插入收藏按钮，再把动作改为加购', async t => {
	const { click, canvas, hit, choose, find, draft } = await workspace(t, storefront());
	await hit('[data-record-id="3"] [data-field="name"]');
	await click('收藏按钮');
	const current = () => canvas().querySelector('[data-selected]');
	assert.equal(current().dataset.shopAction, 'favorite');
	assert.equal(current().closest('[data-record-id]').dataset.recordId, '3');
	await choose(find('.site-inspector section select'), ':cart');
	assert.equal(current().dataset.shopAction, 'cart');
	assert.equal(current().textContent, '加入购物车');
	await click('返回上层');
	await choose(find('[aria-label="商品范围"]'), 'favorites');
	assert.equal(canvas().querySelector('[data-view="shop"]').dataset.favorites, 'true');
	assert.equal(draft().access.roles.find(item => item.name === '访客').grants.some(item => item.pageId === 'favorites'), false);
	await click('撤销');
	assert.equal(canvas().querySelector('[data-view="shop"]').dataset.favorites, undefined);
});

test('嵌套网格和自由定位写入当前断点，切换宽度和预览保持同一树', async t => {
	const site = { pages: [blankSitePage('活动')], accent: '#136e65', footer: '' };
	const { click, canvas, draft, find, window } = await workspace(t, { ...emptyApp(), site });
	await click('网格');
	const insert = id => window.simulate(() => find('[data-material="' + id + '"]').click());
	await insert('group');
	await click('网格');
	await insert('image');
	assert.ok(canvas().querySelector('[data-selected] > img'));
	assert.equal(canvas().querySelectorAll('.layout-handles [data-grip]').length, 3);
	await click('手机');
	await click('自由定位');
	await click('右下');
	const image = () => canvas().querySelector('[data-selected]');
	assert.equal(image().style.position, 'absolute');
	assert.equal(canvas().querySelectorAll('.layout-handles [data-grip]').length, 8);
	assert.equal(image().style.right, '0px');
	assert.equal(image().style.left, '');
	await click('桌面');
	assert.equal(image().style.position, '');
	const root = draft().site.pages[0].components[0];
	assert.equal(root.style.display, 'grid');
	assert.equal(root.children[0].style.display, 'grid');
	await click('手机');
	await click('预览');
	assert.equal(canvas().querySelector('.layout-handles'), null);
	assert.equal(canvas().querySelector('.site-content img').parentElement.style.position, 'absolute');
});

test('跨页复用容器，编辑主组件保留本地文案，重置和解除关联均可撤销', async t => {
	const site = { pages: [blankSitePage('专题'), blankSitePage('主页')], accent: '#136e65', footer: '' };
	const { window, click, edit, find, hit, draft, canvas } = await workspace(t, { ...emptyApp(), site });
	const insert = name => window.simulate(() => find('[data-material="' + name + '"]').click());
	const root = page => draft().site.pages[page].components[0].children[0];
	const select = node => hit('[data-renderer-id="' + node.id + '"]');
	await insert('group');
	await insert('heading');
	await click('返回上层');
	await click('创建共享组件');
	await edit(find('dialog input'), '公告栏');
	await click('确认创建');
	await click('主页');
	await click('公告栏');
	assert.equal(root(1).instanceOf, root(0).shared.id);
	await select(root(1).children[0]);
	assert.equal(find('.site-order button[title="删除"]').disabled, true);
	await edit(find('.site-inspector textarea'), '会员公告');
	await click('编辑主组件');
	assert.match(find('.shared-panel').textContent, /同步到 1 个实例 · 主页/);
	await insert('paragraph');
	assert.equal(root(1).children.length, 2);
	assert.equal(root(1).children[0].props.children, '会员公告');
	await click('主页 · 实例 1');
	assert.equal(canvas().querySelector('[data-selected]').dataset.rendererId, root(1).id);
	await click('恢复实例');
	await click('恢复全部属性');
	assert.equal(root(1).children[0].props.children, root(0).children[0].props.children);
	await click('撤销');
	assert.equal(root(1).children[0].props.children, '会员公告');
	await click('解除关联');
	assert.equal(root(1).instanceOf, undefined);
	assert.equal(root(1).children[0].props.children, '会员公告');
	await click('撤销');
	await click('编辑主组件');
	await click('取消共享');
	await click('转为独立副本');
	assert.equal(root(0).shared, undefined);
	assert.equal(root(1).instanceOf, undefined);
	await click('撤销');
	assert.equal(root(1).instanceOf, root(0).shared.id);
});

test('独立插槽可编辑子项，主组件保留使用中的插槽，恢复后可移除', async t => {
	const site = { pages: [blankSitePage('专题'), blankSitePage('主页')], accent: '#136e65', footer: '' };
	const { window, click, edit, find, draft, button } = await workspace(t, { ...emptyApp(), site });
	const insert = name => window.simulate(() => find('[data-material="' + name + '"]').click());
	const slot = page => draft().site.pages[page].components[0].children[0].children[0];
	const select = page => window.simulate(() => find('[data-page-node="' + slot(page).id + '"]').click());
	await insert('group');
	await click('创建共享组件');
	await edit(find('dialog input'), '推荐位');
	await click('确认创建');
	await insert('group');
	await click('设为插槽');
	await edit(find('dialog input'), '补充内容');
	await click('确认创建');
	await click('主页');
	await click('推荐位');
	await select(1);
	await click('独立编辑插槽');
	await insert('paragraph');
	assert.equal(slot(1).children.length, 1);
	assert.equal(slot(0).children.length, 0);
	await click('编辑主组件');
	await select(0);
	assert.equal(button('移除插槽'), undefined);
	assert.equal(find('.site-order button[title="删除"]').disabled, true);
	await click('删除页面');
	await window.simulate(() => find('dialog button[type="submit"]').click());
	assert.match(find('dialog [role="alert"]').textContent, /解除关联/);
	await click('取消');
	await click('主页 · 实例 1');
	await select(1);
	await click('恢复插槽');
	await click('恢复默认内容');
	assert.equal(slot(1).children.length, 0);
	await click('编辑主组件');
	await select(0);
	await click('移除插槽');
	assert.equal(slot(1).slot, undefined);
});

test('选择部分可见的长橱窗时画布不跳动，定位屏幕外图层时避开固定页头', async t => {
	const app = storefront();
	app.site.header = { sticky: true };
	const { click, find, window, canvas } = await workspace(t, app);
	await click('手机');
	const doc = canvas();
	const surface = doc.defaultView;
	const shop = doc.querySelector('[data-view="shop"]');
	const header = doc.querySelector('.site-header');
	const scrolls = [];
	surface.scrollTo = options => scrolls.push(options);
	shop.scrollIntoView = () => assert.fail('不能滚动外层工作台');
	header.getBoundingClientRect = () => ({ bottom: 88 });
	shop.getBoundingClientRect = () => ({ top: 209, bottom: 1600 });
	await window.simulate(() => shop.click());
	assert.deepEqual(scrolls, []);
	const heading = doc.querySelector('[data-renderer-id="heading"]');
	heading.getBoundingClientRect = () => ({ top: 1000, bottom: 1040 });
	await window.simulate(() => find('[data-page-node="heading"]').click());
	assert.equal(scrolls.length, 1);
	assert.equal(scrolls[0].top, 912);
});

test('本地列表与录入页同步转为关联业务表，撤销不丢原样例，布局选项独立保存', async t => {
	const app = customerApp();
	const list = { id: 'sheet', title: '登记', componentName: 'DisplayData',
		props: { kind: 'records', dataset: 'visits', linkedSheet: true, hideAdd: true, caption: '登记', text: '单号\t客户\t备注\nDEMO\t样例\t内容' } };
	const entry = { ...list, props: { ...list.props, kind: 'entry', caption: '填写', destination: 'visits' } };
	app.site = { pages: [sitePage('visits', '登记', [list]), sitePage('newVisit', '填写', [entry])], accent: '#136e65', footer: '' };
	const { click, find, edit, choose, window, draft, canvas } = await workspace(t, app);
	await click('绑定业务表');
	await edit(find('[aria-label="业务表标识"]'), 'visitsTable');
	await choose(find('[aria-label="类型 · 客户"]'), ':customers');
	await click('移除 · 备注');
	await click('恢复到末尾 · 备注');
	await click('确认绑定');
	const children = index => draft().site.pages[index].components[0].children;
	assert.equal(draft().tables.at(-1).fields[1].reference, 'customers');
	assert.equal(draft().tables.at(-1).fields[2].label, '备注');
	assert.equal(children(0).at(-1).props['data-collection'], 'visitsTable');
	assert.ok(!JSON.stringify(draft()).includes('DEMO'));
	await click('撤销');
	assert.equal(draft(), null); // Undo returned to the saved document, so the host discards its draft.
	assert.match(canvas().body.textContent, /DEMO/);
	await click('重做');
	await click('业务页布局');
	for (const input of window.document.querySelectorAll('dialog [role=checkbox]')) {
		await window.simulate(() => input.click());
	}
	await click('应用布局');
	assert.equal(children(0).at(-1).style.paddingBlock, '8px');
	assert.equal(children(1).find(node => node.props['data-create']).props['data-open-on-entry'], true);
});

test('插入组件直接打开组件栏，切换图层后保留组件搜索条件', async t => {
	const { click, edit, find, window } = await workspace(t, storefront());
	const active = () => find('[role=tab][aria-selected=true]').textContent;
	assert.equal(active(), '页面');
	await click('插入组件');
	assert.equal(active(), '组件');
	const search = 'input[aria-label="搜索组件和字段"]';
	await edit(find(search), '图片');
	await window.simulate(() => find('[role=tab][id$="-trigger-layers"]').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })));
	assert.equal(active(), '图层');
	await click('插入组件');
	assert.equal(find(search).value, '图片');
});

test('按管理页类型检索并回车定位，收起属性栏不丢失正在编辑的面板', async t => {
	const { click, edit, find, window } = await workspace(t, storefront());
	const search = find('[aria-label="搜索页面、分组或数据表"]');
	await edit(search, '管理页 商品列表');
	await window.simulate(() => search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
	assert.equal(find('.page-links [aria-current]').title, '管理页 / 商品列表');
	await click('表单');
	const panel = find('.page-inspector');
	await click('收起属性栏');
	assert.ok(panel.hidden);
	await click('展开属性栏');
	assert.equal(panel.hidden, false);
	assert.equal(find('.binding-tabs [aria-pressed=true]').textContent, '表单');
	await window.simulate(() => search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
	assert.equal(search.value, '');
});

test('按表标识找到不同名的业务页，从表反查回到原页面', async t => {
	const app = customerApp();
	const table = app.tables[0];
	app.site = { pages: [blankSitePage('首页', 'home'), cardPage('通讯录', table, ['name'], 'contacts')], accent: '#136e65', footer: '' };
	const { click, edit, find } = await workspace(t, app);
	await edit(find('[aria-label="搜索页面、分组或数据表"]'), table.id);
	assert.equal(find('.page-links').querySelectorAll('button').length, 2);
	await click('通讯录');
	await click('定位数据表 · 客户');
	assert.equal(find('.inspector code').textContent, '/api/customers');
	assert.equal(find('.model-usage summary').textContent, '使用此表的页面 · 2');
	await click('打开管理页');
	assert.ok(find('.binding-tabs'));
	await click('数据模型');
	await click('通讯录数据卡片');
	assert.equal(find('.page-links [aria-current]').title, '通讯录');
});

test('网站页按直接绑定筛选，文字搜索与类型筛选可组合清除', async t => {
	const app = customerApp();
	app.site = { pages: [blankSitePage('简介', 'about'), cardPage('通讯录', app.tables[0], ['name'], 'contacts')], accent: '#136e65', footer: '' };
	const { click, edit, find, choose } = await workspace(t, app);
	const category = find('[aria-label="筛选页面类型"]');
	await choose(category, 'bound');
	assert.equal(find('.page-links').textContent, '通讯录');
	await choose(category, 'unbound');
	assert.equal(find('.page-links').textContent, '简介');
	await edit(find('[aria-label="搜索页面、分组或数据表"]'), 'customers');
	await click('清除筛选');
	assert.equal(find('.page-links').querySelectorAll('button').length, 4);
	await choose(category, 'management');
	assert.equal(find('.page-links').querySelectorAll('button').length, 2);
});

test('工作台跨模块保留画布宽度，检索、关闭标签和查看问题不修改设计', async t => {
	const { find, click, edit, window, draft } = await workspace(t, storefront());
	const before = draft();
	await click('按实际尺寸查看');
	assert.equal(find('.artboard').style.maxWidth, 'none');
	await click('适应画布');
	assert.equal(find('.artboard').style.maxWidth, '100%');
	await click('手机');
	await click('数据模型');
	await click('快速打开');
	await edit(find('.resource-finder input'), '权限');
	await window.simulate(() => find('.resource-list button').click());
	assert.match(find('.editor-item[data-active=true]').textContent, /权限/);
	await window.simulate(() => find('.editor-item[data-active=true] button:last-child').click());
	assert.equal(window.document.querySelectorAll('.editor-item').length, 2);
	await window.simulate(() => find('.editor-item button').click());
	assert.equal(find('[aria-label="画布宽度"]').value, '390');
	await click('问题 0');
	assert.match(find('.dock-log').textContent, /没有错误记录/);
	await click('隐藏面板');
	assert.ok(find('.studio-dock').hidden);
	await click('浅色工作台');
	assert.equal(find('.workbench').dataset.graphite, 'false');
	assert.deepEqual(draft(), before);
});

test('页面树只在连续分组开头标注组名，搜索后保留分组上下文', async t => {
	const app = storefront();
	for (const page of app.site.pages.slice(0, 2)) { page.meta.menuGroup = '店铺'; }
	const { find, edit } = await workspace(t, app);
	const list = find('.page-links');
	assert.equal([...list.querySelectorAll('.page-group')].filter(item => item.textContent === '店铺').length, 1);
	const title = app.site.pages[1].meta.name;
	await edit(find('[aria-label="搜索页面、分组或数据表"]'), title);
	assert.equal(find('.page-group').textContent, '店铺');
	const row = find('.page-links button');
	assert.equal(row.getAttribute('aria-label'), '店铺 / ' + title);
	assert.notEqual(row.dataset.size, 'icon-sm');
});

test('工作台标签不显示重复原生提示，普通对话框和大型编辑器分别提供窗口操作', async t => {
	const { find, click, window } = await workspace(t, storefront());
	assert.equal(find('.editor-switch').hasAttribute('title'), false);
	await click('重命名页面');
	assert.equal(window.document.querySelector('dialog [title="最大化窗口"]'), null);
	await click('取消');
	await click('精细样式');
	await click('最大化窗口');
	assert.ok(find('dialog').classList.contains('dialog-maximized'));
	await click('还原窗口');
	assert.ok(!find('dialog').classList.contains('dialog-maximized'));
	await click('取消');
});

test('表单校验将第一处错误带入视野，修正后可返回核对', async t => {
	const { click, edit, find, window } = await workspace(t, emptyApp());
	await click('从表单开始');
	await edit(find('input[placeholder="例如 场地申请"]'), '验收');
	await click('单行文本');
	await click('核对数据表');
	const field = find('[aria-label="字段名 1"]');
	assert.equal(window.document.activeElement, field);
	assert.match(find('dialog [role=alert]').textContent, /字段名 1/);
	await edit(field, '名称');
	assert.equal(window.document.querySelector('dialog [role=alert]'), null);
	await click('核对数据表');
	assert.ok(find('dialog[aria-label="确认表单与数据表"]'));
});

test('专注画布暂时隐藏左右栏和输出，跨模块恢复原工具和实际尺寸', async t => {
	const { find, click, window, draft } = await workspace(t, storefront());
	const before = draft();
	await click('插入组件');
	await click('按实际尺寸查看');
	await click('收起属性栏');
	await click('数据模型');
	await click('页面设计');
	assert.equal(find('[role=tab][aria-selected=true]').textContent, '组件');
	assert.equal(find('.artboard').style.maxWidth, 'none');
	await click('输出');
	const focus = () => window.simulate(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'F8' })));
	await focus();
	assert.ok(find('.page-sidebar').hidden && find('.studio-dock').hidden);
	await focus();
	assert.ok(!find('.page-sidebar').hidden && !find('.studio-dock').hidden);
	assert.ok(find('.page-inspector').hidden);
	await click('展开属性栏');
	const divider = find('.divider-right');
	const press = key => window.simulate(() => divider.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })));
	await press('ArrowLeft');
	assert.ok(find('.page-workspace').style.getPropertyValue('--props'));
	await press('Home');
	assert.equal(find('.page-workspace').style.getPropertyValue('--props'), '');
	assert.deepEqual(draft(), before);
});

test('画布放大和平移不改变设备宽度，预览适应窗口，退出恢复倍率', async t => {
	const { find, choose, click, window, draft } = await workspace(t, storefront());
	const before = draft();
	const width = () => find('[aria-label="画布宽度"]').value;
	const viewport = width();
	await choose(find('[aria-label="画布缩放"]'), '2');
	assert.equal(find('.artboard').style.width, Number(viewport) * 2 + 'px');
	assert.equal(width(), viewport);
	await click('平移画布');
	// jsdom has no pointer capture, layout or frame scrolling. Model a 2× frame and verify
	// that stage pixels and iframe CSS pixels are applied to their respective scroll owners.
	const surface = find('.canvas-hand');
	const frame = find('.artboard iframe');
	Object.defineProperty(frame, 'offsetWidth', { value: Number(viewport) });
	frame.getBoundingClientRect = () => ({ width: 2 * Number(viewport) });
	let top;
	frame.contentWindow.scrollTo = position => { top = position.top; };
	let captured;
	surface.setPointerCapture = id => { captured = id; };
	surface.hasPointerCapture = id => captured === id;
	const pointer = (type, clientX, clientY) => {
		const event = new window.MouseEvent(type, { clientX, clientY, bubbles: true });
		Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
		surface.dispatchEvent(event);
	};
	pointer('pointerdown', 210, 130);
	pointer('pointermove', 110, 70);
	assert.equal(find('.canvas-stage').scrollLeft, 100);
	assert.equal(top, 30);
	await window.simulate(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })));
	assert.equal(find('.canvas-hand'), null);
	await click('预览');
	assert.equal(find('.artboard').style.maxWidth, '100%');
	await click('退出预览');
	await click('缩小画布');
	assert.equal(find('.artboard').style.width, Number(viewport) * 1.5 + 'px');
	await click('适应画布');
	assert.equal(find('.artboard').style.maxWidth, '100%');
	assert.deepEqual(draft(), before);
});

test('图层检索命中折叠容器里的文字，清空查询保留定位且不修改页面', async t => {
	const { find, click, edit, window, draft } = await workspace(t, storefront());
	const before = draft();
	await window.simulate(() => find('[role=tab][id$="-trigger-layers"]').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })));
	await window.simulate(() => find('[aria-label="收起品牌介绍"]').click());
	const input = find('[aria-label="查找图层"]');
	const press = key => window.simulate(() => input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
	await edit(input, 'yeli');
	await press('Enter');
	const active = () => find('.layer-tree [aria-pressed=true]').textContent;
	assert.equal(active(), '品牌标识');
	await press('Escape');
	assert.equal(input.value, '');
	assert.equal(active(), '品牌标识');
	await edit(input, '品牌');
	await click('下一处 · Enter');
	await click('上一处 · Shift + Enter');
	assert.equal(active(), '品牌标识');
	assert.deepEqual(draft(), before);
});

test('面板换边与浮动保留布局分区，不写入设计历史', async t => {
	const { window, click, find, draft } = await workspace(t, storefront());
	const before = draft();
	const layout = find('.property-header [id$="-trigger-layout"]');
	await window.simulate(() => layout.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })));
	await click('属性栏停靠左侧');
	assert.equal(find('.page-sidebar').dataset.dock, 'right');
	await click('浮动属性栏');
	assert.equal(find('.page-inspector').dataset.dock, 'float');
	await click('属性栏停靠右侧');
	assert.equal(find('.page-sidebar').dataset.dock, 'left');
	assert.equal(layout.getAttribute('aria-selected'), 'true');
	assert.deepEqual(draft(), before);
});

test('多选以首层为基准，两个同级图层一次对齐和撤销', async t => {
	const { find, window, canvas, click, draft } = await workspace(t, storefront());
	const ids = ['eyebrow', 'headline', 'intro'];
	for (const [index, id] of ids.entries()) {
		const button = find('[data-page-node="' + id + '"]');
		await window.simulate(() => button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, shiftKey: index > 0 })));
		const item = canvas().querySelector('[data-renderer-id="' + id + '"]');
		item.getBoundingClientRect = () => new window.DOMRect(index * 20, 40, 100, 30);
		item.getClientRects = () => [item.getBoundingClientRect()];
		item.style.left = 'auto';
	}
	assert.match(find('.alignment').textContent, /已选 3/);
	await click('左对齐');
	const children = draft().site.pages[0].components[0].children[0].children[0].children[0].children;
	assert.deepEqual(Array.from(children, child => child.style.left), [undefined, -20, -40]);
	await click('撤销');
	assert.ok(!draft());
});

test('锁定容器覆盖子层，拒绝快捷键和祖先删除，解锁后可编辑', async t => {
	const { click, find, window, canvas, draft } = await workspace(t, storefront());
	const before = draft();
	await click('锁定 · 品牌介绍');
	const child = find('[data-page-node="headline"]');
	await window.simulate(() => child.click());
	assert.equal(child.draggable, false);
	assert.equal(canvas().querySelector('[data-renderer-id="headline"]').draggable, false);
	assert.equal(canvas().querySelector('.layout-handles'), null);
	assert.match(find('.locked-inspector').textContent, /品牌介绍/);
	await window.simulate(() => child.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));
	assert.deepEqual(draft(), before);
	await window.simulate(() => find('[data-page-node="cover"]').click());
	await click('删除');
	assert.deepEqual(draft(), before);
	await click('解锁 · 品牌介绍');
	await window.simulate(() => child.click());
	assert.equal(child.draggable, true);
	assert.ok(find('.site-inspector textarea'));
});

test('参考线按设备隔离，预览退出后恢复且不写入页面', async t => {
	const { click, edit, find, draft } = await workspace(t, storefront());
	const before = draft();
	await click('管理参考线');
	await click('添加参考线');
	await edit(find('[aria-label="位置 1"]'), '320');
	await click('应用');
	assert.equal(find('.reference-x').textContent, '320');
	await click('手机');
	assert.equal(find('.reference-x'), null);
	await click('桌面');
	await click('预览');
	assert.equal(find('.canvas-rulers'), null);
	await click('退出预览');
	assert.equal(find('.reference-x').textContent, '320');
	assert.deepEqual(draft(), before);
});

test('拖出面板再靠边换位，标尺松手按文档坐标创建参考线', async t => {
	const { window, click, find, draft } = await workspace(t, storefront());
	const before = draft();
	// Supply the browser geometry and capture API absent in jsdom. React handles every pointer event.
	const capture = new Map();
	window.Element.prototype.setPointerCapture = function (id) { capture.set(id, this); };
	window.Element.prototype.hasPointerCapture = function (id) { return capture.get(id) === this; };
	const dispatch = (element, type, x, y) => window.simulate(() => {
		const event = new window.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
		Object.defineProperty(event, 'pointerId', { value: 1 });
		element.dispatchEvent(event);
	});
	find('.page-workspace').getBoundingClientRect = () => new window.DOMRect(60, 80, 1200, 600);
	const grip = find('.page-inspector .dock-grip');
	grip.parentElement.getBoundingClientRect = () => new window.DOMRect(990, 80, 270, 27);
	await dispatch(grip, 'pointerdown', 1020, 90);
	await dispatch(grip, 'pointermove', 620, 190);
	assert.equal(find('.page-inspector').dataset.dock, 'float');
	assert.equal(find('.page-inspector').style.getPropertyValue('--dock-x'), '530px');
	await dispatch(grip, 'pointermove', 76, 190);
	await dispatch(grip, 'pointerup', 76, 190);
	assert.equal(find('.page-inspector').dataset.dock, 'left');
	assert.equal(find('.page-sidebar').dataset.dock, 'right');
	const frame = find('.artboard iframe');
	Object.defineProperty(frame, 'offsetWidth', { value: 1120 });
	frame.getBoundingClientRect = () => new window.DOMRect(122, 122, 560, 400);
	find('.canvas-stage').getBoundingClientRect = () => new window.DOMRect(100, 100, 604, 444);
	await click('显示标尺与参考线');
	const ruler = find('.measure-x');
	ruler.getBoundingClientRect = () => new window.DOMRect(100, 100, 604, 18);
	await dispatch(ruler, 'pointerdown', 180, 108);
	await dispatch(ruler, 'pointermove', 222, 108);
	await dispatch(ruler, 'pointerup', 222, 108);
	await dispatch(ruler, 'lostpointercapture', 222, 108);
	assert.equal(find('.reference-x').textContent, '200');
	assert.deepEqual(draft(), before);
});
