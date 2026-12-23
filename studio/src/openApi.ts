/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { accessSchema } from './access';
import { editableField, tablePageId, type Application, type Field, type Table } from './application';
import { autofillFields } from './formEvents';
import { fieldFor } from './recordFields';
import { aggregations } from './dashboard';

const publicationStatus = { type: 'string', enum: ['draft', 'pending', 'approved', 'scheduled', 'rejected', 'withdrawn'] };
const positiveInteger = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const generated = { id: positiveInteger, createdAt: { type: 'string', format: 'date-time' } };
const idParameter = { in: 'path', name: 'id', required: true, schema: positiveInteger };
const text = { type: 'string' };
const memberToken = { bearerAuth: [] };
const optionalToken = { security: [{}, memberToken] };

function complete(properties: Record<string, object>) {
	return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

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
		case 'reference': return { ...positiveInteger, description: `关联 ${field.reference}.id` };
		case 'datetime': return { type: 'string', description: '日期时间，例如 2026-01-01T10:00:00Z' };
		case 'text': return { type: 'string', ...(field.mobile && { pattern: '^1[3-9][0-9]{9}$' }) };
		case 'number': return { type: field.type, ...(field.minimum !== undefined && { minimum: field.minimum }), ...(field.maximum !== undefined && { maximum: field.maximum }) };
		case 'boolean': return { type: field.type };
	}
}

/** A submitted value may clear an optional field. Workflow operations can tighten this per step. */
function columnValue(field: Field, required: boolean) {
	const value = fieldType(field);
	return {
		...value, title: field.label, type: required ? value.type : [value.type, 'null'],
		...(required && !field.mobile && field.type === 'text' && { pattern: '\\S' })
	};
}

/** Request columns follow storage constraints. Responses may omit a column or mask a foreign key. */
function recordSchemas(table: Table, protectedApp: boolean) {
	const writable: Record<string, object> = {};
	const autofill = autofillFields(table);
	const columns = Object.fromEntries(table.fields.map(field => {
		const active = field.id === table.activeFieldId;
		const flow = field.id === table.workflow?.fieldId ? table.workflow : undefined;
		// Legacy, unrestricted APIs accept the active flag on insert and patch. Forms never bind it.
		const canWrite = !autofill.has(field.id) && !table.workflow?.nodeOnly?.includes(field.id) &&
			(editableField(table, field.id) || (active && !protectedApp));
		const column = {
			...columnValue(field, active || !!flow || field.required),
			...(!canWrite && { readOnly: true }),
			...(active && { default: true }),
			...(flow && { default: flow.initial, enum: [...new Set([flow.initial, ...flow.transitions.map(step => step.to)])] }),
			...(table.catalog?.priceField === field.id && { minimum: 0.01, multipleOf: 0.01, maximum: Number.MAX_SAFE_INTEGER / 100 }),
			...(table.catalog?.stockField === field.id && { ...positiveInteger, minimum: 0 }),
			...(field.unique && { 'x-unique': true })
		};
		if (canWrite) { writable[field.id] = column; }
		// A required foreign key is still mandatory on insert, even when the linked row is hidden on read.
		if (protectedApp && field.type === 'reference') {
			return [field.id, {
				...column, type: [positiveInteger.type, 'null'],
				description: `关联 ${field.reference}.id，关联记录超出当前成员的数据范围时返回 null`
			}];
		}
		return [field.id, column];
	}));
	const patch = { type: 'object', properties: writable, additionalProperties: false };
	const required = table.fields.filter(field => field.required && field.id !== table.activeFieldId && Object.hasOwn(writable, field.id))
		.map(field => field.id);
	return {
		['Record.' + table.id]: {
			type: 'object', properties: { ...generated, ...columns, ...(table.publication && { $status: publicationStatus }) }, required: Object.keys(generated), additionalProperties: false,
			description: '始终返回 id 和 createdAt。业务字段按读取权限和 $select 返回。'
		},
		['Create.' + table.id]: { ...patch, required },
		['Patch.' + table.id]: table.publication ? {
			...patch, properties: { ...writable, $version: positiveInteger }, required: ['$version'],
			description: '编辑前先读取版本，提交时携带相同的 $version。过期或正在审核的版本不能修改。'
		} : patch
	};
}

