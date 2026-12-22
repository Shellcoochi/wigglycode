/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Design } from '../../../src/forms';
import { ApplicationView } from '../ApplicationView';

export type CanvasProps = Design & {
	viewport: number;
	pageId: string;
	selectPage: (id: string) => void;
	selectedId?: string;
	selectNode: (id?: string) => void;
	form: boolean;
	closeForm: () => void;
	preview: boolean;
	exitPreview: () => void;
};

/**
 * Mount the exported client inside an empty document. Its CSS, viewport units and media
 * queries use the artboard dimensions. No application script or server is loaded here.
 */
export function Canvas({ app, forms, viewport, pageId, selectPage, selectedId, selectNode, preview, form, closeForm, exitPreview }: CanvasProps) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [body, setBody] = useState<HTMLElement>();
	// Keep desktop media queries active even when the inspector narrows the drawing area.
	useLayoutEffect(() => {
		const element = frame.current!;
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (!width) { return; }
			const scale = Math.min(1, width / viewport);
			element.style.width = width / scale + 'px';
			element.style.height = height / scale + 'px';
			element.style.transform = 'scale(' + scale + ')';
		});
		observer.observe(element.parentElement!);
		return () => observer.disconnect();
	}, [viewport]);
	useLayoutEffect(() => {
		const doc = frame.current!.contentDocument!;
		doc.documentElement.lang = 'zh-CN';
		// Both hosts provide the exact exported CSS bytes, without a nested network request.
		const url = document.querySelector<HTMLMetaElement>('meta[name="application-stylesheet"]')!.content;
		const css = new TextDecoder().decode(Uint8Array.from(atob(url.split(',')[1]), char => char.charCodeAt(0)));
		const style = doc.createElement('style');
		style.textContent = css + `
			[data-editable] .site-content [data-renderer-id] { cursor: pointer; }
			[data-editable] .site-content [data-hover] { outline: 1px solid #457ed9; outline-offset: -1px; }
			[data-editable] .site-content [data-selected] { outline: 2px solid #276bef; outline-offset: -2px; }
		`;
		doc.head.append(style);
		setBody(doc.body);
		return () => style.remove();
	}, []);

	useLayoutEffect(() => {
		if (!body) { return; }
		const doc = body.ownerDocument;
		const key = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && !doc.querySelector('dialog[open]')) { exitPreview(); }
		};
		doc.addEventListener('keydown', key);
		return () => doc.removeEventListener('keydown', key);
	}, [body, exitPreview]);

	useLayoutEffect(() => {
		if (!body || preview) { return; }
		body.setAttribute('data-editable', '');
		const selected = selectedId && body.querySelector('.site-content [data-renderer-id="' + CSS.escape(selectedId) + '"]');
		if (selected) {
			selected.setAttribute('data-selected', '');
			selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}
		// Element constructors differ across documents. Delegate by the material's stable ID.
		function hit(event: MouseEvent) {
			return (event.target as Element).closest<HTMLElement>('.site-content [data-renderer-id]');
		}
		let hovered: HTMLElement | null;
		function highlight(event: MouseEvent) {
			hovered?.removeAttribute('data-hover');
			hovered = hit(event);
			hovered?.setAttribute('data-hover', '');
		}
		function pick(event: MouseEvent) {
			const element = hit(event);
			if (!element) { return; }
			event.preventDefault();
			event.stopPropagation();
			selectNode(element.dataset.rendererId);
		}
		body.addEventListener('mouseover', highlight);
		body.addEventListener('click', pick, true);
		return () => {
			body.removeAttribute('data-editable');
			if (selected) { selected.removeAttribute('data-selected'); }
			hovered?.removeAttribute('data-hover');
			body.removeEventListener('mouseover', highlight);
			body.removeEventListener('click', pick, true);
		};
	}, [body, pageId, preview, selectNode, selectedId]);

	return <>
		<iframe title="应用画布" ref={frame} />
		{body && createPortal(<ApplicationView key={String(form)} app={app} forms={forms}
			preview={{ pageId, selectPage, mode: preview ? 'preview' : 'design', form, closeForm }} />, body)}
	</>;
}
