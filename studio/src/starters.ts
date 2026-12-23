/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Grant, Role } from './access';
import { customerApp, defaultPage, tablePageId, validateApplication, type Application, type Table } from './application';
import { collectionBlock, group, picture, section, sitePage, text } from './site';

/** Two independent file feeds reconcile the same customer by business code, never by row position. */
export function dataHub(): Application {
	const [customers] = customerApp().tables;
	customers.sources = [
		{
			id: 'branches', name: '门店名单', format: 'csv', key: 'code',
			mappings: [{ column: '编号', field: 'code' }, { column: '名称', field: 'name' }, { column: '电话', field: 'phone' }]
		},
		{
			id: 'online', name: '线上客户', format: 'json', key: 'code',
			mappings: [{ column: 'customerNo', field: 'code' }, { column: 'company', field: 'name' }, { column: 'mobile', field: 'phone' }]
		}
	];
	const pageId = tablePageId(customers.id);
	const writer: Role = { id: crypto.randomUUID(), name: '数据专员', grants: [
		{ pageId, actions: ['view', 'open', 'create', 'update'], scope: 'organization' }
	] };
	const viewer: Role = { id: crypto.randomUUID(), name: '业务查询', grants: [
		{ pageId, actions: ['view', 'open'], scope: 'organization', readFields: ['code', 'name'] }
	] };
	return validateApplication({
		version: 1, name: '客户数据同步', tables: [customers], rules: [], pages: [defaultPage(customers)],
		access: { roles: [writer, viewer], organizations: [
			{ id: crypto.randomUUID(), name: '总部', roleIds: [writer.id, viewer.id] }
		] }
	});
}

/** A collection inside an existing section shares its horizontal margins. */
function insetCollection(view: Parameters<typeof collectionBlock>[0], table: Table, groupId?: string, fieldIds?: string[]) {
	const block = collectionBlock(view, table, groupId, fieldIds);
	block.id += '-' + table.id;
	block.title = table.name + ' · ' + block.title;
	delete block.props!.className;
	block.style = view === 'metric' ? { flex: '1 1 0', minWidth: 0 } : {};
	return block;
}

/** Editors own the working copy. Readers see the last approved, effective revision. */
export function contentStudio(): Application {
	const articles: Table = {
		id: 'articles', name: '文章', x: 48, y: 48,
		fields: [
			{ id: 'title', label: '标题', type: 'text', required: true, unique: false },
			{ id: 'category', label: '栏目', type: 'text', required: true, unique: false },
			{ id: 'author', label: '署名', type: 'text', required: true, unique: false },
			{ id: 'summary', label: '摘要', type: 'text', required: false, unique: false },
			{ id: 'body', label: '正文', type: 'text', multiline: true, required: true, unique: false }
		]
	};
	const home = sitePage('journal', '首页', [
		group('masthead', '刊物封面', [
			group('intro', '刊物介绍', [
				text('label', '刊物标识', 'SHANLAN   /   山野手记', { fontSize: 12, color: '#b6cfc0', letterSpacing: '0.16em' }),
				text('headline', '主标题', '走进山野，读懂一方水土', {
					fontFamily: '"Songti SC", "Noto Serif CJK SC", serif', fontWeight: 600,
					fontSize: 'clamp(26px, 3vw, 48px)', lineHeight: 1.4, color: '#fff8dd'
				}, 'h1'),
				text('lead', '简介', '走访林间小径、河岸和村落，记录人与自然相处的故事。', { fontSize: 15, color: '#e4ede2' })
			], { flex: '5 1 0', justifyContent: 'center', padding: 'clamp(24px, 5vw, 72px)' }),
			picture('trees', '阳光照进林间小路', 'forest', { flex: '4 1 0', aspectRatio: '16 / 9', minHeight: 220 })
		], { gap: 0, backgroundColor: '#183f39' }, true),
		section('recent', '近期文章', [
			text('heading', '区块标题', '近期文章', { fontSize: 24, fontWeight: 600, color: '#183f39' }, 'h2'),
			insetCollection('cards', articles, undefined, ['title', 'category', 'author', 'summary', 'createdAt'])
		])
	]);
	const readHome: Grant = { pageId: home.meta.id, actions: ['view'] };
	const pageId = tablePageId(articles.id);
	const reader: Role = { id: crypto.randomUUID(), name: '读者', grants: [readHome, { pageId, actions: ['view'], readFields: articles.fields.map(field => field.id) }] };
	const editor: Role = { id: crypto.randomUUID(), name: '编辑', grants: [readHome, { pageId, scope: 'own', actions: ['view', 'open', 'create', 'update'] }] };
	const reviewer: Role = { id: crypto.randomUUID(), name: '审核人', grants: [readHome, { pageId, scope: 'organization', actions: ['view', 'open'] }] };
	articles.publication = { authorRoleId: editor.id, reviewerRoleId: reviewer.id };
	articles.form = { lookups: [], success: { action: 'detail', message: '草稿已保存，可在详情中提交审核' } };
	return validateApplication({
		version: 1, name: '山岚刊物', tables: [articles], rules: [],
		pages: [{
			...defaultPage(articles), title: '文章列表', display: '{{title}}', columns: ['category', 'author', 'summary', 'createdAt'],
			filters: ['category', 'author']
		}],
		site: { pages: [home], accent: '#246050', footer: '山岚刊物  /  自然 · 人文 · 行走' },
		access: {
			publicRoleId: reader.id, roles: [reader, editor, reviewer],
			organizations: [{ id: crypto.randomUUID(), name: '编辑部', roleIds: [editor.id, reviewer.id] }]
		}
	});
}

