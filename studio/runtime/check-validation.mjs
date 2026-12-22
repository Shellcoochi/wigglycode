/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runValidation } from './database.mjs';

/** Mirror the scalar, read-only, null-prototype rows passed to validate by the generated server. */
function snapshot(value, name) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(name + ' 必须是记录对象');
	}
	for (const field of Object.values(value)) {
		if (field !== null && typeof field !== 'string' && typeof field !== 'boolean' && !Number.isFinite(field)) {
			throw new Error(name + ' 的字段只接受文本、数字、布尔值或 null');
		}
	}
	return Object.freeze(Object.assign(Object.create(null), value));
}

/** The file contains the hook's complete input, not a PATCH request or a database location. */
function readChange(filename) {
	const text = readFileSync(filename, 'utf8');
	let change;
	try {
		change = JSON.parse(text);
	} catch {
		throw new Error('样例必须是有效的 JSON');
	}
	if (typeof change?.tableId !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(change.tableId)) {
		throw new Error('请提供有效的表标识 tableId');
	}
	const { tableId, operation, record, previous } = change;
	if (!['create', 'update', 'disable'].includes(operation)) {
		throw new Error('operation 必须是 create、update 或 disable');
	}
	if (operation === 'create' && previous !== undefined) {
		throw new Error('新增样例没有历史记录，请移除 previous');
	}
	if (operation !== 'create' && previous === undefined) {
		throw new Error('更新和停用样例必须提供原记录 previous');
	}
	return {
		tableId, operation, record: snapshot(record, 'record'),
		previous: operation === 'create' ? undefined : snapshot(previous, 'previous')
	};
}

async function main(args) {
	if (!args[0] || args.length > 2) {
		console.error('用法 · node check-validation.mjs <样例.json> [校验模块.mjs]');
		return 3;
	}
	let change;
	try {
		change = readChange(args[0]);
	} catch (error) {
		console.error('样例错误 · ' + error.message);
		return 3;
	}
	try {
		// Import the original file directly so breakpoints bind to the source being edited.
		const module = args[1] ? pathToFileURL(args[1]) : new URL('./custom/validate.mjs', import.meta.url);
		const { validate } = await import(module);
		const message = runValidation(validate, change);
		if (message !== undefined) {
			console.log('业务拒绝 · ' + message);
			return 1;
		}
		console.log('校验通过');
		return 0;
	} catch (error) {
		console.error('校验异常 ·', error);
		return 2;
	}
}

process.exitCode = await main(process.argv.slice(2));
