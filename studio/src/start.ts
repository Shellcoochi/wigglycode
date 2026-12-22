/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { materialize } from './forms';
import { parseValue } from './pageModel';
import { manifestSchema, serialize } from './projectFiles';

/** Allocate the deployment identity once. Exclusive mkdir protects an existing project, even during concurrent creation. */
export async function writeStarter(folder: string, input: unknown): Promise<void> {
	const { app, forms } = materialize(input);
	const directory = join(folder, '.lowcode');
	const pages = Object.values(forms);
	const manifest = parseValue(manifestSchema, {
		id: randomUUID(), name: app.name, version: '1.0.0', pages: pages.map(page => page.meta.id)
	});
	await mkdir(directory);
	await mkdir(join(directory, 'pages'));
	for (const page of pages) {
		await writeFile(join(directory, 'pages', page.meta.id + '.page.json'), serialize(page), { flag: 'wx' });
	}
	await writeFile(join(directory, 'project.json'), serialize(manifest), { flag: 'wx' });
	// Publish the startup signal only after all layouts and the manifest exist.
	await writeFile(join(directory, 'application.json'), serialize(app), { flag: 'wx' });
}
