/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { emptyApp } from '../out/application.js';

// Load only the renderer's snapshot functions. No DOM or desktop process is needed.
const { outputFiles } = await build({
	entryPoints: [join(import.meta.dirname, '../webview-ui/src/studio/editHistory.ts')],
	bundle: true, write: false, platform: 'node', format: 'esm'
});
const { workspace, recordEdit, stepHistory, currentDraft } = await import(
	'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
);

test('恢复的草稿可撤销至已保存版本，重做优先于桌面历史', () => {
	const app = emptyApp();
	const draft = { ...app, name: '草稿' };
	const restored = workspace({ app, version: 4 }, draft);
	assert.equal(currentDraft(restored), draft);
	const clean = stepHistory(restored, 'undo');
	assert.equal(currentDraft(clean), null);
	assert.equal(stepHistory(clean, 'undo'), 'host');
	assert.equal(currentDraft(stepHistory(clean, 'redo')), draft);
	const saved = workspace({ app: draft, version: 5 });
	assert.equal(currentDraft(saved), null);
	assert.equal(stepHistory(saved, 'redo'), 'host');
});

test('连续编辑仅可撤销最近 50 步，截断后最早的快照仍为草稿，不跨入桌面历史', () => {
	const app = emptyApp();
	let state = workspace({ app, version: 2 });
	for (let n = 1; n <= 500; n++) {
		state = recordEdit(state, { ...app, name: String(n) });
		assert.equal(state.history.length, Math.min(n, 50) + 1);
		if (n === 50) { assert.equal(state.history[0], app); }
	}
	assert.equal(state.app, app);
	assert.equal(state.version, 2);
	for (let n = 499; n >= 450; n--) {
		state = stepHistory(state, 'undo');
		assert.equal(currentDraft(state).name, String(n));
	}
	assert.equal(state.index, 0);
	assert.equal(stepHistory(state, 'undo'), state);
	for (let n = 451; n <= 500; n++) {
		state = stepHistory(state, 'redo');
		assert.equal(currentDraft(state).name, String(n));
	}
	assert.equal(stepHistory(state, 'redo'), state);
});

test('撤销后编辑丢弃重做分支，保留原来的撤销路径', () => {
	const app = emptyApp();
	const first = { ...app, name: '第一次修改' };
	const previous = recordEdit(workspace({ app, version: 1 }), first);
	const before = recordEdit(previous, { ...app, name: '旧分支' });
	const branch = recordEdit(stepHistory(before, 'undo'), { ...app, name: '新分支' });
	assert.equal(currentDraft(before).name, '旧分支');
	assert.equal(currentDraft(branch).name, '新分支');
	assert.equal(stepHistory(branch, 'redo'), branch);
	const back = stepHistory(branch, 'undo');
	assert.equal(currentDraft(back), first);
	assert.equal(currentDraft(stepHistory(back, 'undo')), null);
});