/** The dashboard counts records, including inactive customers. Order stages are editable field values. */
export function salesBoard(): Application {
	const crm = customerApp();
	const customers = crm.tables.find(table => table.id === 'customers')!;
	const orders: Table = {
		id: 'orders', name: '订单', x: 394, y: 114,
		fields: [
			{ id: 'code', label: '订单编号', type: 'text', required: true, unique: true },
			{ id: 'customerId', label: '客户', type: 'reference', reference: customers.id, required: true, unique: false },
			{ id: 'stage', label: '订单阶段', type: 'text', required: true, unique: false },
			{ id: 'amount', label: '金额（元）', type: 'number', required: true, unique: false },
			{ id: 'owner', label: '负责人', type: 'text', required: true, unique: false },
			{ id: 'due', label: '预计交付', type: 'datetime', required: false, unique: false }
		]
	};
	const progress = insetCollection('chart', orders, 'stage');
	Object.assign(progress.props!, { 'data-operation': 'sum', 'data-measure': 'amount', 'data-drill': 'owner' });
	const dashboard = sitePage('overview', '销售总览', [
		section('overview', '销售总览', [
			text('headline', '主标题', '销售总览', { fontSize: 30, fontWeight: 600, color: '#192d4e' }, 'h1'),
			group('totals', '记录总数', [insetCollection('metric', customers), insetCollection('metric', orders)], { gap: 16 }, true),
			text('heading', '区块标题', '订单进度', { fontSize: 22, fontWeight: 600, color: '#192d4e' }, 'h2'),
			progress
		])
	]);
	const home: Grant = { pageId: dashboard.meta.id, actions: ['view'] };
	const customerPage = tablePageId(customers.id);
	const orderPage = tablePageId(orders.id);
	const viewer: Role = {
		id: crypto.randomUUID(), name: '观察员', grants: [home, { pageId: customerPage, scope: 'subtree', actions: ['view'] }, { pageId: orderPage, scope: 'subtree', actions: ['view'] }]
	};
	const seller: Role = {
		id: crypto.randomUUID(), name: '销售专员',
		grants: [
			home,
			{ pageId: customerPage, scope: 'organization', actions: ['view', 'open', 'export', 'create', 'update', 'disable'] },
			{ pageId: orderPage, scope: 'organization', actions: ['view', 'open', 'create', 'update'] }
		]
	};
	return validateApplication({
		version: 1, name: '销售看板', tables: [customers, orders],
		pages: [
			crm.pages.find(page => page.tableId === customers.id),
			{
				...defaultPage(orders), display: '{{code}}', columns: ['customerId', 'stage', 'amount', 'owner', 'due'],
				filters: ['customerId', 'stage', 'owner']
			}
		],
		rules: [{
			id: 'activeCustomer', tableId: orders.id, referenceId: 'customerId', activeFieldId: customers.activeFieldId,
			message: '客户已停用，不能关联新订单', enabled: true
		}],
		site: { pages: [dashboard], accent: '#315eaa', footer: '销售看板  /  按当前权限统计，含已停用客户' },
		access: {
			roles: [viewer, seller],
			organizations: [{ id: crypto.randomUUID(), name: '销售部', roleIds: [viewer.id, seller.id] }]
		}
	});
}