/**
 * A field can belong to several actions, so an empty or partial body may match multiple
 * variants. Required values are checked on the merged record, not the request alone.
 */
function transitionBody(table: Table) {
	const variants = table.workflow!.transitions.flatMap(step => {
		if (!step.fields?.length) { return []; }
		const properties = Object.fromEntries(step.fields.map(id => {
			const field = fieldFor(table, id);
			return [id, columnValue(field, field.required || !!step.required?.includes(id))];
		}));
		return [{
			title: step.name + ' · ' + step.id, type: 'object', properties, additionalProperties: false,
			...(step.required?.length && { description: '与记录合并后必填的字段为 ' + step.required.join('、') + '。' })
		}];
	});
	if (!variants.length) { return; }
	return {
		required: false,
		description: '仅提交当前操作允许填写的字段，省略的字段保留原值。没有变更时可省略请求体。',
		...json(complete({ fields: { anyOf: variants } }))
	};
}

/** Publish the vocabulary of a grant, never the application's role assignments or organization tree. */
function sessionGrants(guest: boolean) {
	const grant = accessSchema.shape.roles.element.shape.grants.element.shape;
	const fields = { type: 'array', uniqueItems: true, items: text };
	const properties = {
		pendingOnly: { type: 'boolean', description: '只显示本组织可领取或本人已领取的工单' },
		summaryOnly: { type: 'boolean', description: '仅统计，不可读取明细' },
		sync: { type: 'boolean', description: '允许有写权限的成员同步数据' },
		pageId: text,
		actions: {
			type: 'array', uniqueItems: true, contains: { const: 'view' },
			items: { enum: guest ? ['view'] : grant.actions.element.options },
			description: 'view 允许读取，打开管理页另需 open，导出另需 export。'
		},
		scope: {
			type: 'string', enum: guest ? ['all'] : grant.scope.unwrap().options, default: 'all',
			description: '按记录创建时的归属限制为全部、本人、本组织或本组织及其下级。'
		},
		readFields: { ...fields, description: '可读业务字段。省略时全部可读，空数组仅返回系统字段。' },
		writeFields: {
			...fields, ...(guest && { maxItems: 0 }),
			description: '允许写入的业务字段。普通写入排除状态、自动回填与流程专属字段。流转时还须在该操作的可填写范围内。'
		}
	};
	return {
		type: 'array',
		items: { type: 'object', properties, required: ['pageId', 'actions'], additionalProperties: false }
	};
}

/** A guest can only read the pages explicitly granted to the public role. Invalid tokens never select this branch. */
function sessionSchema(enabled: boolean, guest: boolean) {
	const required = { const: enabled };
	if (!enabled) { return complete({ required }); }
	return {
		oneOf: [
			guest ? complete({ required, guest: { const: true }, grants: sessionGrants(true) }) : complete({ required }),
			complete({
				required, member: complete({ name: text, organization: text, role: text }),
				grants: sessionGrants(false)
			})
		]
	};
}

/** A protected schema is projected for the caller. Never embed the design's access policy in this response. */
function applicationSchema(app: Application) {
	const objects = { type: 'array', items: { type: 'object' } };
	const schema = complete({
		name: { const: app.name }, version: { const: app.version },
		tables: objects, rules: objects, pages: objects
	});
	if (app.site) {
		const header = {
			type: 'object', properties: { brand: text, background: text, foreground: text, sticky: { type: 'boolean' } },
			additionalProperties: false
		};
		schema.properties.site = complete({
			pages: objects, accent: text, footer: text, ...(app.site.header && { header })
		});
		if (!app.access) { schema.required.push('site'); }
	}
	return schema;
}

