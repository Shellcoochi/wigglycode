/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { drag } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
const bundle = buildSync({
	stdin: {
		resolveDir: root, contents: `
			export * from './webview-ui/src/studio/pageMove';
			import { customerApp } from './src/application';
			import { collectionBlock, group, sitePage, text } from './src/site';
			const [table] = customerApp().tables;
			const list = collectionBlock('cards', table, undefined, ['name', 'phone']);
			list.id = 'list';
			const [name, phone, detail] = list.children;
			name.id = 'name';
			phone.id = 'phone';
			detail.id = 'detail';
			list.children = [name, group('contact', '联系方式', [phone]), detail];
			export const page = sitePage('home', '首页', [
				group('main', '正文', [list]), group('empty', '空容器', []),
				text('title', '标题', '客户', {}), collectionBlock('cards', table), collectionBlock('metric', table)
			]);
		`
	},
	bundle: true, write: false, jsx: 'automatic', globalName: 'moves',
	loader: { '.css': 'empty' }, alias: { '@': join(root, 'webview-ui/src') }
}).outputFiles[0].text;

/** DOM layout and the read-protected HTML drag store are the two missing browser APIs in jsdom. */
function setup(t) {
	const { window } = new JSDOM('<button data-page-node="title">标题</button><iframe></iframe>', { runScripts: 'outside-only' });
	t.after(() => window.close());
	window.CSS = { escape: id => id };
	window.eval(bundle);
	return window;
}

test('卡片字段、详情和包着字段的容器不可跨列表，整个集合可以跨容器移动', t => {
	const { page, canMoveNode, findCard } = setup(t).moves;
	assert.equal(findCard(page, 'list').id, 'list');
	assert.equal(findCard(page, 'phone').id, 'list');
	assert.equal(findCard(page, 'main'), undefined);
	for (const id of ['phone', 'detail', 'contact']) {
		assert.equal(canMoveNode(page, id, 'empty'), false);
		assert.equal(canMoveNode(page, id, 'collection-cards'), false);
		assert.equal(canMoveNode(page, id, 'list'), true);
	}
	assert.equal(canMoveNode(page, 'main', 'contact'), false);
	assert.equal(canMoveNode(page, 'main', 'empty'), true);
	assert.equal(canMoveNode(page, 'list', 'main'), true);
	assert.equal(canMoveNode(page, 'title', 'contact'), true);
	assert.equal(canMoveNode(page, 'collection-metric', 'contact'), false);
	assert.equal(canMoveNode(page, 'title', 'collection-metric'), false);
	assert.equal(canMoveNode(page, 'root', 'empty'), false);
});

test('结构树与画布忽略原位放置，重排按移除后的索引计算', t => {
	const { page, projectDrop } = setup(t).moves;
	const source = { kind: 'move', id: 'contact' };
	for (const [id, position] of [['contact', 'inside'], ['name', 'bottom'], ['detail', 'top']]) {
		assert.equal(projectDrop(page, source, { id, position }), undefined);
	}
	const after = projectDrop(page, source, { id: 'detail', position: 'bottom' });
	assert.equal(after.parentId, 'list');
	assert.equal(after.index, 2);
	assert.equal(after.issue, undefined);
	const across = projectDrop(page, source, { id: 'collection-cards', position: 'inside' });
	assert.match(across.issue, /原列表/);
});

test('插入字段和详情受原列表约束，数据区块不能嵌套，普通素材可跨卡片', t => {
	const { page, projectDrop } = setup(t).moves;
	const insert = (id, options, target) => projectDrop(page, {
		kind: 'insert', id, ...options, insert: assert.fail
	}, { id: target, position: 'inside' });
	for (const id of ['field', 'detail']) {
		const bound = { cardId: 'list' };
		assert.equal(insert(id, bound, 'contact').issue, undefined);
		assert.match(insert(id, bound, 'empty').issue, /原列表/);
		assert.match(insert(id, bound, 'collection-cards').issue, /原列表/);
	}
	assert.match(insert('cards', { collection: true }, 'contact').issue, /嵌套/);
	assert.equal(insert('cards', { collection: true }, 'empty').issue, undefined);
	assert.match(insert('text', {}, 'collection-metric').issue, /不支持/);
	assert.equal(insert('text', {}, 'collection-cards').issue, undefined);
});