/** Approvals use role-bound transitions. The reviewer can decide a request without permission to edit it. */
export function expenseApproval(): Application {
	const pageId = tablePageId('expenses');
	const applicant: Role = {
		id: crypto.randomUUID(), name: '申请人', grants: [{ pageId, scope: 'own', actions: ['view', 'open', 'create', 'update'] }]
	};
	const reviewer: Role = {
		id: crypto.randomUUID(), name: '负责人', grants: [{ pageId, scope: 'organization', actions: ['view', 'open'] }]
	};
	const expenses: Table = {
		id: 'expenses', name: '费用报销', x: 48, y: 48,
		fields: [
			{ id: 'applicant', label: '申请人', type: 'text', required: true, unique: false },
			{ id: 'purpose', label: '报销事由', type: 'text', required: true, unique: false },
			{ id: 'amount', label: '金额（元）', type: 'number', required: true, unique: false },
			{ id: 'notes', label: '费用说明', type: 'text', multiline: true, required: false, unique: false },
			{ id: 'status', label: '审批状态', type: 'text', required: false, unique: false }
		],
		workflow: {
			fieldId: 'status', initial: '草稿',
			transitions: [
				{ id: 'submit', name: '提交审批', from: '草稿', to: '待审批', roleId: applicant.id },
				{ id: 'approve', name: '通过', from: '待审批', to: '已通过', roleId: reviewer.id },
				{ id: 'return', name: '退回', from: '待审批', to: '草稿', roleId: reviewer.id }
			]
		}
	};
	return validateApplication({
		version: 1, name: '报销审批', tables: [expenses], rules: [],
		pages: [{
			...defaultPage(expenses), title: '报销单', display: '{{purpose}}', columns: ['applicant', 'amount', 'status', 'createdAt'],
			filters: ['status', 'applicant']
		}],
		access: {
			roles: [applicant, reviewer],
			organizations: [{ id: crypto.randomUUID(), name: '公司', roleIds: [applicant.id, reviewer.id] }]
		}
	});
}

/** The new-table dialog and store starter share the exact inventory and currency bindings. */
export function productTable(id: string, name: string, x: number, y: number): Table {
	return {
		id, name, x, y,
		fields: [
			{ id: 'name', label: '商品名称', type: 'text', required: true, unique: false },
			{ id: 'price', label: '单价（元）', type: 'number', required: true, unique: false },
			{ id: 'stock', label: '库存', type: 'number', required: true, unique: false }
		],
		catalog: { nameField: 'name', priceField: 'price', stockField: 'stock' }
	};
}

