/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Guide } from './Rulers';
import type { DesignerNode } from '../../../src/pageModel';

type Style = NonNullable<DesignerNode['style']>;
type Grip = 'e' | 's' | 'se' | 'n' | 'w' | 'nw' | 'ne' | 'sw' | 'move';

/** The frame has its own document. Only the selectable occurrence gets handles; the remaining
 * occurrences still show the live preview of the same design change. */
const handles = [
	['e', 100, 50], ['s', 50, 100], ['se', 100, 100],
	['n', 50, 0], ['w', 0, 50], ['nw', 0, 0], ['ne', 100, 0], ['sw', 0, 100]
] as const;

/** Allocate a frame-local overlay, outside the rendered page and the layer tree. */
function makeOverlay(doc: Document, absolute: boolean) {
	const overlay = doc.createElement('div');
	overlay.className = 'layout-handles';
	overlay.setAttribute('aria-hidden', 'true');
	const style = doc.createElement('style');
	style.textContent = `
		.layout-handles { position: fixed; z-index: 1001; pointer-events: none; }
		.layout-handles [data-grip] {
			position: absolute; width: 16px; height: 16px; transform: translate(-50%, -50%);
			display: grid; place-items: center; pointer-events: auto; touch-action: none;
		}
		.layout-handles [data-grip]::after {
			content: ''; width: 10px; height: 10px; background: white;
			border: 1.5px solid #276bef; border-radius: 3px;
		}
		.layout-handles [data-grip]:hover::after { background: #276bef; }
		.layout-handles [data-guide] { position: fixed; background: #db3591; }
		.layout-handles output {
			position: absolute; left: 50%; top: calc(100% + 10px); transform: translateX(-50%);
			font: 12px/20px system-ui; color: white; background: #276bef;
			padding: 0 6px; border-radius: 4px; white-space: nowrap;
		}
		[data-editable] .site-content [data-selected][data-free-move] { cursor: move; touch-action: none; }
	`;
	overlay.append(style);
	// In flow the parent positions the leading edges. Only absolute children can
	// resize toward the left or top without unexpectedly moving the opposite edge.
	for (const [grip, x, y] of handles) {
		if (!absolute && (x === 0 || y === 0)) { continue; }
		const item = doc.createElement('span');
		item.dataset.grip = grip;
		item.title = grip.length === 2 ? '拖动调整大小，按住 Shift 保持比例' : x === 50 ? '拖动调整高度' : '拖动调整宽度';
		Object.assign(item.style, { left: x + '%', top: y + '%', cursor: grip + '-resize' });
		overlay.append(item);
	}
	const readout = doc.createElement('output');
	readout.hidden = true;
	const guides = ['x', 'y'].map(axis => {
		const line = doc.createElement('i');
		line.dataset.guide = axis;
		line.hidden = true;
		return line;
	});
	overlay.append(...guides, readout);
	doc.body.append(overlay);
	return { overlay, readout, guides };
}

/** The computed inset is in frame pixels even if the author's style uses percentages.
 * Preserve the authored corner when moving an absolute child or resizing from that corner. */
function startingBox(target: HTMLElement) {
	const { width, height, left, top } = target.getBoundingClientRect();
	const style = target.style;
	const x = style.right && style.right !== 'auto' ? 'right' : 'left';
	const y = style.bottom && style.bottom !== 'auto' ? 'bottom' : 'top';
	const view = target.ownerDocument.defaultView!;
	const computed = view.getComputedStyle(target);
	const parent = view.getComputedStyle(target.parentElement!);
	return {
		left, top, width, height, x, y,
		horizontal: parseFloat(computed[x]), vertical: parseFloat(computed[y]),
		flexAxis: parent.flexDirection.startsWith('column') ? 'height' : 'width',
		minWidth: pixels(computed.minWidth), maxWidth: pixels(computed.maxWidth),
		minHeight: pixels(computed.minHeight), maxHeight: pixels(computed.maxHeight)
	} as const;
}

/** Measure once when dragging starts. Other occurrences of this design node move with it,
 * so they are never alignment targets. All coordinates are local to the unscaled iframe. */
