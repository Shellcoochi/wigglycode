/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createProbe } from '../runtime/check-application.mjs';

/** Reuse the isolated application checker, adding deliberately untrusted identity headers. */
export function endpoint(database, { app, forms }, validate = () => undefined) {
	const probe = createProbe(database, app, forms, validate, '1');
	return async (url, expected, token, method = 'GET', record) => {
		const headers = { 'x-role': 'reviewer', 'x-organization': 'sales' };
		if (token) { headers.authorization = 'Bearer ' + token; }
		const response = await probe({ url, method, record, headers });
		const { status, body } = response;
		assert.equal(response.headers['Cache-Control'], 'no-store');
		assert.equal(status, expected, method + ' ' + url + ' · ' + JSON.stringify(body));
		if (expected >= 400) { assert.equal(typeof body.error, 'string'); }
		return body;
	};
}
