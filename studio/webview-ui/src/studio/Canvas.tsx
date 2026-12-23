/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DesignerNode, PageSchema } from '../../../src/pageModel';
import type { Role } from '../../../src/access';
import { projectForms, projectSchema } from '../../../runtime/projection.mjs';
import type { Design } from '../../../src/forms';
import { connectLayoutHandles } from './layoutHandles';
import { ApplicationView } from '../ApplicationView';
import { connectPageMoves, findCard, type PageDrag, type PageSource } from './pageMove';

/** An example record identifies the active rendering of a repeated node only in the designer. */
export interface CardOccurrence { page: string; card: string; row: string }

export type CanvasProps = Design & {
	role?: Role;
	occurrence?: CardOccurrence;
	setOccurrence?: (value: CardOccurrence) => void;
	viewport: number;
	pageId: string;
	selectPage: (id: string) => void;
	selectedId?: string;
	documentPage?: PageSchema;
	selectNode: (id?: string, column?: string) => void;
	resize?: (style: NonNullable<DesignerNode['style']>) => void;
	moveNode?: (id: string, parentId: string, index: number) => void;
	drag?: PageDrag;
	shortcut?: (event: KeyboardEvent) => void;
	form: boolean;
	closeForm: () => void;
	preview: boolean;
	emptyPreview: boolean;
	exitPreview: () => void;
};

/** Keep an on-screen click stationary, including when a collection is taller than the canvas.
 * Reveal off-screen layers inside the artboard only. scrollIntoView would also move the host window. */
function revealSelection(element: HTMLElement) {
	const doc = element.ownerDocument;
	const view = doc.defaultView!;
	const header = doc.querySelector('.site-header[data-sticky="true"]');
	const inset = header?.getBoundingClientRect().bottom ?? 0;
	const { top, bottom } = element.getBoundingClientRect();
	if (bottom <= inset || top >= view.innerHeight) {
		view.scrollTo({ top: view.scrollY + top - inset });
	}
}

/**
 * Mount the exported client inside an empty document. Its CSS, viewport units and media
 * queries use the artboard dimensions. No application script or server is loaded here.
 */