function snapEdges(target: HTMLElement, box: ReturnType<typeof startingBox>, guides: HTMLElement[], lines: Guide[]) {
	const parent = target.parentElement!;
	const view = target.ownerDocument.defaultView!;
	const { scrollX, scrollY } = view;
	const bounds = parent.getBoundingClientRect();
	const peers = [bounds];
	for (const sibling of parent.children) {
		const id = sibling.getAttribute('data-renderer-id');
		if (id && id !== target.dataset.rendererId) { peers.push(sibling.getBoundingClientRect()); }
	}
	const visible = peers.filter(rect => rect.width && rect.height);
	const horizontal = visible.flatMap(rect => [rect.left, rect.right, rect.left + rect.width / 2]);
	const vertical = visible.flatMap(rect => [rect.top, rect.bottom, rect.top + rect.height / 2]);

	// Rulers store page coordinates. DOM rectangles are viewport-relative at gesture start.
	for (const line of lines) {
		if (line.axis === 'x') { horizontal.unshift(line.value - scrollX); }
		else { vertical.unshift(line.value - scrollY); }
	}

	/** The nearest edge wins independently per axis. A click or a return to the origin is a no-op. */
	function align(start: number, length: number, delta: number, edges: number[], guide: HTMLElement, bypass: boolean) {
		guide.hidden = true;
		if (!delta || bypass) { return delta; }
		let correction = 5;
		let matched: number | undefined;
		for (const edge of edges) {
			for (const offset of [0, length, length / 2]) {
				const distance = edge - (start + offset + delta);
				if (Math.abs(distance) < Math.abs(correction)) {
					correction = distance;
					matched = edge;
				}
			}
		}
		if (matched === undefined) { return delta; }
		const x = scrollX - view.scrollX;
		const y = scrollY - view.scrollY;
		Object.assign(guide.style, guide.dataset.guide === 'x'
			? { left: matched + x + 'px', top: bounds.top + y + 'px', width: '1px', height: bounds.height + 'px' }
			: { left: bounds.left + x + 'px', top: matched + y + 'px', width: bounds.width + 'px', height: '1px' });
		guide.hidden = false;
		return Math.round(delta + correction);
	}
	return (dx: number, dy: number, bypass: boolean) => [
		align(box.left, box.width, dx, horizontal, guides[0], bypass),
		align(box.top, box.height, dy, vertical, guides[1], bypass)
	] as const;
}

/** Only convert exact pixel values. Percentages and expressions remain responsive CSS. */
export function pixels(value: Style[string]) {
	if (typeof value === 'number') { return value; }
	if (value && /^-?\d+(?:\.\d+)?px$/.test(value)) { return parseFloat(value); }
	return undefined;
}

/** CSS gives a minimum precedence over a smaller maximum. Keep at least one pixel for re-selection. */
function constrain(length: number, min?: number, max?: number) {
	return Math.max(1, min ?? 0, Math.min(Math.round(length), max ?? Infinity));
}

/** Derive every preview from pointerdown to avoid accumulating rounding errors at fractional zoom. */
function geometry(box: ReturnType<typeof startingBox>, grip: Grip, dx: number, dy: number, ratio: boolean, absolute: boolean) {
	const patch: Style = {};
	const { x, y, horizontal, vertical } = box;
	if (grip === 'move') {
		if (dx) { patch[x] = Math.round(horizontal + (x === 'left' ? dx : -dx)); }
		if (dy) { patch[y] = Math.round(vertical + (y === 'top' ? dy : -dy)); }
		return patch;
	}
	let dw = grip.includes('w') ? -dx : grip.includes('e') ? dx : 0;
	let dh = grip.includes('n') ? -dy : grip.includes('s') ? dy : 0;
	if (ratio && grip.length === 2 && box.width && box.height) {
		const scale = Math.abs(dw / box.width) > Math.abs(dh / box.height) ? dw / box.width : dh / box.height;
		dw = box.width * scale;
		dh = box.height * scale;
	}
	if (dw) {
		patch.width = constrain(box.width + dw, box.minWidth, box.maxWidth);
		if (absolute && grip.includes(x === 'left' ? 'w' : 'e')) {
			patch[x] = Math.round(horizontal + box.width - patch.width);
		}
	}
	if (dh) {
		patch.height = constrain(box.height + dh, box.minHeight, box.maxHeight);
		if (absolute && grip.includes(y === 'top' ? 'n' : 's')) {
			patch[y] = Math.round(vertical + box.height - patch.height);
		}
	}
	return patch;
}

