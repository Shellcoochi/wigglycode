/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { JSDOM } from 'jsdom';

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

/** Trigger the same listeners as an external tree drag or an internal canvas move. */
function drag(source, target) {
	const payload = new Map();
	const transfer = { types: [], setData(type, id) { payload.set(type, id); this.types.push(type); } };
	const emit = (element, type) => {
		const event = new element.ownerDocument.defaultView.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 460, clientY: 180 });
		Object.defineProperty(event, 'dataTransfer', { value: transfer });
		element.dispatchEvent(event);
	};
	emit(source, 'dragstart');
	emit(target, 'dragover');
	return () => {
		transfer.getData = type => payload.get(type);
		emit(target, 'drop');
		emit(source, 'dragend');
	};
}

test('第三张卡片内重排使用该行坐标，越界与取消不写入，结构树可以拖入空容器', t => {
	const { moves, document } = setup(t);
	const body = document.querySelector('iframe').contentDocument.body;
	body.innerHTML = `<main class="site-content"><div data-renderer-id="root">
		<div data-renderer-id="list"><ul>${[1, 2, 3].map(row => `
			<li style="display:flex;flex-direction:column" data-record-id="${row}">
				<span data-renderer-id="name"></span><div data-renderer-id="contact"></div><button data-renderer-id="detail"></button>
			</li>`).join('')}</ul></div>
		<div data-renderer-id="empty"></div>
	</div></main>`;
	const calls = [];
	const disconnect = moves.connectPageMoves(body, moves.page, (...args) => calls.push(args));
	const guide = body.querySelector('.drop-guide');
	const third = body.querySelector('[data-record-id="3"]');
	const name = third.querySelector('span');
	const detail = third.querySelector('button');
	detail.getBoundingClientRect = () => new body.ownerDocument.defaultView.DOMRect(430, 150, 110, 40);
	const reorder = drag(name, third);
	assert.equal(guide.dataset.edge, 'bottom');
	assert.equal(guide.style.left, '430px');
	reorder();
	assert.deepEqual(calls, [['name', 'list', 2, '3']]);
	const empty = body.querySelector('[data-renderer-id="empty"]');
	const invalid = drag(detail, empty);
	assert.equal(guide.dataset.edge, 'blocked');
	invalid();
	assert.equal(calls.length, 1);
	drag(name, third);
	name.dispatchEvent(new body.ownerDocument.defaultView.Event('dragend', { bubbles: true }));
	assert.equal(guide.hidden, true);
	assert.equal(calls.length, 1);
	const layer = document.querySelector('button');
	layer.ondragstart = event => event.dataTransfer.setData(moves.pageNodeMime, layer.dataset.pageNode);
	const insert = drag(layer, empty);
	assert.equal(guide.dataset.edge, 'inside');
	insert();
	assert.deepEqual(calls.at(-1), ['title', 'empty', 0, undefined]);
	empty.parentElement.style.flexDirection = 'row';
	empty.getBoundingClientRect = () => new body.ownerDocument.defaultView.DOMRect(456, 150, 200, 60);
	const beside = drag(layer, empty);
	assert.equal(guide.dataset.edge, 'left');
	beside();
	assert.deepEqual(calls.at(-1), ['title', 'root', 1, undefined]);
	disconnect();
	assert.equal(guide.isConnected, false);
	drag(layer, empty)();
	assert.equal(calls.length, 3);
});
