/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { migrate } from '../runtime/database.mjs';
import { createHandler } from '../runtime/server.mjs';

/** Invoke the same HTTP handler as a deployment, without binding a port or opening a project. */
export function endpoint(database, { app, forms }, validate = () => undefined) {
	migrate(database, app);
	const handle = createHandler({ application: app, database, forms, version: '1', assets: new Map(), validate });
	return async (url, expected, token, method = 'GET', record) => {
		const request = Readable.from(record ? [Buffer.from(JSON.stringify(record))] : []);
		request.method = method;
		request.url = url;
		request.headers = { 'content-type': 'application/json', 'x-role': 'reviewer', 'x-organization': 'sales' };
		if (token) { request.headers.authorization = 'Bearer ' + token; }
		const headers = new Map();
		let status, body;
		await handle(request, {
			setHeader: (key, value) => headers.set(key, value),
			writeHead(code) { status = code; return this; },
			end(data) { body = JSON.parse(data); }
		});
		assert.equal(headers.get('Cache-Control'), 'no-store');
		assert.equal(status, expected, method + ' ' + url + ' · ' + JSON.stringify(body));
		if (expected >= 400) { assert.equal(typeof body.error, 'string'); }
		return body;
	};
}