export function Canvas({ app, forms, role, viewport, pageId, selectPage, selectedId, documentPage: page, selectNode, moveNode, resize, occurrence, setOccurrence, drag, shortcut, preview, emptyPreview, form, closeForm, exitPreview }: CanvasProps) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [body, setBody] = useState<HTMLElement>();
	const movable = !!moveNode;
	// Use the release's schema filters. Sample rows live on the original design across role changes.
	const projection = useMemo(() => {
		if (!role) { return { app, forms }; }
		const guest = role.id === app.access!.publicRoleId;
		const session = { roleId: role.id, grants: role.grants, guest, member: !guest };
		return {
			app: projectSchema(app, session),
			forms: projectForms(forms, session, app),
			identity: { source: app, id: role.id, account: guest
				? { grants: role.grants, guest: true as const }
				: { grants: role.grants, member: true as const } }
		};
	}, [app, forms, role]);
	// Keep desktop media queries active even when the inspector narrows the drawing area.
	useLayoutEffect(() => {
		const element = frame.current!;
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (!width) { return; }
			const scale = Math.min(1, width / viewport);
			element.style.width = viewport + 'px';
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
			[data-editable] .site-content [data-renderer-id="root"]:empty::after {
				content: "从组件库拖入内容，或点击组件添加到页面";
				display: grid;
				place-items: center;
				flex: 1;
				min-height: 160px;
				padding: 24px;
				text-align: center;
				font-size: 14px;
				color: #52667d;
				border: 1px dashed #aabaca;
				border-radius: 10px;
				pointer-events: none;
			}
			[data-editable] .site-content [draggable=true] { cursor: grab; user-select: none; }
			[data-editable] .site-content [data-repeated] { outline: 1px dashed #457ed9; outline-offset: -1px; }
			[data-editable] .site-content [data-hover] { outline: 1px solid #457ed9; outline-offset: -1px; }
			[data-editable] .site-content [data-selected] { outline: 2px solid #276bef; outline-offset: -2px; }
			[data-editable] .drop-guide {
				position: fixed; z-index: 1000; pointer-events: none; color: #276bef;
				box-sizing: border-box; border: solid currentColor; border-width: 0;
			}
			[data-editable] .drop-guide::after {
				content: attr(data-title); position: absolute; left: 0; bottom: 100%;
				background: #276bef; color: white; font-size: 12px; line-height: 20px;
				border-radius: 3px; padding-inline: 6px; white-space: nowrap;
			}
			[data-editable] .drop-guide[data-below]::after { top: 0; bottom: auto; }
			[data-editable] .drop-guide[data-edge=top] { border-top-width: 3px; }
			[data-editable] .drop-guide[data-edge=bottom] { border-bottom-width: 3px; }
			[data-editable] .drop-guide[data-edge=left] { border-left-width: 3px; }
			[data-editable] .drop-guide[data-edge=right] { border-right-width: 3px; }
			[data-editable] .drop-guide[data-edge=inside] { border-width: 2px; background: #276bef16; }
			[data-editable] .drop-guide[data-edge=blocked] { border: 1px dashed #c02e36; }
			[data-editable] .drop-guide[data-edge=blocked]::after { background: #c02e36; }
		`;
		doc.head.append(style);
		setBody(doc.body);
		return () => style.remove();
	}, []);

	useLayoutEffect(() => {
		if (!body) { return; }
		const doc = body.ownerDocument;
		const key = (event: KeyboardEvent) => {
			if (!preview && !doc.querySelector('dialog[open]')) { shortcut?.(event); }
			if (event.key === 'Escape' && !doc.querySelector('dialog[open]')) { exitPreview(); }
		};
		doc.addEventListener('keydown', key);
		return () => doc.removeEventListener('keydown', key);
	}, [body, exitPreview, shortcut, preview]);

	const applySize = useEffectEvent((style: NonNullable<DesignerNode['style']>) => resize!(style));
	const resizable = !!resize;
	// A portal can replace all card DOM nodes while reloading example records after any page edit.
	// Remember the clicked occurrence outside the design and reapply handles when the rows return.
	useLayoutEffect(() => {
		if (!body || preview || !page) { return; }
		const content = body.querySelector<HTMLElement>('.site-content')!;
		const card = selectedId && findCard(page, selectedId);
		const row = card && occurrence?.page === pageId && occurrence.card === card.id ? occurrence.row : undefined;
		let active: HTMLElement | undefined;
		let disconnect: (() => void) | undefined;
		function decorate() {
			const matches: HTMLElement[] = [];
			for (const element of content.querySelectorAll<HTMLElement>('[data-renderer-id]')) {
				const id = element.dataset.rendererId;
				if (movable && id !== 'root') { element.draggable = true; }
				if (id === selectedId) { matches.push(element); }
			}
			const current = matches.find(item => item.closest<HTMLElement>('[data-record-id]')?.dataset.recordId === row) ?? matches[0];
			for (const item of matches) {
				item.toggleAttribute('data-selected', item === current);
				item.toggleAttribute('data-repeated', item !== current);
			}
			if (active !== current) {
				disconnect?.();
				active = current;
				disconnect = current && resizable && selectedId !== 'root' ? connectLayoutHandles(current, applySize) : undefined;
				if (active) { revealSelection(active); }
			}
		}
		decorate();
		const observer = new MutationObserver(decorate);
		observer.observe(content, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			disconnect?.();
			for (const element of content.querySelectorAll('[data-renderer-id]')) {
				if (movable) { element.removeAttribute('draggable'); }
				element.removeAttribute('data-selected');
				element.removeAttribute('data-repeated');
			}
		};
	}, [body, page, pageId, preview, selectedId, occurrence, movable, resizable, viewport]);

	const place = useEffectEvent((source: PageSource, parentId: string, index: number, row?: string) => {
		const card = findCard(page!, parentId);
		if (card && row) { setOccurrence?.({ page: pageId, card: card.id, row }); }
		if (source.kind === 'insert') { source.insert(parentId, index); }
		else { moveNode!(source.id, parentId, index); }
	});
	useLayoutEffect(() => {
		if (!body || !page || preview || !movable || !drag) { return; }
		return connectPageMoves(body, page, drag, place);
	}, [body, page, preview, movable, drag]);

	useLayoutEffect(() => {
		if (!body || preview || !page) { return; }
		body.setAttribute('data-editable', '');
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
			const id = element.dataset.rendererId!;
			const row = (event.target as Element).closest<HTMLElement>('[data-record-id]')?.dataset.recordId;
			const card = findCard(page!, id);
			if (row && card) { setOccurrence?.({ page: pageId, card: card.id, row }); }
			selectNode(id, (event.target as Element).closest<HTMLElement>('[data-column]')?.dataset.column);
		}
		body.addEventListener('mouseover', highlight);
		body.addEventListener('click', pick, true);
		return () => {
			body.removeAttribute('data-editable');
			hovered?.removeAttribute('data-hover');
			body.removeEventListener('mouseover', highlight);
			body.removeEventListener('click', pick, true);
		};
	}, [body, page, pageId, preview, selectNode]);

	return <>
		<iframe title="应用画布" ref={frame} />
		{body && createPortal(<ApplicationView app={projection.app} forms={projection.forms}
			preview={{ identity: projection.identity, viewport, pageId, selectPage, mode: !preview ? 'design' : emptyPreview ? 'empty' : 'preview', form, closeForm }} />, body)}
	</>;
}
