/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { EditorState } from '@codemirror/state';
import { basicSetup, EditorView } from 'codemirror';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CodeCommand, CodeResult } from '../../../src/sourceEditor';
import { ActionButton, Dialog } from './controls';
import './CodePanel.css';

type Open = Exclude<CodeCommand, { action: 'save' }>;
type Module = Extract<CodeResult, { file: 'validation' }>;

const tabs: { label: string; icon: string; request: Open }[] = [
	{ label: '应用设计', icon: 'layout', request: { action: 'open', file: 'design' } },
	{ label: '校验模块', icon: 'edit', request: { action: 'open', file: 'validation' } },
	{ label: '生成源码', icon: 'code', request: { action: 'generated' } },
	{ label: 'Git 变更', icon: 'git-branch', request: { action: 'open', file: 'git' } }
];

function language(path: string) {
	if (path.endsWith('.json')) { return json(); }
	if (/\.(mjs|jsx?|tsx?)$/.test(path)) {
		return javascript({ jsx: path.endsWith('x'), typescript: /\.tsx?$/.test(path) });
	}
	return [];
}

/** Only remount on a successful file switch. Saving must preserve selection, scroll position and local undo. */
function Editor({ source, change }: { source: CodeResult; change: (text: string) => void }) {
	const parent = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const writable = source.file === 'validation';
		const lineSeparator = source.text.includes('\r\n') ? '\r\n' : '\n';
		const editor = new EditorView({
			parent: parent.current!,
			doc: source.text,
			extensions: [
				basicSetup, language(source.path),
				EditorState.readOnly.of(!writable), EditorView.editable.of(writable),
				EditorView.contentAttributes.of({ 'aria-label': source.path, tabindex: '0' }),
				EditorView.updateListener.of(update => {
					if (update.docChanged) { change(update.state.doc.sliceString(0, undefined, lineSeparator)); }
				})
			]
		});
		if (writable) { editor.focus(); }
		return () => editor.destroy();
	}, [source, change]);
	return <div ref={parent} className="code-editor" />;
}

/** Code preview is isolated from the page draft. Only the validation module has an explicit save action. */
export function CodePanel({ file, close }: { file: 'design' | 'validation'; close: () => void }) {
	const [source, setSource] = useState<CodeResult>();
	const [saved, setSaved] = useState<Module>();
	const [text, setText] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [discard, setDiscard] = useState<Open | 'close'>();
	const dirty = !!saved && saved.text !== text;
	const canSave = !!saved && (dirty || saved.revision === null) && !busy;

	async function open(request: Open) {
		setBusy(true);
		setError('');
		try {
			const next = await window.wiggly!.code(request);
			setSource(next);
			setSaved(next.file === 'validation' ? next : undefined);
			setText(next.text);
		} catch (err) {
			setError(err.message);
		} finally {
			setBusy(false);
		}
	}

	function leave(action: Open | 'close') {
		if (busy) { return; }
		if (dirty) { setDiscard(action); }
		else if (action === 'close') { close(); }
		else { void open(action); }
	}

	async function save() {
		if (!saved || !canSave) { return; }
		setBusy(true);
		setError('');
		try {
			const result = await window.wiggly!.code({ action: 'save', revision: saved.revision, text });
			if (result.file === 'validation') { setSaved(result); }
		} catch (err) {
			setError(err.message);
		} finally {
			setBusy(false);
		}
	}

	useEffect(() => { void open({ action: 'open', file }); }, [file]);
	useLayoutEffect(() => { window.wiggly!.setEditorDirty(dirty); }, [dirty]);
	useLayoutEffect(() => () => window.wiggly!.setEditorDirty(false), []);

	const reload: Open = source?.file === 'generated'
		? { action: 'generated', path: source.path }
		: { action: 'open', file: source?.file ?? file };

	return <>
		<Dialog title="工程代码" close={() => leave('close')} cancel="关闭" confirm={saved ? '保存模块' : '刷新'}
			disabled={saved ? !canSave : busy} onConfirm={() => saved ? void save() : void open(reload)}
			extraAction={<>
				<ActionButton icon="folder-opened" onClick={() => void window.wiggly!.revealProject().catch(err => setError(err.message))}>打开工程目录</ActionButton>
				<ActionButton icon="terminal" onClick={() => void window.wiggly!.openTerminal().catch(err => setError(err.message))}>终端</ActionButton>
			</>}>
			<div className="code-panel" aria-busy={busy} inert={busy} onKeyDownCapture={event => {
				if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
					event.preventDefault();
					void save();
				}
			}}>
				<div className="row code-tabs" role="group" aria-label="代码视图">
					{tabs.map(({ label, icon, request }) => <ActionButton key={label} icon={icon} variant="ghost" disabled={busy}
						aria-pressed={source?.file === (request.action === 'generated' ? 'generated' : request.file)}
						onClick={() => leave(request)}>{label}</ActionButton>)}
				</div>
				{error && <p className="error" role="alert">{error}</p>}
				{source && <div className="row code-path">
					{source.file === 'generated'
						? <select aria-label="生成文件" value={source.path} disabled={busy}
							onChange={event => leave({ action: 'generated', path: event.target.value })}>
							{source.files.map(name => <option key={name} value={name}>{name}</option>)}
						</select>
						: <code>{source.path}</code>}
					<span className="grow" />
					<small role="status">{busy ? '处理中…' : !saved ? '只读' : dirty ? '未保存' : saved.revision === null ? '保存后创建模块' : '已保存'}</small>
					{saved && <ActionButton icon="history" variant="ghost" disabled={busy} onClick={() => leave(reload)}>重新载入</ActionButton>}
				</div>}
				{source?.file === 'git' ? <pre className="code-diff" aria-label="Git 变更">
					{source.text.split('\n').map((line, index) => <span key={index} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined}>{line}{'\n'}</span>)}
				</pre> : source && <Editor source={source} change={setText} />}
			</div>
		</Dialog>
		{discard && <Dialog title="校验模块尚未保存" cancel="继续编辑" confirm="放弃修改" danger close={() => setDiscard(undefined)}
			onConfirm={() => {
				setDiscard(undefined);
				if (discard === 'close') { close(); }
				else { void open(discard); }
			}}>放弃这次对校验模块的修改？</Dialog>}
	</>;
}