/** The public catalog and staff editor share one product table. Checkout and order visibility are separate member permissions. */
export function storefront(): Application {
	const products = productTable('products', '商品', 48, 48);
	products.sampleNames = ['搪瓷咖啡杯', '不锈钢保温壶', '暖光营灯'];
	products.fields.push(
		{ id: 'category', label: '品类', type: 'text', required: false, unique: false },
		{ id: 'description', label: '简介', type: 'text', multiline: true, required: false, unique: false },
		{ id: 'cost', label: '进价（元）', type: 'number', required: false, unique: false },
		{ id: 'active', label: '启用', type: 'boolean', required: true, unique: false }
	);
	products.activeFieldId = 'active';
	const home = sitePage('store', '小店首页', [
		section('storefront', '野里小店', [
			group('cover', '商店封面', [
				group('story', '品牌介绍', [
					text('eyebrow', '品牌标识', 'YELI   /   山野用品', { fontSize: 12, color: '#994220', fontWeight: 600, letterSpacing: '0.16em' }),
					text('headline', '主标题', '带上好物，走进山野', {
						color: '#214b3f', fontSize: 'clamp(26px, 3vw, 46px)', lineHeight: 1.3,
						fontFamily: '"Songti SC", "Noto Serif CJK SC", serif', fontWeight: 600
					}, 'h1'),
					text('intro', '简介', '从清晨一杯热咖啡，到暮色里的一盏灯。', { fontSize: 15, color: '#435c50' })
				], { flex: '5 1 0', padding: 'clamp(24px, 4vw, 56px)', justifyContent: 'center' }),
				picture('gear', '保温壶、营灯和搪瓷杯', 'camp', { flex: '4 1 0', minHeight: 220 })
			], { gap: 0, borderRadius: 12, overflow: 'hidden', backgroundColor: '#f5efe4' }, true),
			text('heading', '区块标题', '山野好物', { fontSize: 22, fontWeight: 600, color: '#214b3f' }, 'h2'),
			insetCollection('shop', products, undefined, ['name', 'category', 'description', 'price', 'stock'])
		])
	]);
	const saved = insetCollection('shop', products);
	saved.props!['data-favorites'] = true;
	saved.props!['data-columns'] = 2;
	const favorites = sitePage('favorites', '我的收藏', [
		section('saved', '收藏商品', [
			text('heading', '区块标题', '我的收藏', { fontSize: 24, fontWeight: 600, color: '#214b3f' }, 'h1'),
			saved
		])
	]);
	const readHome: Grant = { pageId: home.meta.id, actions: ['view'] };
	const pageId = tablePageId(products.id);
	const catalogFields = ['name', 'price', 'stock', 'category', 'description', 'active'];
	const visitor: Role = { id: crypto.randomUUID(), name: '访客', grants: [readHome, { pageId, actions: ['view'], readFields: [...catalogFields] }] };
	const member: Role = {
		id: crypto.randomUUID(), name: '会员',
		grants: [readHome, { pageId, actions: ['view', 'order'], readFields: [...catalogFields] }, { pageId: favorites.meta.id, actions: ['view'] }]
	};
	const staff: Role = {
		id: crypto.randomUUID(), name: '店员',
		grants: [readHome, { pageId, actions: ['view', 'open', 'export', 'create', 'update', 'disable', 'manageOrders', 'fulfill'] }]
	};
	return validateApplication({
		version: 1, name: '野里小店', tables: [products], rules: [],
		pages: [{
			...defaultPage(products), title: '商品列表', display: '{{name}}', columns: ['category', 'description', 'price', 'cost', 'stock', 'active'],
			filters: ['category', 'active']
		}],
		site: { pages: [home, favorites], accent: '#285943', footer: '野里小店   /   山野用品' },
		access: {
			publicRoleId: visitor.id, roles: [visitor, member, staff],
			organizations: [
				{ id: crypto.randomUUID(), name: '会员中心', roleIds: [member.id] },
				{ id: crypto.randomUUID(), name: '门店', roleIds: [staff.id] }
			]
		}
	});
}

