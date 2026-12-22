/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Application, Field, Table } from './application';

const recordId = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const generated = { id: recordId, createdAt: { type: 'string', format: 'date-time' } };
const idParameter = { in: 'path', name: 'id', required: true, schema: recordId };

function reference(name: string) {
	return { $ref: '#/components/schemas/' + name };
}

function json(schema: object) {
	return { content: { 'application/json': { schema } } };
}

function response(description: string, schema: object) {
	return { description, ...json(schema) };
}

function failure(description: string) {
	return response(description, reference('Error'));
}

/** Query filters require a concrete value. JSON writes may also clear optional fields with null. */
function fieldType(field: Field) {
	switch (field.type) {
		case 'reference': return { ...recordId, description: `关联 ${field.reference}.id` };
		case 'datetime': return { type: 'string', description: '日期时间，例如 2026-01-01T10:00:00Z' };
		case 'text': return { type: 'string' };
		case 'number':
		case 'boolean': return { type: field.type };
	}
}

/** Distinguish a nullable column from one that can be omitted on insert or partial update. */
function recordSchemas(table: Table) {
	const writable = Object.fromEntries(table.fields.map(field => {
		const active = field.id === table.activeFieldId;
		const value = fieldType(field);
		return [field.id, {
			...value, title: field.label,
			type: active || field.required ? value.type : [value.type, 'null'],
			...(field.required && field.type === 'text' && { pattern: '\\S' }),
			...(active && { default: true }),
			...(field.unique && { 'x-unique': true })
		}];
	}));
	const properties = { ...generated, ...writable };
	const patch = { type: 'object', properties: writable, additionalProperties: false };
	const required = table.fields.filter(field => field.required && field.id !== table.activeFieldId).map(field => field.id);
	return {
		['Record.' + table.id]: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
		['Create.' + table.id]: { ...patch, required },
		['Patch.' + table.id]: patch
	};
}

/** Match the filters allowed by database.mjs, including generated columns and literal search. */
function filters(table: Table) {
	return [
		{ in: 'query', name: 'q', description: '在所有字段中搜索', schema: { type: 'string' } },
		...Object.entries(generated).map(([name, schema]) => ({ in: 'query', name, schema })),
		...table.fields.map(field => ({ in: 'query', name: field.id, description: field.label, schema: fieldType(field) }))
	];
}

/** Describe the generated server's public API, including endpoints that have no visual binding yet. */
export function openApi(app: Application) {
	const schemas: Record<string, object> = {
		Error: { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] }
	};
	const paths: Record<string, object> = {
		'/health': {
			get: {
				operationId: 'health', summary: '检查服务状态',
				responses: { 200: response('当前服务版本', {
					type: 'object', properties: { ok: { const: true }, version: { type: 'string' } }, required: ['ok', 'version']
				}) }
			}
		},
		'/api/schema': {
			get: {
				operationId: 'schema', summary: '读取应用定义',
				responses: { 200: response('当前应用的数据表、规则与页面绑定', { type: 'object', const: app }) }
			}
		}
	};
	const readErrors = { 400: failure('参数错误'), 500: failure('服务内部错误') };
	const missing = { 404: failure('记录不存在') };
	const writeErrors = {
		...readErrors, 403: failure('不允许跨站写入'), 409: failure('唯一字段冲突或违反关联规则'), 422: failure('手写校验未通过')
	};
	const bodyErrors = { ...writeErrors, 413: failure('请求内容超过 1 MiB'), 415: failure('请提交 JSON 数据') };
	for (const table of app.tables) {
		Object.assign(schemas, recordSchemas(table));
		const row = reference('Record.' + table.id);
		const path = '/api/' + table.id;
		const operation = (action: string, label: string) => ({
			operationId: table.id + '.' + action, tags: [table.id], summary: label + table.name
		});
		const request = (schema: string) => ({ required: true, ...json(reference(schema + '.' + table.id)) });
		paths[path] = {
			get: {
				...operation('list', '查询'), parameters: filters(table),
				responses: { 200: response('按 ID 降序排列', { type: 'array', items: row }), ...readErrors }
			},
			post: {
				...operation('create', '新增'), requestBody: request('Create'),
				responses: { 201: response('新增的记录', row), ...bodyErrors }
			}
		};
		paths[path + '/{id}'] = {
			parameters: [idParameter],
			get: {
				...operation('detail', '读取'),
				responses: { 200: response('记录详情', row), ...readErrors, ...missing }
			},
			patch: {
				...operation('update', '编辑'), requestBody: request('Patch'),
				responses: { 200: response('更新后的记录', row), ...bodyErrors, ...missing }
			}
		};
		if (table.activeFieldId) {
			paths[path + '/{id}/disable'] = {
				parameters: [idParameter],
				post: {
					...operation('disable', '停用'),
					responses: { 200: response('停用后的记录', row), ...writeErrors, ...missing }
				}
			};
		}
	}
	return {
		openapi: '3.1.0', info: { title: app.name, version: String(app.version) },
		tags: app.tables.map(table => ({ name: table.id, description: table.name })),
		paths, components: { schemas }
	};
}
