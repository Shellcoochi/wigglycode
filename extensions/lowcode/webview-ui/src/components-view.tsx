/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import ComponentPanel from './components/web-designer/sidebar-panel/component-panel';
import './styles.css';

const vscode = acquireVsCodeApi();

createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		<ComponentPanel
			onInsert={template => vscode.postMessage({ command: 'insertComponent', snippetId: template.id })}
		/>
	</React.StrictMode>
);