/** The directory is maintained per organization. A typed staff number is never used for authorization. */
export function venueBooking(): Application {
	const employees: Table = {
		id: 'employees', name: '员工名册', x: 432, y: 48,
		fields: [
			{ id: 'staffNo', label: '工号', type: 'text', required: true, unique: true },
			{ id: 'department', label: '部门', type: 'text', required: true, unique: false },
			{ id: 'limit', label: '预约人数上限', type: 'number', required: true, unique: false }
		]
	};
	const pageId = tablePageId('bookings');
	const directory = tablePageId(employees.id);
	const staff: Role = {
		id: crypto.randomUUID(), name: '申请人', grants: [
			{ pageId, scope: 'own', actions: ['view', 'open', 'create', 'update'], writeFields: ['staffNo', 'purpose', 'people', 'startsAt'] },
			{ pageId: directory, scope: 'organization', actions: ['view'], readFields: ['staffNo', 'department', 'limit'] }
		]
	};
	const manager: Role = {
		id: crypto.randomUUID(), name: '主管',
		grants: [{ pageId, scope: 'organization', actions: ['view', 'open'], writeFields: ['reason'] }]
	};
	const admin: Role = {
		id: crypto.randomUUID(), name: '行政', grants: [
			{ pageId, scope: 'organization', actions: ['view', 'open'], writeFields: ['room'] },
			{ pageId: directory, scope: 'organization', actions: ['view', 'open', 'create', 'update'] }
		]
	};
	const bookings: Table = {
		id: 'bookings', name: '场地申请', x: 48, y: 48,
		fields: [
			{ id: 'staffNo', label: '工号', type: 'text', required: true, unique: false },
			{ id: 'department', label: '部门', type: 'text', required: true, unique: false },
			{ id: 'purpose', label: '活动名称', type: 'text', required: true, unique: false },
			{ id: 'people', label: '参加人数', type: 'number', required: true, unique: false },
			{ id: 'startsAt', label: '预约时间', type: 'datetime', required: true, unique: false },
			{ id: 'reason', label: '退回原因', type: 'text', multiline: true, required: false, unique: false },
			{ id: 'room', label: '分配场地', type: 'text', required: false, unique: false },
			{ id: 'status', label: '办理状态', type: 'text', required: false, unique: false }
		],
		form: {
			lookups: [{
				field: 'staffNo', tableId: employees.id, match: 'staffNo',
				assign: [{ source: 'department', target: 'department' }],
				checks: [{ field: 'people', operator: 'lte', source: 'limit', message: '参加人数超出员工名册中的预约上限' }]
			}],
			success: { action: 'detail', message: '已保存申请，可在详情中提交审批' }
		},
		workflow: {
			fieldId: 'status', initial: '草稿', nodeOnly: ['reason', 'room'],
			transitions: [
				{ id: 'submit', name: '提交审批', from: '草稿', to: '待审批', roleId: staff.id, handler: 'owner' },
				{ id: 'return', name: '退回', from: '待审批', to: '待调整', roleId: manager.id, handler: 'organization',
					fields: ['reason'], required: ['reason'] },
				{ id: 'resubmit', name: '调整时间并重提', from: '待调整', to: '待审批', roleId: staff.id, handler: 'owner',
					fields: ['startsAt'], required: ['startsAt'] },
				{ id: 'approve', name: '通过', from: '待审批', to: '待分配', roleId: manager.id, handler: 'organization' },
				{ id: 'assign', name: '分配场地', from: '待分配', to: '已分配', roleId: admin.id, handler: 'organization',
					fields: ['room'], required: ['room'] }
			]
		}
	};
	const roles = [staff, manager, admin];
	return validateApplication({
		version: 1, name: '场地申请', rules: [], tables: [bookings, employees],
		pages: [
			{ ...defaultPage(bookings), display: '{{purpose}}', columns: ['department', 'startsAt', 'people', 'status', 'room'], filters: ['status', 'department'] },
			defaultPage(employees)
		],
		access: { roles, organizations: ['总部', '分部'].map(name => ({ id: crypto.randomUUID(), name, roleIds: roles.map(role => role.id) })) }
	});
}
