/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Button } from './components/ui/button';
import { Toaster } from './components/ui/sonner';
import Designer from './components/web-designer/designer';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import type { PageSchema } from './components/web-designer/types';
import { PageDocument, type DocumentMessage, type PageProposal } from './pageDocument';
import './styles.css';

const vscode = acquireVsCodeApi();

/** The native modal keeps focus out of the mounted designer and restores it on dismissal. */
function ProposalPreview({ page, count, editor }: PageProposal & { editor: PageDocument }) {
	const dialog = React.useRef<HTMLDialogElement>(null);
	const [busy, setBusy] = React.useState(false);
	const context = React.useMemo(() => getBindingContext(page), [page]);

	React.useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	const respond = (command: 'applyProposal' | 'cancelProposal') => {
		if (!busy) {
			setBusy(true);
			editor.respond(command);
		}
	};
	return (
		<dialog
			ref={dialog}
			aria-labelledby="proposal-title"
			className="fixed inset-0 m-0 h-full w-full max-h-none max-w-none bg-background text-foreground open:flex open:flex-col"
			onCancel={event => {
				event.preventDefault();
				respond('cancelProposal');
			}}
		>
			<header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
				<h2 id="proposal-title" className="font-semibold">AI 修改预览 · {count} 项更改</h2>
				<div className="flex gap-2">
					<Button variant="secondary" size="sm" disabled={busy} onClick={() => respond('cancelProposal')}>取消</Button>
					<Button size="sm" disabled={busy} onClick={() => respond('applyProposal')}>应用更改</Button>
				</div>
			</header>
			<div className="flex-1 overflow-auto bg-muted/20 p-4 sm:p-8">
				<div inert className="mx-auto min-h-full max-w-6xl rounded-lg bg-card p-4 sm:p-6 shadow-xl">
					<SafeRenderer schema={page.components} preview {...context} />
				</div>
			</div>
		</dialog>
	);
}

/** Keep the message channel alive while a malformed file is corrected in the text editor. */
function PageEditor() {
	const [state, setState] = React.useState<PageSchema | string>();
	const [proposal, setProposal] = React.useState<PageProposal>();
	const [editor] = React.useState(() => new PageDocument(message => vscode.postMessage(message), setState, setProposal));

	React.useLayoutEffect(() => {
		const receive = ({ data }: MessageEvent<DocumentMessage>) => {
			// The host drains its pending commands immediately after sending the document.
			// Commit the designer's layout listeners before the first insert can arrive.
			if (data.command === 'document') {
				flushSync(() => editor.receive(data));
			} else {
				editor.receive(data);
			}
		};
		// The workbench also forwards bubbling undo/redo/save keys. Capture these once
		// so that they pass through the same write queue as the editor toolbar.
		const handleShortcut = (event: KeyboardEvent) => {
			if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) {
				return;
			}
			const key = event.key.toLowerCase();
			if (key !== 'z' && key !== 'y' && !(key === 's' && !event.shiftKey)) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			editor.receive({ command: key === 's' ? 'save' : key === 'y' || event.shiftKey ? 'redo' : 'undo' });
		};

		window.addEventListener('message', receive);
		window.addEventListener('keydown', handleShortcut, true);
		vscode.postMessage({ command: 'ready' });
		return () => {
			window.removeEventListener('message', receive);
			window.removeEventListener('keydown', handleShortcut, true);
		};
	}, [editor]);

	if (state === undefined) {
		return null;
	}
	if (typeof state === 'string') {
		return (
			<main role="alert" className="p-6 text-foreground">
				<h2 className="mb-2 font-semibold">页面文件有误，请在文本编辑器中修正</h2>
				<p className="whitespace-pre-wrap text-destructive">{state}</p>
			</main>
		);
	}
	return (
		<React.StrictMode>
			<Designer key={state.meta.id} schema={state} editor={editor} vscode={vscode} />
			{proposal && <ProposalPreview {...proposal} editor={editor} />}
			<Toaster position="bottom-right" richColors />
		</React.StrictMode>
	);
}

createRoot(document.getElementById('root')!).render(<PageEditor />);