/** Match the filters allowed by database.mjs, including generated columns and literal search. */
function filters(table: Table) {
	return [
		{ in: 'query', name: 'q', description: '在所有可读字段中按字面值搜索，不受返回字段选择影响', schema: text },
		...Object.entries(generated).map(([name, schema]) => ({ in: 'query', name, schema })),
		...table.fields.map(field => ({ in: 'query', name: field.id, description: field.label, schema: fieldType(field) })),
		{ in: 'query', name: '$null', style: 'form', explode: true, description: '筛选值为 null 的可读字段，可重复指定',
			schema: { type: 'array', items: { type: 'string', enum: table.fields.map(field => field.id) } } }
	];
}

/** The server accepts a single comma-separated value. Repeated query parameters are invalid. */
function projection(table: Table) {
	return {
		in: 'query', name: '$select', style: 'form', explode: false,
		description: '用逗号分隔要返回的可读字段，省略时返回全部可读字段。id 和 createdAt 始终返回。',
		schema: {
			type: 'array', minItems: 1, uniqueItems: true,
			items: { type: 'string', enum: [...Object.keys(generated), ...table.fields.map(field => field.id), ...(table.publication ? ['$status'] : [])] }
		}
	};
}

/** Describe the generated server's public API, including endpoints that have no visual binding yet. */
export function openApi(app: Application) {
	const guest = app.access?.roles.find(role => role.id === app.access?.publicRoleId && role.grants.length);
	const accessErrors = app.access ? {
		401: failure('请登录，或检查成员令牌是否有效'), 403: failure('当前角色没有所需的操作或字段权限')
	} : {};
	const schemas: Record<string, object> = {
		Error: complete({ error: text })
	};
	const forms = Object.fromEntries(app.tables.map(table => [table.id, { type: 'object', title: table.name }]));
	const paths: Record<string, object> = {
		'/health': {
			get: {
				operationId: 'health', summary: '检查服务状态', security: [],
				responses: { 200: response('当前服务版本', complete({ ok: { const: true }, version: text })) }
			}
		},
		'/auth/session': {
			get: {
				operationId: 'session', summary: '读取当前身份、页面操作、数据范围和字段权限',
				...(app.access && optionalToken),
				responses: {
					200: response('required 表示已启用权限，guest 表示访客，member 包含成员、组织和角色名称',
						sessionSchema(!!app.access, !!guest)),
					...accessErrors
				}
			}
		},
		'/api/schema': {
			get: {
				operationId: 'schema', summary: '读取应用定义',
				...(guest && optionalToken),
				responses: { 200: response('可见的页面、数据表、字段和流转操作，启用权限后不返回服务端校验规则', applicationSchema(app)), ...accessErrors }
			}
		},
		'/forms.json': {
			get: {
				operationId: 'forms', summary: '读取表单布局',
				...(guest && optionalToken),
				responses: {
					200: response('按表标识索引的可填写表单，仅包含有权编辑的输入项', { type: 'object', properties: forms, additionalProperties: false }),
					...accessErrors
				}
			}
		}
	};
	const readErrors = { ...accessErrors, 400: failure('参数错误'), 500: failure('服务内部错误') };
	const missing = { 404: failure(app.access ? '记录不存在或超出当前数据范围' : '记录不存在') };
	const writeErrors = {
		...readErrors, 403: failure('没有操作或字段写入权限、直接写入自动回填字段或跨站写入'),
		409: failure('唯一字段冲突、违反关联规则或记录状态不允许此操作'), 422: failure('表单回填、跨表校验或手写校验未通过')
	};
	const inputErrors = { 413: failure('请求内容超过 1 MiB'), 415: failure('请提交 JSON 数据') };
	const bodyErrors = { ...writeErrors, ...inputErrors };
	for (const table of app.tables) {
		Object.assign(schemas, recordSchemas(table, !!app.access));
		const publicStats = guest?.grants.some(grant => grant.pageId === tablePageId(table.id) && grant.actions.includes('view'));
		const row = reference('Record.' + table.id);
		const rows = response('按 ID 降序排列的可见记录', { type: 'array', items: row });
		const publicRead = publicStats && !guest?.grants.find(grant => grant.pageId === tablePageId(table.id))?.summaryOnly;
		const live = table.publication ? [{
			in: 'query', name: '$live', description: '仅返回当前公开版本，未获得编辑或审核权限的请求总是使用公开版本。', schema: { const: '1' }
		}] : [];
		const conditions = [...filters(table), ...live];
		const select = projection(table);
		const parameters = [...conditions, select,
			...(table.publication ? [{ in: 'query', name: '$status', schema: publicationStatus, description: '仅编辑或审核人可按工作稿状态筛选' }] : []),
			{ in: 'query', name: '$limit', schema: { ...positiveInteger, maximum: 200 }, description: '限制返回条数，省略时返回全部' },
			{ in: 'query', name: '$before', schema: positiveInteger, description: '按 ID 倒序翻页，仅返回 ID 小于此游标的记录' }
		];
		const path = '/api/' + table.id;
		const operation = (action: string, label: string) => ({
			operationId: table.id + '.' + action, tags: [table.id], summary: label + table.name
		});
		const request = (schema: string) => ({ required: true, ...json(reference(schema + '.' + table.id)) });
		if (table.publication) {
			const entry = complete({
				version: positiveInteger, createdAt: text, author: text,
				status: { enum: ['draft', 'pending', 'approved', 'rejected', 'withdrawn'] },
				...(table.publication.firstReviewerRoleId && { firstReviewer: { type: ['string', 'null'] } }),
				reviewer: { type: ['string', 'null'] }, reason: { type: ['string', 'null'] },
				withdrawnBy: { type: ['string', 'null'] }, publishAt: { type: ['integer', 'null'] }
			});
			const result = response('所选版本及按版本号倒序的记录', complete({
				role: { enum: ['author', 'reviewer', 'firstReviewer'] }, entries: { type: 'array', items: entry }, version: positiveInteger, record: row
			}));
			const approval = complete({ action: { const: 'approve' }, version: positiveInteger });
			approval.properties.publishAt = { ...positiveInteger, description: '定时发布的 Unix 毫秒时间戳，省略时立即发布' };
			paths[path + '/{id}/versions'] = {
				parameters: [idParameter],
				get: {
					...operation('versions', '查看内容版本 · '),
					parameters: [{ in: 'query', name: 'version', schema: positiveInteger, description: '省略时查看最新版本' }],
					responses: { 200: result, ...readErrors, ...missing }
				},
				post: {
					...operation('decide', '办理内容发布 · '),
					description: '编辑送审或撤回，审核人退回、发布或下线。下线会同时取消定时计划。',
					requestBody: { required: true, ...json({ oneOf: [
						complete({ action: { enum: ['submit', 'cancel', 'unpublish'] }, version: positiveInteger }),
						complete({ action: { const: 'reject' }, version: positiveInteger, reason: { type: 'string', pattern: '\\S' } }),
						approval
					] }) },
					responses: { 200: result, ...bodyErrors, ...missing }
				}
			};
		}
		if (table.sources) {
			const counter = { type: 'integer', minimum: 0 };
			const result = complete({ ...generated, sourceId: text, total: positiveInteger, inserted: counter, updated: counter, unchanged: counter });
			result.properties.retryOf = positiveInteger;
			result.properties.failure = complete({ row: positiveInteger, message: text });
			const batches = table.sources.map(source => {
				const columns = Object.fromEntries(source.mappings.map(({ column, field }) => {
					const target = fieldFor(table, field);
					return [column, columnValue(target, target.required || source.key === field)];
				}));
				const batch = complete({
					sourceId: { const: source.id }, requestId: { ...text, pattern: '^[a-zA-Z0-9_-]{1,80}$' },
					rows: { type: 'array', items: complete(columns), minItems: 1, maxItems: 1000 }
				});
				batch.properties.retryOf = positiveInteger;
				return { ...batch, title: source.name, description: '按 ' + source.key + ' 匹配并更新已有记录，未匹配时新增。' };
			});
			paths[path + '/sync'] = {
				get: {
					...operation('syncRuns', '查询同步批次 · '),
					responses: { 200: response('当前成员可见的最近 20 批', { type: 'array', items: result }), ...readErrors }
				},
				post: {
					...operation('sync', '按唯一键同步 · '),
					description: '只提交映射列，使用源列名和目标字段的 JSON 类型。网络重试复用 requestId。修正后使用新的 requestId 和原失败编号 retryOf。',
					requestBody: { required: true, ...json({ oneOf: batches }) },
					responses: {
						200: response('批次回执。含 failure 时整批已撤销，row 从第 1 条数据起算。', result),
						...readErrors, ...inputErrors, 409: failure('批次内容变化或重跑编号不适用')
					}
				}
			};
		}
		paths[path] = {
			get: {
				...operation('list', '查询'), ...(publicRead && optionalToken), parameters,
				responses: { 200: rows, ...readErrors }
			},
			post: {
				...operation('create', '新增'), requestBody: request('Create'),
				responses: { 201: response('新增的记录', row), ...bodyErrors }
			}
		};
		paths[path + '/count'] = {
			get: {
				...operation('count', '统计'), ...(publicStats && optionalToken), parameters: conditions,
				responses: {
					200: response('符合筛选条件的可见记录数', complete({ count: { type: 'integer', minimum: 0 } })),
					...readErrors
				}
			}
		};
		const measures = table.fields.filter(field => field.type === 'number').map(field => field.id);
		paths[path + '/aggregate'] = {
			get: {
				...operation('aggregate', '分组统计'), ...(publicStats && optionalToken),
				description: '按可读字段分组。count 统计行数，其他方式须提供数字字段并忽略空值。只返回可见范围内的分组键、记录数和统计值。',
				parameters: [...conditions,
					{ in: 'query', name: '$group', required: true, schema: { type: 'string', enum: table.fields.map(field => field.id) } },
					{ in: 'query', name: '$op', required: true, schema: { type: 'string', enum: measures.length ? Object.keys(aggregations) : ['count'] } },
					...(measures.length ? [{ in: 'query', name: '$field', description: 'count 时省略，其他统计方式必填', schema: { type: 'string', enum: measures } }] : [])
				],
				responses: {
					200: response('按统计值降序排列的分组', { type: 'array', maxItems: 200, items: complete({
						key: { type: ['string', 'number', 'boolean', 'null'] }, count: positiveInteger, value: { type: ['number', 'null'] }
					}) }),
					...readErrors, 422: failure('分组超过 200 项、分组值超过 1024 字节或统计值超出范围')
				}
			}
		};
		paths[path + '/export'] = {
			get: {
				...operation('export', '导出'), parameters,
				description: '按列表筛选条件导出 JSON 数组。启用权限时，成员须同时拥有 view 和 export 权限。',
				responses: { 200: rows, ...readErrors }
			}
		};
		paths[path + '/{id}'] = {
			parameters: [idParameter],
			get: {
				...operation('detail', '读取'), ...(publicRead && optionalToken), parameters: [select, ...live],
				responses: { 200: response('记录详情', row), ...readErrors, ...missing }
			},
			patch: {
				...operation('update', '编辑'), requestBody: request('Patch'),
				...(table.workflow && { description: '仅初始状态的记录可编辑' }),
				responses: { 200: response('更新后的记录', row), ...bodyErrors, ...missing }
			}
		};
		if (table.activeFieldId) {
			paths[path + '/{id}/enable'] = {
				parameters: [idParameter],
				post: { ...operation('enable', '重新启用'), responses: { 200: response('启用后的记录', row), ...writeErrors, ...missing } }
			};
			paths[path + '/{id}/disable'] = {
				parameters: [idParameter],
				post: {
					...operation('disable', '停用'),
					...(table.workflow && { description: '仅初始状态的记录可停用' }),
					responses: { 200: response('停用后的记录', row), ...writeErrors, ...missing }
				}
			};
		}
		if (table.catalog) {
			const favorites = response('本人收藏且仍可见、启用的商品 ID，按编号升序排列', {
				type: 'array', items: positiveInteger, uniqueItems: true
			});
			paths[path + '/favorites'] = {
				get: {
					...operation('favorites', '我的收藏 · '), description: '需要会员身份及该商品表的查看和下单权限。',
					responses: { 200: favorites, ...accessErrors, 500: failure('服务内部错误') }
				},
				post: {
					...operation('setFavorite', '设置收藏 · '),
					requestBody: { required: true, ...json(complete({ productId: positiveInteger, favorite: { type: 'boolean' } })) },
					description: '会员设置本人的收藏状态。true 收藏，false 取消。重复提交相同状态不会反转结果。',
					responses: { 200: favorites, ...readErrors, ...inputErrors, ...missing, 409: failure('不能收藏已停用的商品') }
				}
			};
			const line = { productId: positiveInteger, quantity: positiveInteger };
			const shipping = complete({ recipient: text, phone: text, address: text });
			const requestSchema = table.shipping ? 'DeliveryOrderRequest' : 'OrderRequest';
			schemas[requestSchema] = complete({
				...(table.shipping && { shipping }),
				requestId: { type: 'string', format: 'uuid', description: '每次新下单生成 UUID v4，重试时沿用原值' },
				items: { type: 'array', minItems: 1, description: '每个商品只能出现一次', items: complete(line) }
			});
			const receiptNumber = { type: 'string', minLength: 1, maxLength: 96, pattern: '^\\S+$' };
			const payment = { reference: receiptNumber, amountCents: positiveInteger };
			const posted = {
				action: { enum: ['pay', 'ship', 'refund', 'cancel'] }, amountCents: { ...positiveInteger, minimum: 0 },
				createdAt: generated.createdAt
			};
			schemas.OrderEvent = {
				...complete(posted),
				properties: {
					...posted, actor: text, channel: { enum: ['staff', 'callback'] },
					reference: { type: ['string', 'null'], description: '会员仅可读取物流单号，订单管理员可核对全部流水及办理人。' }
				}
			};
			const receipt = complete({
				...generated, member: text, totalCents: positiveInteger,
				events: { type: 'array', items: reference('OrderEvent'), description: '按办理顺序排列，空数组表示待收款。' },
				items: { type: 'array', minItems: 1, items: complete({ ...line, name: text, priceCents: positiveInteger }) }
			});
			schemas.Order = { ...receipt, properties: { ...receipt.properties, shipping } };
			const receiptPath = path + '/orders/{id}';
			const confirmation = response('操作已登记，原样重试返回首次登记结果', complete({
				...posted, orderId: positiveInteger, reference: { type: ['string', 'null'] }
			}));
			paths[receiptPath + '/payment'] = {
				parameters: [idParameter],
				post: {
					...operation('payment', '确认收款回调 · '), security: [{ paymentToken: [] }],
					description: '仅供受信服务器确认已到账款项。金额以分为单位，必须与订单总额一致，同一流水只登记一次。',
					requestBody: { required: true, ...json(complete(payment)) },
					responses: { 200: confirmation, ...bodyErrors, ...missing, 401: failure('回调凭据无效'), 503: failure('回调未配置') }
				}
			};
			paths[receiptPath + '/fulfill'] = {
				parameters: [idParameter],
				post: {
					...operation('fulfill', '办理订单 · '),
					description: '需查看全部订单和收款与履约权限。收款、全额退款按分登记，发货提供物流单号，取消和退款会恢复库存。',
					requestBody: { required: true, ...json({ oneOf: [
						complete({ action: { enum: ['pay', 'refund'] }, ...payment }),
						complete({ action: { const: 'ship' }, reference: receiptNumber }),
						complete({ action: { const: 'cancel' } })
					] }) },
					responses: { 200: confirmation, ...bodyErrors, ...missing }
				}
			};
			paths[path + '/orders'] = {
				get: {
					...operation('orders', '查看订单 · '), description: '会员查看本人订单，订单管理员可查看其他会员的订单。仅返回所有商品均在当前数据范围内的订单。',
					responses: { 200: response('按订单编号倒序排列', { type: 'array', items: reference('Order') }), ...readErrors }
				},
				post: {
					...operation('order', '下单 · '), requestBody: { required: true, ...json(reference(requestSchema)) },
					description: '服务端按当前单价扣减库存，金额以分返回。相同会员用同一请求标识重复提交相同明细只创建一个订单。',
					responses: {
						200: response('已存在的订单', reference('Order')), 201: response('新订单', reference('Order')),
						...bodyErrors, ...missing, 409: failure('商品已停用、库存不足或请求标识对应其他明细')
					}
				}
			};
		}
		if (table.workflow) {
			const entry = complete({ ...generated, member: text, organization: text, role: text, action: text, from: text, to: text });
			entry.properties.changes = {
				type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
				description: '本次操作变更且当前可读的字段值，不含关联编号。没有可展示的变更时省略。'
			};
			schemas.HistoryEntry = entry;
			const transitionId = { type: 'string', enum: table.workflow.transitions.map(step => step.id) };
			const requestBody = transitionBody(table);
			if (table.workflow.transitions.some(step => step.assignment)) {
				const handler = complete({ step: text, name: { type: ['string', 'null'] }, mine: { type: 'boolean' } });
				paths[path + '/{id}/assignment'] = {
					parameters: [idParameter],
					get: { ...operation('assignment', '查看领单人'), responses: { 200: response('领单信息', { anyOf: [handler, { type: 'null' }] }), ...readErrors, ...missing } },
					post: { ...operation('assign', '领单或转交'), requestBody: { required: true, ...json(complete({
						step: text, previous: { type: ['string', 'null'] }, name: { type: 'string', description: '留空领取，填写同组织同角色成员名称指派或转交' }
					})) }, responses: { 200: response('当前办理人', handler), ...bodyErrors, ...missing } }
				};
			}
			paths[path + '/{id}/actions'] = {
				parameters: [idParameter],
				get: {
					...operation('actions', '查看当前可办理操作 · '),
					description: '按记录状态、成员角色、数据范围及操作指定的处理人范围筛选。',
					responses: {
						200: response('当前成员可以执行的流转操作标识', { type: 'array', items: transitionId, uniqueItems: true }),
						...readErrors, ...missing
					}
				}
			};
			paths[path + '/{id}/history'] = {
				parameters: [idParameter],
				get: {
					...operation('history', '查看流转历史 · '), description: '仅允许已登录且可读取该记录和流程状态的成员查看。',
					responses: {
						200: response('最近的操作排在最前', { type: 'array', items: reference('HistoryEntry') }),
						...readErrors, ...missing
					}
				}
			};
			paths[path + '/{id}/transitions/{transitionId}'] = {
				parameters: [idParameter, {
					in: 'path', name: 'transitionId', required: true, description: '从当前记录的 actions 接口返回值中选择',
					schema: transitionId
				}],
				post: {
					...operation('transition', '流转'), description: '服务端复核角色、处理人范围及状态，同一事务内更新字段、流转并写入历史。已停用的记录不能流转。',
					...(requestBody && { requestBody }),
					responses: {
						200: response('流转后的记录，待办移出队列时只返回标识', table.workflow.transitions.some(step => step.assignment)
							? { anyOf: [row, complete({ id: positiveInteger })] } : row), ...bodyErrors, ...missing,
						409: failure('记录已停用、流程版本或状态已变更、唯一字段冲突或违反关联规则')
					}
				}
			};
		}
	}
	return {
		openapi: '3.1.0', info: { title: app.name, version: String(app.version) },
		tags: app.tables.map(table => ({ name: table.id, description: table.name })),
		...(app.access && { security: [memberToken] }),
		paths, components: {
			schemas,
			...(app.access && { securitySchemes: {
				bearerAuth: { type: 'http', scheme: 'bearer', description: '由部署管理员在服务端签发的成员令牌' },
				...(app.tables.some(table => table.catalog) && {
					paymentToken: { type: 'http', scheme: 'bearer', description: '独立的服务端收款回调凭据，不能用成员令牌替代' }
				})
			} })
		}
	};
}
