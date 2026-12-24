/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { setupEditor } from './editorFixture.mjs';

const root = join(import.meta.dirname, '..');
const bundle = buildSync({
	stdin: {
		resolveDir: root, loader: 'tsx', contents: `
			import { act, useState } from 'react';
			import { createRoot } from 'react-dom/client';
			import { LayoutSettings } from './webview-ui/src/studio/LayoutSettings';
			import { connectLayoutHandles } from './webview-ui/src/studio/layoutHandles';
			window.handles = connectLayoutHandles;
			window.simulate = action => act(async () => action());
			window.renderLayout = (initial, change) => {
				function Inspector() {
					const [node, update] = useState(initial);
					return <LayoutSettings node={node} change={patch => {
						change(patch);
						update({ ...node, style: { ...node.style, ...patch } });
					}} />;
				}
				const root = createRoot(document.getElementById('root'));
				return act(async () => root.render(<Inspector />));
			};
		`
	},
	bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty' },
	alias: { '@': join(root, 'webview-ui/src') }
});

/** Read the incremental patches sent to the actual workspace, including explicit clears. */
test('切换嵌套网格、自由定位和尺寸模式只修改相应属性', async t => {
	const { pickOption, window, click, find, choose, edit } = setupEditor(t, {}, bundle, '');
	const edits = [];
	const node = { id: 'inner', isContainer: true, props: { direction: 'col' }, style: { paddingBlock: 'clamp(12px, 5vw, 60px)' } };
	await window.renderLayout(node, patch => edits.push(structuredClone(patch)));
	const control = label => [...window.document.querySelectorAll('label')].find(item => item.firstChild.textContent === label);
	await click('网格');
	assert.deepEqual(edits.at(-1), { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' });
	await pickOption('网格列数', '4 列');
	assert.equal(edits.at(-1).gridTemplateColumns, 'repeat(4, minmax(0, 1fr))');
	await click('横向排列');
	await pickOption('换行', '自动换行');
	assert.deepEqual(edits.at(-1), { flexWrap: 'wrap' });
	await pickOption('水平分布', '两端分散');
	assert.deepEqual(edits.at(-1), { justifyContent: 'space-between' });
	await click('网格');
	assert.equal(edits.at(-1).gridTemplateColumns, 'repeat(4, minmax(0, 1fr))');
	await edit(find('.layout-dimension input'), '157');
	assert.deepEqual(edits.at(-1), { width: 157 });
	await pickOption('宽度', '填满');
	assert.deepEqual(edits.at(-1), { width: '100%' });
	await edit(control('最小高度').querySelector('input'), '28');
	assert.deepEqual(edits.at(-1), { minHeight: 28 });
	await edit(control('内边距').querySelector('input'), '0');
	assert.deepEqual(edits.at(-1), { padding: 0, paddingBlock: undefined, paddingInline: undefined });
	await click('自由定位');
	assert.deepEqual(edits.at(-1), { position: 'absolute', left: 0, top: 0 });
	await edit(control('距左').querySelector('input'), '16');
	await click('右上');
	assert.deepEqual(edits.at(-1), { left: undefined, top: 0, right: 16 });
	await click('跟随布局');
	assert.equal(edits.at(-1).position, undefined);
	assert.equal(edits.at(-1).right, undefined);
});

/** Supply geometry and native pointer capture, the two browser facilities missing from jsdom. */
function canvas(t, style, guides) {
	const { window } = setupEditor(t, {}, bundle, '');
	const frame = window.document.createElement('iframe');
	window.document.body.append(frame);
	const doc = frame.contentDocument;
	const view = doc.defaultView;
	const captures = new Map();
	view.Element.prototype.setPointerCapture = function (id) { captures.set(id, this); };
	view.Element.prototype.hasPointerCapture = function (id) { return captures.get(id) === this; };
	view.Element.prototype.releasePointerCapture = function (id) { captures.delete(id); };
	doc.body.innerHTML = '<main class="site-content"><div data-renderer-id="heading"></div><div data-renderer-id="heading"></div></main>';
	const [other, target] = doc.querySelectorAll('[data-renderer-id]');
	for (const item of [target, other]) {
		item.style.cssText = style;
		item.getBoundingClientRect = () => new view.DOMRect(30, 20, parseFloat(item.style.width), parseFloat(item.style.height));
	}
	const edits = [];
	const dispose = window.handles(target, change => edits.push(structuredClone(change)), guides);
	const pointer = (element, type, x, y, shiftKey = false, altKey = false) => {
		const event = new view.MouseEvent('pointer' + type, { clientX: x, clientY: y, shiftKey, altKey, bubbles: true, cancelable: true });
		Object.defineProperty(event, 'pointerId', { value: 1 });
		element.dispatchEvent(event);
	};
	const key = (element, type, value, options) => {
		const event = new element.ownerDocument.defaultView.KeyboardEvent('key' + type, { key: value, bubbles: true, cancelable: true, ...options });
		element.dispatchEvent(event);
		return event.defaultPrevented;
	};
	const grip = which => doc.querySelector('[data-grip="' + which + '"]');
	return { doc, host: window.document, view, target, other, pointer, key, grip, edits, dispose, captures };
}

test('缩放手柄同步预览重复项，松手只提交一次且保留原约束', t => {
	const { doc, target, other, grip, pointer, edits, dispose } = canvas(t, 'width:120px;height:60px;min-width:20px;transition:all 1s');
	const before = target.style.cssText;
	assert.equal(grip('nw'), null);
	pointer(grip('se'), 'down', 150, 80);
	pointer(doc, 'move', 190, 85, true);
	assert.equal(target.style.width, '160px');
	assert.equal(other.style.height, '80px');
	assert.equal(target.style.minWidth, '20px');
	assert.equal(edits.length, 0);
	pointer(doc, 'up', 210, 90, true);
	assert.deepEqual(edits, [{ width: 180, height: 90 }]);
	assert.equal(target.style.cssText, before);
	assert.equal(other.style.cssText, before);
	pointer(grip('s'), 'down', 150, 80);
	pointer(doc, 'move', 150, 100);
	pointer(doc, 'up', 150, 80);
	assert.equal(edits.length, 1);
	dispose();
	assert.equal(doc.querySelector('.layout-handles'), null);
});

test('自由移动保留右下锚点，缩放时保持对边，取消和卸载不写入', t => {
	const { doc, view, target, other, pointer, grip, edits, dispose, captures } = canvas(t,
		'width:120px;height:60px;position:absolute;right:20px;bottom:8px');
	const before = target.style.cssText;
	pointer(target, 'down', 50, 40);
	pointer(doc, 'move', 65, 30);
	assert.equal(other.style.right, '5px');
	assert.equal(target.style.bottom, '18px');
	pointer(doc, 'up', 65, 30);
	assert.deepEqual(edits, [{ right: 5, bottom: 18 }]);
	pointer(grip('se'), 'down', 150, 80);
	pointer(doc, 'up', 166, 85);
	assert.deepEqual(edits.at(-1), { width: 136, height: 65, right: 4, bottom: 3 });
	pointer(grip('nw'), 'down', 30, 20);
	pointer(doc, 'up', 45, 25);
	assert.deepEqual(edits.at(-1), { width: 105, height: 55 });
	pointer(target, 'down', 50, 40);
	pointer(doc, 'move', 80, 25);
	doc.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	pointer(doc, 'up', 80, 25);
	assert.equal(target.style.cssText, before);
	assert.equal(captures.size, 0);
	pointer(grip('n'), 'down', 30, 20);
	pointer(doc, 'move', 0, 0);
	pointer(doc, 'cancel', 0, 0);
	assert.equal(other.style.cssText, before);
	pointer(target, 'down', 30, 20);
	pointer(doc, 'move', 0, 0);
	dispose();
	pointer(doc, 'up', 1, 1);
	assert.equal(other.style.cssText, before);
	assert.equal(edits.length, 3);
	assert.equal(captures.size, 0);
});

test('向锚点拖动时，尺寸限制同时约束定位偏移', t => {
	const { doc, pointer, grip, edits, dispose } = canvas(t,
		'width:120px;height:60px;position:absolute;left:20px;top:12px;max-width:130px;min-height:30px');
	pointer(grip('nw'), 'down', 30, 20);
	pointer(doc, 'up', 0, 76);
	assert.deepEqual(edits, [{ width: 130, left: 10, height: 30, top: 42 }]);
	dispose();
});

test('重复微调和同时按住两个方向键只提交一次，保留原锚点和全部卡片的实时预览', t => {
	const { doc, target, other, key, edits, dispose } = canvas(t,
		'width:120px;height:60px;position:absolute;right:20px;bottom:8px');
	const before = target.style.cssText;
	assert.ok(key(target, 'down', 'ArrowRight'));
	assert.equal(other.style.right, '19px');
	key(target, 'down', 'ArrowRight', { repeat: true });
	key(target, 'down', 'ArrowUp', { shiftKey: true });
	key(target, 'up', 'ArrowRight');
	assert.equal(target.style.right, '18px');
	assert.equal(target.style.bottom, '18px');
	const readout = doc.querySelector('.layout-handles output');
	assert.equal(readout.hidden, false);
	assert.equal(readout.textContent, '距右 18 px · 距下 18 px');
	assert.deepEqual(edits, []);
	key(target, 'up', 'ArrowUp');
	assert.deepEqual(edits, [{ right: 18, bottom: 18 }]);
	assert.equal(target.style.cssText, before);
	assert.equal(other.style.cssText, before);
	assert.equal(readout.hidden, true);
	dispose();
});

test('图层可直接微调，输入、菜单、弹窗和现有快捷键保留键盘焦点', t => {
	const { doc, host, target, key, edits, dispose } = canvas(t, 'width:120px;height:60px;position:absolute;left:10px;top:5px');
	const layer = host.createElement('button');
	layer.dataset.pageNode = 'heading';
	host.body.append(layer);
	for (const source of [doc, host]) {
		const controls = source.createElement('div');
		controls.innerHTML = '<input><select></select><textarea></textarea><div contenteditable="true"><span></span></div><div role="menu"><button></button></div>';
		source.body.append(controls);
		for (const element of controls.querySelectorAll('input, select, textarea, span, button')) {
			assert.equal(key(element, 'down', 'ArrowRight'), false);
		}
		const dialog = source.createElement('dialog');
		source.body.append(dialog);
		dialog.showModal();
		assert.equal(key(target, 'down', 'ArrowDown'), false);
		assert.equal(key(layer, 'down', 'ArrowDown'), false);
		dialog.close();
	}
	for (const modifier of ['isComposing', 'metaKey', 'ctrlKey', 'altKey']) {
		assert.equal(key(layer, 'down', 'ArrowUp', { [modifier]: true }), false);
	}
	key(layer, 'down', 'ArrowLeft', { shiftKey: true });
	key(layer, 'up', 'ArrowLeft');
	assert.deepEqual(edits, [{ left: 0 }]);
	dispose();
	assert.equal(key(layer, 'down', 'ArrowLeft'), false);
	assert.equal(key(target, 'down', 'ArrowLeft'), false);
});

test('微调取消、反向回到原点、窗口失焦和卸载都不写历史', t => {
	const { target, view, key, edits, dispose } = canvas(t, 'width:120px;height:60px;position:absolute;left:10px;top:5px');
	const before = target.style.cssText;
	key(target, 'down', 'ArrowUp');
	assert.ok(key(target, 'down', 'Escape'));
	key(target, 'down', 'ArrowUp', { repeat: true });
	key(target, 'up', 'ArrowUp');
	assert.equal(target.style.cssText, before);
	key(target, 'down', 'ArrowUp');
	key(target, 'down', 'ArrowDown');
	key(target, 'up', 'ArrowUp');
	key(target, 'up', 'ArrowDown');
	key(target, 'down', 'ArrowLeft');
	view.dispatchEvent(new view.Event('blur'));
	key(target, 'up', 'ArrowLeft');
	key(target, 'down', 'ArrowRight');
	dispose();
	assert.equal(target.style.cssText, before);
	key(target, 'up', 'ArrowRight');
	assert.deepEqual(edits, []);
});

test('自由拖动展示父容器与同级元素对齐线，Alt 暂停吸附，缩放手柄不吸附', t => {
	const { doc, view, target, pointer, grip, edits, dispose } = canvas(t,
		'width:120px;height:60px;position:absolute;left:30px;top:20px');
	const parent = target.parentElement;
	parent.getBoundingClientRect = () => new view.DOMRect(0, 0, 400, 240);
	const sibling = doc.createElement('div');
	sibling.dataset.rendererId = 'title';
	sibling.getBoundingClientRect = () => new view.DOMRect(48, 36, 160, 90);
	parent.append(sibling);
	const x = doc.querySelector('[data-guide=x]');
	const y = doc.querySelector('[data-guide=y]');
	pointer(target, 'down', 50, 40);
	pointer(doc, 'move', 65, 53);
	assert.equal(x.hidden || y.hidden, false);
	assert.equal(x.style.left, '48px');
	assert.equal(y.style.top, '36px');
	assert.equal(target.style.left, '48px');
	assert.equal(target.style.top, '36px');
	pointer(doc, 'move', 65, 53, false, true);
	assert.equal(x.hidden && y.hidden, true);
	assert.equal(target.style.left, '45px');
	pointer(doc, 'up', 65, 53, false, true);
	assert.deepEqual(edits, [{ left: 45, top: 33 }]);
	pointer(target, 'down', 50, 40);
	pointer(doc, 'up', 22, 198);
	assert.deepEqual(edits.at(-1), { left: 0, top: 180 });
	assert.equal(x.hidden && y.hidden, true);
	pointer(grip('nw'), 'down', 30, 20);
	pointer(doc, 'up', 45, 33);
	assert.deepEqual(edits.at(-1), { width: 105, height: 47, left: 45, top: 33 });
	dispose();
});

test('自由定位将中心吸附到手动参考线与父容器中轴，Alt 暂停吸附', t => {
	const { target, pointer, doc, view } = canvas(t,
		'width:120px;height:60px;position:absolute;left:30px;top:20px', [{ axis: 'x', value: 110 }]);
	target.parentElement.getBoundingClientRect = () => new view.DOMRect(0, 0, 400, 240);
	pointer(target, 'down', 50, 40);
	pointer(doc, 'move', 68, 108);
	assert.equal(target.style.left, '50px');
	assert.equal(target.style.top, '90px');
	pointer(doc, 'move', 68, 108, false, true);
	assert.equal(target.style.left, '48px');
	assert.equal(target.style.top, '88px');
	pointer(doc, 'up', 68, 108);
});
