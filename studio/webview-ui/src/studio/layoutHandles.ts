/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
	overlay.append(readout);
	doc.body.append(overlay);
	return { overlay, readout };
}

/** The computed inset is in frame pixels even if the author's style uses percentages.
 * Preserve the authored corner when moving an absolute child or resizing from that corner. */
function startingBox(target: HTMLElement) {
	const { width, height } = target.getBoundingClientRect();
	const style = target.style;
	const x = style.right && style.right !== 'auto' ? 'right' : 'left';
	const y = style.bottom && style.bottom !== 'auto' ? 'bottom' : 'top';
	const view = target.ownerDocument.defaultView!;
	const computed = view.getComputedStyle(target);
	const parent = view.getComputedStyle(target.parentElement!);
	return {
		width, height, x, y,
		horizontal: parseFloat(computed[x]), vertical: parseFloat(computed[y]),
		flexAxis: parent.flexDirection.startsWith('column') ? 'height' : 'width',
		minWidth: pixels(computed.minWidth), maxWidth: pixels(computed.maxWidth),
		minHeight: pixels(computed.minHeight), maxHeight: pixels(computed.maxHeight)
	} as const;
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

/**
 * Attach directly to the selected iframe occurrence. Native pointer capture keeps movement
 * in the iframe's CSS coordinates, including when the surrounding artboard is scaled.
 * Only pointerup writes the model; Escape, interrupted gestures and unmount restore the DOM.
 */
export function connectLayoutHandles(target: HTMLElement, change: (style: Style) => void) {
	const doc = target.ownerDocument;
	const view = doc.defaultView!;
	const absolute = view.getComputedStyle(target).position === 'absolute';
	const { overlay, readout } = makeOverlay(doc, absolute);
	let cancel: (() => void) | undefined;

	function position() {
		const { left, top, width, height } = target.getBoundingClientRect();
		Object.assign(overlay.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
		readout.textContent = Math.round(width) + ' × ' + Math.round(height);
	}

	function start(event: PointerEvent) {
		if (cancel || event.button !== 0) { return; }
		const hit = event.target as HTMLElement;
		const grip = hit.dataset.grip as Grip | undefined;
		if (!grip && hit.closest('[data-renderer-id]') !== target) { return; }
		const capture = grip ? hit : target;
		const id = event.pointerId;
		event.preventDefault();
		capture.setPointerCapture(id);
		const box = startingBox(target);
		const elements = Array.from(doc.querySelectorAll<HTMLElement>('.site-content [data-renderer-id]'))
			.filter(item => item.dataset.rendererId === target.dataset.rendererId)
			.map(item => ({ item, css: item.style.cssText }));
		const flex = target.style.flex;
		let patch: Style = {};

		/** Restore original declarations on every move, including a reversal to the starting point. */
		function preview(next: PointerEvent) {
			if (next.pointerId !== id) { return; }
			const dx = Math.round(next.pageX - event.pageX);
			const dy = Math.round(next.pageY - event.pageY);
			patch = geometry(box, grip ?? 'move', dx, dy, next.shiftKey, absolute);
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
			position();
			readout.hidden = false;
			if (!grip) {
				const horizontal = (box.x === 'left' ? '距左 ' : '距右 ') + (patch[box.x] ?? box.horizontal);
				const vertical = (box.y === 'top' ? '距上 ' : '距下 ') + (patch[box.y] ?? box.vertical);
				readout.textContent = horizontal + ' · ' + vertical;
			}
		}

		function reset() {
			doc.removeEventListener('pointermove', preview);
			doc.removeEventListener('pointerup', finish);
			doc.removeEventListener('pointercancel', interrupted);
			doc.removeEventListener('keydown', key, true);
			doc.removeEventListener('dragstart', block, true);
			capture.removeEventListener('lostpointercapture', interrupted);
			view.removeEventListener('blur', reset);
			if (capture.hasPointerCapture(id)) { capture.releasePointerCapture(id); }
			for (const { item, css } of elements) { item.style.cssText = css; }
			cancel = undefined;
			readout.hidden = true;
			position();
		}

		function interrupted(next: PointerEvent) {
			if (next.pointerId === id) { reset(); }
		}
		function finish(next: PointerEvent) {
			if (next.pointerId !== id) { return; }
			preview(next);
			reset();
			if (Object.keys(patch).length) { change(patch); }
		}
		function key(next: KeyboardEvent) {
			if (next.key === 'Escape') { next.preventDefault(); next.stopPropagation(); reset(); }
		}
		function block(next: DragEvent) { next.preventDefault(); next.stopPropagation(); }

		cancel = reset;
		doc.addEventListener('pointermove', preview);
		doc.addEventListener('pointerup', finish);
		doc.addEventListener('pointercancel', interrupted);
		doc.addEventListener('keydown', key, true);
		doc.addEventListener('dragstart', block, true);
		capture.addEventListener('lostpointercapture', interrupted);
		view.addEventListener('blur', reset);
	}

	const observer = new ResizeObserver(position);
	observer.observe(target);
	observer.observe(target.parentElement!);
	view.addEventListener('resize', position);
	doc.addEventListener('scroll', position, true);
	overlay.addEventListener('pointerdown', start);
	if (absolute) {
		target.setAttribute('data-free-move', '');
		target.addEventListener('pointerdown', start);
	}
	position();
	return () => {
		cancel?.();
		observer.disconnect();
		view.removeEventListener('resize', position);
		doc.removeEventListener('scroll', position, true);
		overlay.removeEventListener('pointerdown', start);
		target.removeAttribute('data-free-move');
		target.removeEventListener('pointerdown', start);
		overlay.remove();
	};
}
