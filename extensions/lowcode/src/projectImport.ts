/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { isDeepStrictEqual } from 'node:util';
import { portablePage } from './forms';
import type { PageSchema } from './pageModel';

/**
 * The archive supplies page order, never an identity for the project or its deployment.
 * An unchanged page keeps its local connection settings. A changed page must not implicitly
 * acquire credentials from the page it replaces, so the confirmation lists affected sources.
 */
export function planImport(local: PageSchema[], incoming: PageSchema[]) {
	const existing = new Map(local.map(page => [page.meta.id.toLowerCase(), page]));
	const changes: PageSchema[] = [];
	const replaced: string[] = [];
	const disconnected: string[] = [];
	const order = incoming.map(page => page.meta.id);
	const imported = new Set(order);

	for (const page of incoming) {
		const id = page.meta.id;
		const old = existing.get(id.toLowerCase());
		if (old) {
			if (old.meta.id !== id) { throw new Error(`页面标识大小写冲突 · ${old.meta.id} 和 ${id}`); }
			if (isDeepStrictEqual(portablePage(old), page)) { continue; }
			replaced.push(old.meta.name + ' (' + id + ')');
			for (const source of old.dataSources) {
				if (Object.keys(source.config).length) {
					disconnected.push(old.meta.name + ' · ' + source.name);
				}
			}
		}
		changes.push(page);
	}
	const retained = local.filter(page => !imported.has(page.meta.id));
	order.push(...retained.map(page => page.meta.id));
	const added = changes.length - replaced.length;
	const summary = [`新增 ${added} 页，替换 ${replaced.length} 页，保留工程中其他 ${retained.length} 页。`];
	if (replaced.length) { summary.push('将替换的页面\n' + replaced.join('\n')); }
	if (disconnected.length) { summary.push('下列本地数据源配置将被移除，请先备份\n' + disconnected.join('\n')); }
	return { order, changes, summary: summary.join('\n\n') };
}
