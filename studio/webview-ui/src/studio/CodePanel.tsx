/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { NativeSelect } from '../components/ui/native-select';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { EditorState } from '@codemirror/state';
import { basicSetup, EditorView } from 'codemirror';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Application } from '../../../src/application';
import type { CodeCommand, CodeResult } from '../../../src/sourceEditor';
import { ActionButton, Dialog } from './controls';
import './CodePanel.css';

type Open = Exclude<CodeCommand, { action: 'save' }>;
type Module = Extract<CodeResult, { revision: string | null }>;

const tabs: { label: string; icon: string; request: Open }[] = [
	{ label: '应用设计', icon: 'layout', request: { action: 'open', file: 'design' } },
	{ label: '业务函数', icon: 'code', request: { action: 'open', file: 'business' } },
	{ label: '校验模块', icon: 'edit', request: { action: 'open', file: 'validation' } },
	{ label: '生成源码', icon: 'code', request: { action: 'generated' } },
	{ label: 'Git 变更', icon: 'git-branch', request: { action: 'open', file: 'git' } }
];

function language(path: string) {
	if (path.endsWith('.json')) { return json(); }
	if (/\.(mjs|jsx?|mts|tsx?)$/.test(path)) {
		return javascript({ jsx: path.endsWith('x'), typescript: /\.m?tsx?$/.test(path) });
	}
	return [];
}

/** Serialize design strings as literals. Inserting the example only edits the CodeMirror draft. */
function RuleSnippet({ app, insert }: { app: Application; insert: (text: string) => void }) {
	const [selected, select] = useState('');
	const [tableId, fieldId] = selected.split('.');
	const field = app.tables.find(item => item.id === tableId)?.fields.find(item => item.id === fieldId);
	return <div className="row rule-snippet">
		<NativeSelect aria-label="业务函数字段" value={selected} onChange={event => select(event.target.value)}>
			<option value="">选择要校验的字段</option>
			{app.tables.map(table => <optgroup key={table.id} label={table.name}>
				{table.fields.map(item => <option key={item.id} value={table.id + '.' + item.id}>{table.name} · {item.label}</option>)}
			</optgroup>)}
		</NativeSelect>
		<ActionButton icon="add" disabled={!field} onClick={() => {
			if (!field) { return; }
			insert('\nrules.push({ tableId: ' + JSON.stringify(tableId) + ', fieldId: ' + JSON.stringify(field.id) +
				', check: required(' + JSON.stringify('请填写' + field.label) + ') });\n');
		}}>插入非空校验示例</ActionButton>
		<small>保存后在「规则」中运行样例或断点调试</small>
	</div>;
}

/** Only remount on a successful file switch. Saving must preserve selection, scroll position and local undo. */
function Editor({ app, source, change }: { app: Application; source: CodeResult; change: (text: string) => void }) {
	const parent = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView | null>(null);
	useLayoutEffect(() => {
		const writable = 'revision' in source;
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
		view.current = editor;
		if (writable) { editor.focus(); }
		return () => {
			view.current = null;
			editor.destroy();
		};
	}, [source, change]);
	return <>
		{source.file === 'business' && app.tables.length > 0 && <RuleSnippet app={app} insert={text => {
			const editor = view.current!;
			const from = editor.state.doc.length;
			editor.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, scrollIntoView: true });
			editor.focus();
		}} />}
		<div ref={parent} className="code-editor" />
	</>;
}

/** Project code is saved independently of the design. Only fixed module tabs can be written. */
export function CodePanel({ app, file, close }: { app: Application; file: 'design' | 'validation'; close: () => void }) {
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
			setSaved('revision' in next ? next : undefined);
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
			const result = await window.wiggly!.code({ action: 'save', file: saved.file, revision: saved.revision, text });
			if ('revision' in result) { setSaved(result); }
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
				<ActionButton icon="terminal" onClick={() => void window.wiggly!.openTerminal().catch(err => setError(err.message))}>外部终端</ActionButton>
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
						? <NativeSelect aria-label="生成文件" value={source.path} disabled={busy}
							onChange={event => leave({ action: 'generated', path: event.target.value })}>
							{source.files.map(name => <option key={name} value={name}>{name}</option>)}
						</NativeSelect>
						: <code>{source.path}</code>}
					<span className="grow" />
					<small role="status">{busy ? '处理中…' : !saved ? '只读' : dirty ? '未保存' : saved.revision === null ? '保存后创建模块' : '已保存'}</small>
					{saved && <ActionButton icon="history" variant="ghost" disabled={busy} onClick={() => leave(reload)}>重新载入</ActionButton>}
				</div>}
				{source?.file === 'git' ? <pre className="code-diff" aria-label="Git 变更">
					{source.text.split('\n').map((line, index) => <span key={index} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : undefined}>{line}{'\n'}</span>)}
				</pre> : source && <Editor app={app} source={source} change={setText} />}
			</div>
		</Dialog>
		{discard && <Dialog title="代码尚未保存" cancel="继续编辑" confirm="放弃修改" danger close={() => setDiscard(undefined)}
			onConfirm={() => {
				setDiscard(undefined);
				if (discard === 'close') { close(); }
				else { void open(discard); }
			}}>放弃这次对 <code>{saved?.path}</code> 的修改？</Dialog>}
	</>;
}
