/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { migrate } from './database.mjs';
import { createHandler, loadValidation } from './server.mjs';

/** Exercise the generated JSON routes, including their actual body parsing, without creating a socket. */
export function createProbe(database, application, forms, validate, version) {
	migrate(database, application);
	const handle = createHandler({ application, database, forms, assets: new Map(), validate, version });
	return async ({ url, method, record, headers }) => {
		const request = Readable.from(record === undefined ? [] : [Buffer.from(JSON.stringify(record))]);
		request.method = method;
		request.url = url;
		request.headers = { 'content-type': 'application/json', ...headers };
		const response = { headers: {} };
		await handle(request, {
			setHeader(key, value) { response.headers[key] = value; },
			writeHead(code) { response.status = code; return this; },
			end(data) { response.body = JSON.parse(data); }
		});
		return response;
	};
}

// Only the private build created by checkApplication receives this entry point. Its validator
// is the bundled template. A project path, member token or workspace hook is never accepted.
if (import.meta.main) {
	const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
	using database = new DatabaseSync(':memory:');
	const version = readFileSync(new URL('version.txt', import.meta.url), 'utf8').trim();
	const application = read('application.json');
	const probe = createProbe(database, application, read('public/forms.json'), await loadValidation(application), version);
	process.on('message', async request => {
		const { status, body } = await probe(request);
		process.send({ status, body });
	});
	await once(process, 'disconnect');
}
