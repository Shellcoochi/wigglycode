/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Toaster } from './components/ui/sonner';
import Designer from './components/web-designer/designer';
import { tablePageId } from '../../src/application';
import { formId, type Design } from '../../src/forms';
import { Canvas } from './studio/Canvas';
import type { PageOperation, PageSchema, ViewMode } from './components/web-designer/types';
import { PageDocument, type PageProposal } from './pageDocument';
import { Textarea } from './components/ui/textarea';
import { ActionButton, Dialog } from './studio/controls';
import './formEditor.css';

interface FormEditorProps {
	design: Design;
	page: PageSchema;
	save: (page: PageSchema) => Promise<void>;
	close: () => void;
}

const modes = [
	{ id: 'design', icon: 'layout', label: '设计' },
	{ id: 'preview', icon: 'play', label: '预览' },
	{ id: 'code', icon: 'code', label: '结构' }
] as const;

/** Show the draft in the exported client, including type-specific inputs and in-memory reference choices. */
function FormPreview({ design, page, close }: Pick<FormEditorProps, 'design' | 'page' | 'close'>) {
	const binding = design.app.pages.find(item => formId(item.tableId) === page.meta.id)!;
	return <div className="artboard form-preview">
		<Canvas app={design.app} forms={{ ...design.forms, [binding.tableId]: page }}
			viewport={768} pageId={tablePageId(binding.tableId)} preview emptyPreview={false} form
			selectPage={close} selectNode={() => {}} closeForm={close} exitPreview={close} />
	</div>;
}

