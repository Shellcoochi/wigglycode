/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { findNode, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import type { Role } from '../../../src/access';
import { projectForms, projectSchema } from '../../../runtime/projection.mjs';
import type { Design } from '../../../src/forms';
import { Rulers, type GuideTools } from './Rulers';
import { connectLayoutHandles } from './layoutHandles';
import { ApplicationView } from '../ApplicationView';
import { connectPageMoves, findCard, type PageDrag, type PageSource } from './pageMove';

/** An example record identifies the active rendering of a repeated node only in the designer. */
export interface CardOccurrence { page: string; card: string; row: string }

export type CanvasProps = Design & {
	role?: Role;
	actor?: import('../applicationRecords').PreviewActor;
	occurrence?: CardOccurrence;
	setOccurrence?: (value: CardOccurrence) => void;
	viewport: number;
	/** Report the rendered ratio so fit mode reflects panel and window resizing. */
	onScale?: (scale: number) => void;
	hand?: boolean;
	guides?: GuideTools;
	pageId: string;
	selectPage: (id: string) => void;
	selectedId?: string;
	additional?: string[];
	locked?: Map<string, string>;
	documentPage?: PageSchema;
	tools?: {
		openPalette: () => void;
		writeText: (id: string, children: string) => void;
		active: { current: HTMLElement | null };
	};
	selectNode: (id?: string, column?: string, extend?: boolean) => void;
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

/** Capture on the host so dragging over editable elements never starts a component move.
 * Horizontal overflow belongs to the stage. Vertical scrolling lives in unscaled iframe coordinates. */
function PanSurface({ frame }: { frame: HTMLIFrameElement }) {
	const start = useRef({ x: 0, y: 0, left: 0, top: 0 });
	const stage = frame.closest<HTMLElement>('.canvas-stage')!;
	const view = frame.contentWindow!;
	const ratio = () => frame.getBoundingClientRect().width / frame.offsetWidth;
	return <div className="canvas-hand" aria-hidden="true"
		onPointerDown={event => {
			if (!event.isPrimary || event.button !== 0) { return; }
			event.currentTarget.setPointerCapture(event.pointerId);
			start.current = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: view.scrollY };
		}}
		onPointerMove={event => {
			if (!event.currentTarget.hasPointerCapture(event.pointerId)) { return; }
			const { x, y, left, top } = start.current;
			stage.scrollLeft = left + x - event.clientX;
			view.scrollTo({ top: top + (y - event.clientY) / ratio(), behavior: 'instant' });
		}}
		onWheel={event => view.scrollBy({ top: event.deltaY / ratio(), behavior: 'instant' })} />;
}

/**
 * Mount the exported client inside an empty document. Its CSS, viewport units and media
 * queries use the artboard dimensions. No application script or server is loaded here.
 */
export function Canvas({ app, forms, role, actor, viewport, onScale, hand, guides, pageId, selectPage, selectedId, additional, locked, documentPage: page, tools, selectNode, moveNode, resize, occurrence, setOccurrence, drag, shortcut, preview, emptyPreview, form, closeForm, exitPreview }: CanvasProps) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [body, setBody] = useState<HTMLElement>();
	const movable = !!moveNode;
	const selectedElement = tools?.active;
	// Use the release's schema filters. Sample rows live on the original design across role changes.
	const projection = useMemo(() => {
		if (!role) { return { app, forms }; }
		const guest = role.id === app.access!.publicRoleId;
		const session = { roleId: role.id, grants: role.grants, guest, member: !guest };
		return {
			app: projectSchema(app, session),
			forms: projectForms(forms, session, app),
			identity: { source: app, actor, id: actor?.id ?? role.id, account: guest
				? { grants: role.grants, guest: true as const }
				: { grants: role.grants, member: true as const } }
		};
	}, [app, forms, role, actor]);
	// Keep desktop media queries active even when the inspector narrows the drawing area.
	useLayoutEffect(() => {
		const element = frame.current!;
		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (!width) { return; }
			// The artboard sets the display width. Keep CSS media queries at the authored width even above 100%.
			const scale = width / viewport;
			onScale?.(scale);
			element.style.width = viewport + 'px';
			element.style.height = height / scale + 'px';
			element.style.transform = 'scale(' + scale + ')';
		});
		observer.observe(element.parentElement!);
		return () => observer.disconnect();
	}, [viewport, onScale]);
	useLayoutEffect(() => {
		const doc = frame.current!.contentDocument!;
		doc.documentElement.lang = 'zh-CN';
		// Both hosts provide the exact exported CSS bytes, without a nested network request.
		const url = document.querySelector<HTMLMetaElement>('meta[name="application-stylesheet"]')!.content;
		const css = new TextDecoder().decode(Uint8Array.from(atob(url.split(',')[1]), char => char.charCodeAt(0)));
		const style = doc.createElement('style');
		style.textContent = css + `
			[data-editable] .site-content [data-renderer-id] { cursor: pointer; }
			[data-editable] .site-content [data-insert]:empty::after {
				content: attr(data-insert);
				flex: 1;
				padding: 8px;
				min-width: 0;
				font: 13px/1.6 system-ui;
				text-align: center;
				align-self: stretch;
				display: grid;
				place-items: center;
				color: #52667d;
				background: #f5f7fc;
				border: 1px dashed #aabaca;
				border-radius: 6px;
				pointer-events: none;
			}
			[data-editable] .site-content [data-renderer-id="root"]:empty::after {
				content: "＋  点击添加第一个组件，或从左侧拖入";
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
			[data-editable] .site-content [data-layer-locked] { cursor: not-allowed; }
			[data-editable] .site-content [data-layer-locked][data-selected] { outline: 2px dashed #bf7912; }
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
			if (!event.defaultPrevented && event.key === 'Escape' && !doc.querySelector('dialog[open]')) { exitPreview(); }
		};
		doc.addEventListener('keydown', key);
		return () => doc.removeEventListener('keydown', key);
	}, [body, exitPreview, shortcut, preview]);

	const lines = guides?.lines;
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
				element.toggleAttribute('data-layer-locked', !!locked?.has(id!));
				if (movable && id !== 'root') { element.draggable = !locked?.has(id!); }
				if (!element.hasChildNodes() && id !== 'root') {
					const item = findNode(id!, page!.components)!;
					if (item.isContainer && !item.props?.['data-collection']) { element.dataset.insert = '＋ 添加组件'; }
				}
				if (id === selectedId) { matches.push(element); }
				else if (additional?.includes(id!)) { element.setAttribute('data-selected', ''); }
			}
			const current = matches.find(item => item.closest<HTMLElement>('[data-record-id]')?.dataset.recordId === row) ?? matches[0];
			for (const item of matches) {
				item.toggleAttribute('data-selected', item === current);
				item.toggleAttribute('data-repeated', item !== current);
			}
			if (active !== current) {
				disconnect?.();
				active = current;
				selectedElement!.current = current ?? null;
				disconnect = current && resizable && selectedId !== 'root' ? connectLayoutHandles(current, applySize, lines) : undefined;
				if (active) { revealSelection(active); }
			}
		}
		decorate();
		const observer = new MutationObserver(decorate);
		observer.observe(content, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			selectedElement!.current = null;
			disconnect?.();
			for (const element of content.querySelectorAll('[data-renderer-id]')) {
				if (movable) { element.removeAttribute('draggable'); }
				element.removeAttribute('data-insert');
				element.removeAttribute('data-selected');
				element.removeAttribute('data-repeated');
				element.removeAttribute('data-layer-locked');
			}
		};
	}, [body, page, pageId, preview, selectedId, occurrence, movable, resizable, viewport, selectedElement, lines, additional, locked]);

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

	const saveText = useEffectEvent((id: string, value: string) => tools!.writeText(id, value));
	const choose = useEffectEvent((id: string, column?: string, extend?: boolean) => selectNode(id, column, extend));
	const insertHere = useEffectEvent(() => tools!.openPalette());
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
			if (!element) {
				if (event.target === body || (event.target as Element).matches('main.site-content')) { choose('root'); }
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			const id = element.dataset.rendererId!;
			const row = (event.target as Element).closest<HTMLElement>('[data-record-id]')?.dataset.recordId;
			const card = findCard(page!, id);
			if (row && card) { setOccurrence?.({ page: pageId, card: card.id, row }); }
			choose(id, (event.target as Element).closest<HTMLElement>('[data-column]')?.dataset.column, event.shiftKey);
			if (!element.hasAttribute('data-layer-locked') && element.matches('[data-insert]:empty, [data-renderer-id="root"]:empty')) { insertHere(); }
		}
		// Keep transient text outside React's material subtree. Only a confirmed plain string enters history.
		let cancelText: (() => void) | undefined;
		function editText(event: MouseEvent) {
			const element = hit(event);
			if (!element || element.hasAttribute('data-layer-locked')) { return; }
			const node = findNode(element.dataset.rendererId!, page!.components)!;
			const text = node.props?.children;
			if (typeof text !== 'string' || node.bindings?.children ||
				(node.componentName !== 'Text' && node.componentName !== 'Button')) { return; }
			event.preventDefault();
			event.stopPropagation();
			cancelText?.();
			const doc = element.ownerDocument;
			const view = doc.defaultView!;
			const box = element.getBoundingClientRect();
			const computed = view.getComputedStyle(element);
			const editor = doc.createElement('textarea');
			editor.value = text;
			editor.setAttribute('aria-label', '编辑画布文字');
			editor.rows = 1;
			const width = Math.min(view.innerWidth, Math.max(160, box.width));
			Object.assign(editor.style, {
				position: 'absolute', zIndex: 1002, resize: 'none', boxSizing: 'border-box',
				left: view.scrollX + Math.min(box.left, view.innerWidth - width) + 'px', top: view.scrollY + box.top + 'px',
				width: width + 'px', minHeight: Math.max(32, box.height) + 'px',
				font: computed.font, lineHeight: computed.lineHeight, textAlign: computed.textAlign,
				letterSpacing: computed.letterSpacing, padding: '0 3px', border: 'none', outline: '2px solid #276bef',
				background: 'white', color: '#1b2b34'
			});
			const fit = () => {
				editor.style.height = 'auto';
				editor.style.height = editor.scrollHeight + 'px';
			};
			cancelText = () => {
				editor.onblur = null;
				editor.remove();
				cancelText = undefined;
			};
			editor.onblur = () => {
				cancelText!();
				if (editor.value !== text) { saveText(node.id, editor.value); }
			};
			editor.onkeydown = event => {
				if (event.isComposing) { return; }
				if (event.key === 'Escape' || event.key === 'Enter' && !event.shiftKey) {
					event.stopPropagation();
					event.preventDefault();
					if (event.key === 'Escape') { cancelText!(); } else { editor.blur(); }
				}
			};
			editor.oninput = fit;
			doc.body.append(editor);
			fit();
			editor.focus({ preventScroll: true });
			editor.select();
		}
		body.addEventListener('dblclick', editText, true);
		body.addEventListener('mouseover', highlight);
		body.addEventListener('click', pick, true);
		return () => {
			cancelText?.();
			body.removeEventListener('dblclick', editText, true);
			body.removeAttribute('data-editable');
			hovered?.removeAttribute('data-hover');
			body.removeEventListener('mouseover', highlight);
			body.removeEventListener('click', pick, true);
		};
	}, [body, page, pageId, preview]);

	return <>
		<iframe title="应用画布" ref={frame} />
		{guides && body && createPortal(<Rulers frame={frame.current!} tools={guides} />, frame.current!.closest('.canvas-plane')!)}
		{hand && body && <PanSurface frame={frame.current!} />}
		{body && createPortal(<ApplicationView app={projection.app} forms={projection.forms}
			preview={{ identity: projection.identity, viewport, pageId, selectPage, mode: !preview ? 'design' : emptyPreview ? 'empty' : 'preview', form, closeForm }} />, body)}
	</>;
}
