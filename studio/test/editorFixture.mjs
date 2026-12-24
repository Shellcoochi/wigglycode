/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { JSDOM, VirtualConsole } from 'jsdom';

/** Simulate only missing browser primitives and the desktop bridge. Run the actual editor and its iframe. */
export function setupEditor(t, bridge, bundle, stylesheet, url) {
	const resources = '<meta name="application-stylesheet" content="data:text/css;base64,' + stylesheet.toString('base64') + '">';
	const virtualConsole = new VirtualConsole();
	// jsdom does not yet implement CSS layers. Check the embedded bytes instead of stylesheet layout.
	virtualConsole.on('jsdomError', error => {
		if (error.type !== 'css parsing') { throw error; }
	});
	const { window } = new JSDOM(resources + '<div id="root"></div>', { url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
	window.TextDecoder = TextDecoder;
	window.Element.prototype.scrollIntoView = () => {};
	const frame = window.HTMLIFrameElement.prototype;
	const { get } = Object.getOwnPropertyDescriptor(frame, 'contentDocument');
	Object.defineProperty(frame, 'contentDocument', { get() {
		const document = get.call(this);
		if (document) {
			const view = document.defaultView;
			view.scrollTo = () => {};
			view.Element.prototype.scrollIntoView = () => {};
			view.HTMLDialogElement.prototype.showModal = window.HTMLDialogElement.prototype.showModal;
			view.HTMLDialogElement.prototype.close = window.HTMLDialogElement.prototype.close;
		}
		return document;
	} });
	const channels = [];
	window.MessageChannel = class extends MessageChannel {
		constructor() { super(); channels.push(this); }
	};
	t.after(() => {
		window.close();
		for (const { port1, port2 } of channels) { port1.close(); port2.close(); }
	});
	window.IS_REACT_ACT_ENVIRONMENT = true;
	window.CSS = { escape: id => id };
	window.structuredClone = structuredClone;
	window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
	window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
	window.HTMLDialogElement.prototype.close = function () { this.open = false; };
	window.wiggly = bridge;
	window.eval(bundle.outputFiles[0].text);
	const find = query => window.document.querySelector(query);
	const button = title => [...window.document.querySelectorAll('button:not([role=combobox])')].find(button => button.textContent === title || button.title === title);
	const edit = (element, value) => window.simulate(() => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
		element.dispatchEvent(new window.Event('input', { bubbles: true }));
	});
	const click = title => window.simulate(() => button(title).click());
	function choose(element, value) {
		if (element.getAttribute('role') === 'combobox') {
			return pick(element, item => item.dataset.value === value);
		}
		return window.simulate(() => {
			element.value = value;
			element.dispatchEvent(new window.Event('change', { bubbles: true }));
		});
	}
	/** Exercise the Radix portal through the same keyboard events used by the inspector. */
	async function pickOption(label, text) {
		const trigger = find('[role="combobox"][aria-label="' + label + '"]');
		return pick(trigger, item => item.textContent === text);
	}
	async function pick(trigger, match) {
		const enter = element => window.simulate(() => element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
		await enter(trigger);
		const option = [...window.document.querySelectorAll('[role="option"]')].find(match);
		await enter(option);
	}
	return { window, find, button, edit, click, choose, pickOption };
}

/** Model the browser drag store across documents. The payload is readable only during drop. */
export function drag(source, target) {
	const payload = new Map();
	const transfer = { types: [], setData(type, id) { payload.set(type, id); this.types.push(type); } };
	const emit = (element, type) => {
		const event = new element.ownerDocument.defaultView.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 460, clientY: 180 });
		Object.defineProperty(event, 'dataTransfer', { value: transfer });
		element.dispatchEvent(event);
	};
	emit(source, 'dragstart');
	emit(target, 'dragover');
	return {
		transfer,
		cancel: () => emit(source, 'dragend'),
		drop() {
			transfer.getData = type => payload.get(type);
			emit(target, 'drop');
			emit(source, 'dragend');
		}
	};
}