/** Keep the workbench inert while this editor and its property controls share the same window. */
export function FormEditor({ design, page, save, close }: FormEditorProps) {
	const container = useRef<HTMLDivElement>(null);
	const [current, display] = useState(page);
	const [saved, setSaved] = useState(page);
	const [error, setError] = useState('');
	const [editor] = useState(() => new PageDocument(page, next => {
		setError('');
		display(next);
	}));
	const [mode, setMode] = useState<ViewMode>('design');
	const [saving, setSaving] = useState(false);
	const [discard, setDiscard] = useState(false);
	const [instruction, edit] = useState('');
	const [asking, setAsking] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [aiError, setAIError] = useState('');
	const [proposal, setProposal] = useState<PageProposal>();
	const request = useRef<Promise<PageOperation[]> | undefined>(undefined);
	const dirty = current !== saved;
	const blocked = saving || discard || asking || !!proposal;

	useLayoutEffect(() => {
		const root = document.getElementById('root')!;
		const previous = document.activeElement;
		root.inert = true;
		container.current!.focus();
		return () => {
			root.inert = false;
			if (previous instanceof HTMLElement) { previous.focus(); }
			if (request.current) { window.wiggly!.cancelPageProposal(); }
		};
	}, []);

	useLayoutEffect(() => {
		if (!dirty) { return; }
		window.wiggly!.setEditorDirty(true);
		return () => window.wiggly!.setEditorDirty(false);
	}, [dirty]);

	async function persist(exit = false) {
		const revision = editor.current;
		setSaving(true);
		setError('');
		setDiscard(false);
		try {
			await save(revision);
			setSaved(revision);
			if (exit) { close(); }
		} catch (failure) {
			setError(failure.message);
		} finally {
			setSaving(false);
		}
	}

	function leave() {
		if (dirty) { setDiscard(true); } else { close(); }
	}

	function shortcut(event: KeyboardEvent) {
		// The preview iframe has its own document and keeps its native text-editing shortcuts.
		if (!(event.target instanceof Element) || blocked || event.nativeEvent.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) { return; }
		const key = event.key.toLowerCase();
		if (key !== 's' && key !== 'z' && key !== 'y') { return; }
		if (key !== 's' && event.target.closest('input,textarea,[contenteditable=true]')) { return; }
		event.stopPropagation();
		event.preventDefault();
		if (key === 's') {
			if (dirty) { void persist(); }
		} else if (key === 'z' && !event.shiftKey) {
			editor.undo();
		} else {
			editor.redo();
		}
	}

	async function propose() {
		const base = editor.current;
		setGenerating(true);
		setAIError('');
		const pending = request.current = window.wiggly!.proposePage(base, instruction.trim());
		try {
			const operations = await pending;
			if (request.current === pending) {
				setProposal(editor.preview(base, operations));
				setAsking(false);
			}
		} catch (failure) {
			if (request.current === pending) { setAIError(failure.message); }
		} finally {
			if (request.current === pending) {
				request.current = undefined;
				setGenerating(false);
			}
		}
	}

	function cancel() {
		if (request.current) {
			request.current = undefined;
			window.wiggly!.cancelPageProposal();
			setGenerating(false);
		}
		setAsking(false);
	}

	// Radix selection menus mount in document.body. A full-screen portal leaves those menus operable.
	return createPortal(<div data-form-editor ref={container} role="dialog" aria-modal="true" aria-label="表单设计"
		tabIndex={-1} onKeyDown={shortcut}>
		<header className="studio form-tools form-heading">
			<ActionButton icon="back" variant="ghost" disabled={saving} onClick={leave}>返回设计</ActionButton>
			<strong title={current.meta.name}>{current.meta.name}</strong>
			<small>{saving ? '正在保存…' : dirty ? '未保存' : '已保存'}</small>
			<div className="choice-list">{modes.map(({ id, icon, label }) =>
				<ActionButton key={id} icon={icon} variant="ghost" aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</ActionButton>)}</div>
			<div className="work-actions">
				<ActionButton icon="undo" variant="ghost" title="撤销" disabled={!editor.canUndo || saving} onClick={() => editor.undo()} />
				<ActionButton icon="redo" variant="ghost" title="重做" disabled={!editor.canRedo || saving} onClick={() => editor.redo()} />
				<ActionButton icon="sparkle" disabled={saving} onClick={() => { setAIError(''); setAsking(true); }}>AI 调整</ActionButton>
				<ActionButton icon="save" variant="default" disabled={!dirty || saving} onClick={() => void persist()}>保存表单</ActionButton>
			</div>
			{discard && <Dialog title="有未保存的表单修改" confirm="保存并返回" cancel="继续编辑" close={() => setDiscard(false)}
				onConfirm={() => void persist(true)} extraAction={<ActionButton icon="trash" variant="ghost" onClick={close}>放弃修改</ActionButton>}>
				<p>返回页面设计前，是否保存「{current.meta.name}」的布局？</p>
			</Dialog>}
			{asking && <Dialog title="AI 调整表单" disabled={!instruction.trim() || generating} confirm={generating ? '正在生成…' : '生成预览'}
				cancel={generating ? '取消生成' : '取消'} close={cancel} onConfirm={() => void propose()}>
				<label className="ai-instruction">调整要求
					<Textarea rows={5} autoFocus readOnly={generating} value={instruction} onChange={event => edit(event.target.value)}
						placeholder="例如，将客户名称移到第一行，为联系电话补充输入提示。" />
				</label>
				<small>将发送要求、组件结构、标签和提示文字。应用预览后仍可撤销，保存表单后才会写入工程。</small>
				{aiError && <p className="error" role="alert">{aiError}</p>}
			</Dialog>}
			{proposal && <Dialog title={'AI 表单预览 · ' + proposal.count + ' 项更改'} confirm="应用更改" close={() => setProposal(undefined)}
				onConfirm={() => { editor.apply(proposal); setProposal(undefined); setMode('design'); }}>
				<div inert><FormPreview design={design} page={proposal.page} close={() => setProposal(undefined)} /></div>
			</Dialog>}
		</header>
		{error && <p className="form-error" role="alert">{error}</p>}
		<div className="form-workspace" inert={saving}>
			<Designer schema={current} editor={editor} blocked={blocked} viewMode={mode}
				preview={<FormPreview design={design} page={current} close={() => setMode('design')} />} />
		</div>
		<Toaster position="bottom-right" richColors />
	</div>, document.body);
}
