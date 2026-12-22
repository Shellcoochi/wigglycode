/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Delivery } from './delivery';
import { buildSource } from './generation';
import type { Design } from './forms';

/** Isolate model verification from the workspace, the user's validation hook and all live databases. */
export async function checkApplication(extension: string, node: string, projectId: string, design: Design, signal: AbortSignal): Promise<void> {
	const temp = await mkdtemp(join(tmpdir(), 'wiggly-check-'));
	const runtime = new Delivery(node, () => { });
	try {
		signal.throwIfAborted();
		const source = await buildSource(extension, node, join(temp, 'app'), projectId, design);
		signal.throwIfAborted();
		const server = await runtime.run(source.directory, join(temp, 'data'));
		for (const route of ['/api/schema', '/forms.json', ...design.app.tables.map(table => '/api/' + table.id)]) {
			const response = await fetch(server.url + route, {
				redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
			});
			if (!response.ok) { throw new Error(`接口 ${route} · HTTP ${response.status}`); }
			const result = await response.json();
			if (route.startsWith('/api/') && route !== '/api/schema' && !Array.isArray(result)) {
				throw new Error('列表接口返回格式错误 · ' + route);
			}
		}
	} finally {
		await runtime.stop();
		await rm(temp, { recursive: true, force: true });
	}
}