/** Keep a single design ID per layer while rendering the same subtree for three records. */
function setupCanvas(t) {
	const { moves, document } = setup(t);
	const body = document.querySelector('iframe').contentDocument.body;
	body.innerHTML = `<main class="site-content"><div data-renderer-id="root">
		<div data-renderer-id="list"><ul class="site-cards">${[1, 2, 3].map(row => `
			<li style="display:flex;flex-direction:column" data-record-id="${row}">
				<span data-renderer-id="name"></span><div data-renderer-id="contact"></div><button data-renderer-id="detail"></button>
			</li>`).join('')}</ul></div>
		<div data-renderer-id="empty"></div>
	</div></main>`;
	const calls = [];
	const session = new moves.PageDrag();
	const disconnect = moves.connectPageMoves(body, moves.page, session, (source, ...args) => {
		calls.push([source.kind, source.id, ...args]);
	});
	const guide = body.querySelector('.drop-guide');
	const third = body.querySelector('[data-record-id="3"]');
	const name = third.querySelector('span');
	const detail = third.querySelector('button');
	detail.getBoundingClientRect = () => new body.ownerDocument.defaultView.DOMRect(430, 150, 110, 40);
	const empty = body.querySelector('[data-renderer-id="empty"]');
	const layer = document.querySelector('button');
	layer.ondragstart = event => session.start(event.dataTransfer, { kind: 'move', id: layer.dataset.pageNode });
	return { moves, session, calls, disconnect, guide, third, name, detail, empty, layer };
}

test('第三张卡片内重排使用该行坐标，越界、原位与取消不写入', t => {
	const { session, calls, guide, third, name, detail, empty } = setupCanvas(t);
	const reorder = drag(name, third);
	assert.equal(guide.dataset.edge, 'bottom');
	assert.equal(guide.style.left, '430px');
	assert.equal(reorder.transfer.dropEffect, 'move');
	reorder.drop();
	assert.deepEqual(calls, [['move', 'name', 'list', 2, '3']]);
	const invalid = drag(detail, empty);
	assert.equal(guide.dataset.edge, 'blocked');
	assert.equal(invalid.transfer.dropEffect, 'none');
	invalid.drop();
	const unchanged = drag(name, name);
	assert.equal(guide.hidden, true);
	unchanged.drop();
	assert.equal(calls.length, 1);
	drag(name, third).cancel();
	assert.equal(guide.hidden, true);
	assert.equal(session.source, undefined);
	assert.equal(calls.length, 1);
});

test('卡片间隙不能借用第一条记录作为落点', t => {
	const { calls, guide, third, detail } = setupCanvas(t);
	const gap = drag(detail, third.parentElement);
	assert.equal(guide.hidden, true);
	assert.equal(gap.transfer.dropEffect, 'none');
	gap.drop();
	assert.deepEqual(calls, []);
});

test('结构树可以拖入空容器或插在其旁边，断开后不再处理拖动', t => {
	const { calls, disconnect, guide, layer, empty } = setupCanvas(t);
	const insert = drag(layer, empty);
	assert.equal(guide.dataset.edge, 'inside');
	insert.drop();
	assert.deepEqual(calls.at(-1), ['move', 'title', 'empty', 0, undefined]);
	empty.parentElement.style.flexDirection = 'row';
	empty.getBoundingClientRect = () => new empty.ownerDocument.defaultView.DOMRect(456, 150, 200, 60);
	const beside = drag(layer, empty);
	assert.equal(guide.dataset.edge, 'left');
	beside.drop();
	assert.deepEqual(calls.at(-1), ['move', 'title', 'root', 1, undefined]);
	disconnect();
	assert.equal(guide.isConnected, false);
	drag(layer, empty).drop();
	assert.equal(calls.length, 2);
});

test('素材拖入第三条记录使用复制语义，越界、外部和标识不匹配的拖动不写入', t => {
	const { moves, session, calls, layer, third, empty, guide } = setupCanvas(t);
	const source = { kind: 'insert', id: 'detail', cardId: 'list', insert: assert.fail };
	layer.ondragstart = event => session.start(event.dataTransfer, source);
	const valid = drag(layer, third);
	assert.equal(valid.transfer.effectAllowed, 'copy');
	assert.equal(valid.transfer.dropEffect, 'copy');
	valid.drop();
	assert.deepEqual(calls, [['insert', 'detail', 'list', 3, '3']]);
	const outside = drag(layer, empty);
	assert.equal(guide.dataset.edge, 'blocked');
	outside.drop();
	const mismatch = drag(layer, third);
	mismatch.transfer.setData(mismatch.transfer.types[0], 'other');
	mismatch.drop();
	assert.equal(session.source, undefined);
	layer.ondragstart = event => event.dataTransfer.setData(moves.pageNodeMime, 'title');
	drag(layer, empty).drop();
	assert.equal(guide.hidden, true);
	assert.equal(calls.length, 1);
});
