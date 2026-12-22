/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Toaster } from './components/ui/sonner';
import Designer from './components/web-designer/designer';
import type { PageSchema } from './components/web-designer/types';
import { PageDocument, type DocumentMessage } from './pageDocument';
import './styles.css';

const vscode = acquireVsCodeApi();

/** Keep the message channel alive while a malformed file is corrected in the text editor. */
function PageEditor() {
	const [state, setState] = React.useState<PageSchema | string>();
	const [editor] = React.useState(() => new PageDocument(message => vscode.postMessage(message), setState));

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
			<Toaster position="bottom-right" richColors />
		</React.StrictMode>
	);
}

createRoot(document.getElementById('root')!).render(<PageEditor />);