const arrows = new Map([
	['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]], ['ArrowUp', [0, -1]], ['ArrowDown', [0, 1]]
]);

/**
 * Attach directly to the selected iframe occurrence. Native pointer capture keeps movement
 * in the iframe's CSS coordinates, including when the surrounding artboard is scaled.
 * Only pointerup or the last arrow key release writes the model. Cancel restores the DOM.
 */
export function connectLayoutHandles(target: HTMLElement, change: (style: Style) => void, lines: Guide[] = []) {
	const doc = target.ownerDocument;
	const view = doc.defaultView!;
	const absolute = view.getComputedStyle(target).position === 'absolute';
	const { overlay, readout, guides } = makeOverlay(doc, absolute);
	const keyboardSources = absolute ? [...new Set([document, doc])] : [];
	let cancel: (() => void) | undefined;
	let keys: { held: Set<string>; dx: number; dy: number; edit: ReturnType<typeof gesture> } | undefined;

	/** Scrolling and observing the parent must not replace an active coordinate readout. */
	function position() {
		const { left, top, width, height } = target.getBoundingClientRect();
		Object.assign(overlay.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
		return { width, height };
	}

	/** Keyboard and pointer edits preview all occurrences from the same unmodified starting box. */
	function gesture(grip: Grip) {
		const box = startingBox(target);
		const elements = Array.from(doc.querySelectorAll<HTMLElement>('.site-content [data-renderer-id]'))
			.filter(item => item.dataset.rendererId === target.dataset.rendererId)
			.map(item => ({ item, css: item.style.cssText }));
		const flex = target.style.flex;
		let patch: Style = {};

		/** Restore original declarations on every move, including a reversal to the starting point. */
		function preview(dx: number, dy: number, ratio = false) {
			patch = geometry(box, grip, dx, dy, ratio, absolute);
			// Starter columns may have a zero flex basis. Use the authored dimensions as
			// the new basis instead of letting flex-grow absorb all pointer movement.
			if (!absolute && flex && patch[box.flexAxis]) { patch.flex = '0 1 auto'; }
			for (const { item, css } of elements) {
				item.style.cssText = css;
				item.style.transition = 'none';
				for (const [key, value] of Object.entries(patch)) {
					item.style.setProperty(key, typeof value === 'number' ? value + 'px' : value!);
				}
			}
			const { width, height } = position();
			readout.hidden = false;
			if (grip === 'move') {
				const horizontal = (box.x === 'left' ? '距左 ' : '距右 ') + (patch[box.x] ?? box.horizontal);
				const vertical = (box.y === 'top' ? '距上 ' : '距下 ') + (patch[box.y] ?? box.vertical);
				readout.textContent = horizontal + ' px · ' + vertical + ' px';
			} else {
				readout.textContent = Math.round(width) + ' × ' + Math.round(height);
			}
		}

		/** React owns the final declarations. Remove even temporary transitions before dispatch. */
		function end(commit: boolean) {
			for (const { item, css } of elements) { item.style.cssText = css; }
			for (const guide of guides) { guide.hidden = true; }
			readout.hidden = true;
			position();
			if (commit && Object.keys(patch).length) { change(patch); }
		}
		return { box, preview, end };
	}

	/** A focus change can swallow keyup. Never leave a transient position behind. */
	function cancelKeys() {
		keys?.edit.end(false);
		keys = undefined;
	}

	/** The workbench and its canvas are different documents. Keep layer Alt+arrow reordering
	 * and native keyboard operation of controls and menus independent from pixel movement. */
	function keyDown(event: KeyboardEvent) {
		if (cancel || event.defaultPrevented || event.isComposing) { return; }
		if (keys && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			cancelKeys();
			return;
		}
		const step = arrows.get(event.key);
		if (!step || event.ctrlKey || event.metaKey || event.altKey) { return; }
		const element = event.target as Element;
		if (element.closest?.('input, textarea, select, [contenteditable], [role=combobox], [role=listbox], [role=slider], [role=menu], [role=menubar], [role=tablist]') ||
			keyboardSources.some(source => source.querySelector('dialog[open], [role=dialog], [data-form-editor]'))) { return; }
		event.preventDefault();
		event.stopPropagation();
		// Holding an arrow past Escape must not start a second gesture.
		if (event.repeat && !keys) { return; }
		keys ??= { held: new Set(), dx: 0, dy: 0, edit: gesture('move') };
		keys.held.add(event.key);
		const distance = event.shiftKey ? 10 : 1;
		keys.dx += step[0] * distance;
		keys.dy += step[1] * distance;
		keys.edit.preview(keys.dx, keys.dy);
	}

	/** Overlapping arrows form a single diagonal move, including all native repeat events. */
	function keyUp(event: KeyboardEvent) {
		if (!keys || !keys.held.delete(event.key) || keys.held.size) { return; }
		const { edit } = keys;
		keys = undefined;
		edit.end(true);
	}

	/** Capture one pointer. Resizing bypasses edge attraction so constraints and aspect ratios win. */
	function start(event: PointerEvent) {
		if (cancel || event.button !== 0) { return; }
		const hit = event.target as HTMLElement;
		const grip = hit.dataset.grip as Grip | undefined;
		if (!grip && hit.closest('[data-renderer-id]') !== target) { return; }
		const capture = grip ? hit : target;
		const id = event.pointerId;
		event.preventDefault();
		capture.setPointerCapture(id);
		const edit = gesture(grip ?? 'move');
		const align = !grip && snapEdges(target, edit.box, guides, lines);

		/** Pointer coordinates are relative to the drag origin, including when Alt changes. */
		function preview(next: PointerEvent) {
			if (next.pointerId !== id) { return; }
			const dx = Math.round(next.pageX - event.pageX);
			const dy = Math.round(next.pageY - event.pageY);
			if (align) { edit.preview(...align(dx, dy, next.altKey)); }
			else { edit.preview(dx, dy, next.shiftKey); }
		}

		/** Release the capture before committing an edit that can unmount the selected occurrence. */
		function reset() {
			doc.removeEventListener('pointermove', preview);
			doc.removeEventListener('pointerup', finish);
			doc.removeEventListener('pointercancel', interrupted);
			doc.removeEventListener('keydown', key, true);
			doc.removeEventListener('dragstart', block, true);
			capture.removeEventListener('lostpointercapture', interrupted);
			view.removeEventListener('blur', abort);
			if (capture.hasPointerCapture(id)) { capture.releasePointerCapture(id); }
			cancel = undefined;
		}

		function abort() {
			reset();
			edit.end(false);
		}
		function interrupted(next: PointerEvent) {
			if (next.pointerId === id) { abort(); }
		}
		function finish(next: PointerEvent) {
			if (next.pointerId !== id) { return; }
			preview(next);
			reset();
			edit.end(true);
		}
		function key(next: KeyboardEvent) {
			if (next.key === 'Escape') { next.preventDefault(); next.stopPropagation(); abort(); }
		}
		function block(next: DragEvent) { next.preventDefault(); next.stopPropagation(); }

		cancel = abort;
		doc.addEventListener('pointermove', preview);
		doc.addEventListener('pointerup', finish);
		doc.addEventListener('pointercancel', interrupted);
		doc.addEventListener('keydown', key, true);
		doc.addEventListener('dragstart', block, true);
		capture.addEventListener('lostpointercapture', interrupted);
		view.addEventListener('blur', abort);
	}

	const observer = new ResizeObserver(position);
	observer.observe(target);
	observer.observe(target.parentElement!);
	view.addEventListener('resize', position);
	doc.addEventListener('scroll', position, true);
	overlay.addEventListener('pointerdown', start);
	for (const source of keyboardSources) {
		source.addEventListener('keydown', keyDown, true);
		source.addEventListener('keyup', keyUp, true);
		source.addEventListener('focusin', cancelKeys, true);
		source.addEventListener('pointerdown', cancelKeys, true);
		source.defaultView!.addEventListener('blur', cancelKeys);
	}
	if (absolute) {
		target.setAttribute('data-free-move', '');
		target.addEventListener('pointerdown', start);
	}
	position();
	return () => {
		cancel?.();
		cancelKeys();
		for (const source of keyboardSources) {
			source.removeEventListener('keydown', keyDown, true);
			source.removeEventListener('keyup', keyUp, true);
			source.removeEventListener('focusin', cancelKeys, true);
			source.removeEventListener('pointerdown', cancelKeys, true);
			source.defaultView!.removeEventListener('blur', cancelKeys);
		}
		observer.disconnect();
		view.removeEventListener('resize', position);
		doc.removeEventListener('scroll', position, true);
		overlay.removeEventListener('pointerdown', start);
		target.removeAttribute('data-free-move');
		target.removeEventListener('pointerdown', start);
		overlay.remove();
	};
}
