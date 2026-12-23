/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { synchronize, syncRuns } from './sync.mjs';
import { authenticate, authorize, authorizePayment, authorizeStore, authorizeWorkflow, issueMember, revokeMember, visibleForms, visibleSchema } from './access.mjs';
import { actions, assignment, aggregate, count, detail, favorites, fulfillOrder, history, list, migrate, migrationPlan, orders, placeOrder, RequestError, schemaSql, setFavorite, transition, validationChain, write } from './database.mjs';
import { decidePublication, versions } from './publication.mjs';

const orderPath = /^\/api\/(?<tableId>[^/]+)\/orders\/(?<orderId>[1-9]\d*)\/(?<operation>payment|fulfill)$/;
const root = import.meta.dirname;
const directory = process.env.DATA_DIR ?? join(root, 'data');
const filename = join(directory, 'app.sqlite');
const assetTypes = new Map([
	['/index.html', 'text/html'], ['/app.js', 'text/javascript'], ['/app.css', 'text/css']
]);

/** Keep user code outside schema inspection, upgrades and member administration. */
export async function loadValidation(application) {
	const { validate } = await import('./custom/validate.mjs');
	const { rules } = await import('./custom/business.mts');
	return validationChain(validate, rules, application);
}

const recordPath = /^\/api\/(?<tableId>[^/]+)(?:\/(?<query>count|export|aggregate)|\/(?<store>orders|favorites)|\/(?<recordId>[1-9]\d*)(?:\/(?<action>assignment|enable|disable|history|actions|versions|transitions\/(?<transitionId>[a-zA-Z0-9_-]+)))?)?$/;

function send(response, status, data) {
	response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data));
}

async function readRecord(request, optional = false) {
	if (optional && !request.headers['content-type'] && !request.headers['transfer-encoding'] && !Number(request.headers['content-length'])) { return {}; }
	if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
		throw new RequestError(415, '请提交 JSON 数据');
	}
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > 1024 * 1024) {
			throw new RequestError(413, '请求内容超过 1 MiB');
		}
		chunks.push(chunk);
	}
	if (optional && !size) { return {}; }
	let value;
	try {
		value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
	} catch {
		throw new RequestError(400, 'JSON 格式错误');
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new RequestError(400, '请提交一条记录');
	}
	return value;
}

/** $ is outside the field identifier alphabet. A projection cannot shadow an ordinary filter. */
function projection(search) {
	if (!search.has('$select')) { return; }
	const fields = search.get('$select').split(',');
	if (search.getAll('$select').length !== 1 || fields.includes('') || new Set(fields).size !== fields.length) {
		throw new RequestError(400, '请指定一次要查询的字段，字段不能为空或重复');
	}
	search.delete('$select');
	return fields;
}

async function route(request, response, { application, database, validate, version, assets, forms }) {
	const { pathname, searchParams } = new URL(request.url, 'http://localhost');
	const method = request.method;
	if (method === 'GET' && pathname === '/health') {
		return send(response, 200, { ok: true, version });
	}
	// Never map arbitrary paths into the application root: it also contains data and user code.
	const asset = pathname === '/' ? '/index.html' : pathname;
	if (method === 'GET' && assets.has(asset)) {
		response.writeHead(200, { 'Content-Type': assetTypes.get(asset) + '; charset=utf-8' }).end(assets.get(asset));
		return;
	}
	const origin = request.headers.origin;
	if (method !== 'GET' && origin && origin !== 'http://' + request.headers.host && origin !== 'https://' + request.headers.host) {
		throw new RequestError(403, '不允许跨站写入');
	}
	const order = orderPath.exec(pathname)?.groups;
	if (order) {
		const catalog = application.tables.find(item => item.id === order.tableId && item.catalog);
		if (!catalog) { throw new RequestError(404, '接口不存在'); }
		if (method !== 'POST') { throw new RequestError(405, '此接口仅接收 POST 请求'); }
		const id = Number(order.orderId);
		if (!Number.isSafeInteger(id)) { throw new RequestError(400, '订单编号无效'); }
		if (order.operation === 'payment') {
			authorizePayment(request.headers.authorization);
			const data = await readRecord(request);
			if ('action' in data) { throw new RequestError(400, '收款回调只允许流水号和金额'); }
			return send(response, 200, fulfillOrder(database, catalog, id, { ...data, action: 'pay' }, validate, { channel: 'callback' }));
		}
		const staff = authenticate(database, application, request.headers.authorization);
		if (authorizeStore(staff, catalog, 'orders') !== 'all') { throw new RequestError(403, '需要查看全部订单权限'); }
		authorize(staff, catalog, 'fulfill');
		return send(response, 200, fulfillOrder(database, catalog, id, await readRecord(request), validate, { channel: 'staff', staff }));
	}
	const session = authenticate(database, application, request.headers.authorization);
	if (method === 'GET' && pathname === '/auth/session') {
		const { required, guest, member, grants } = session;
		return send(response, 200, { required, guest, member, grants });
	}
	if (method === 'GET' && pathname === '/api/schema') {
		return send(response, 200, visibleSchema(application, session));
	}
	if (method === 'GET' && pathname === '/forms.json') {
		return send(response, 200, visibleForms(forms, session, application));
	}
	authorize(session);
	const sync = /^\/api\/(?<tableId>[^/]+)\/sync$/.exec(pathname)?.groups;
	if (sync) {
		const target = application.tables.find(item => item.id === sync.tableId);
		if (!target?.sources) { throw new RequestError(404, '接口不存在'); }
		if (method === 'GET') { return send(response, 200, syncRuns(database, target, session)); }
		if (method === 'POST') {
			return send(response, 200, synchronize(database, application, target, session, await readRecord(request), validate));
		}
		throw new RequestError(405, '此接口不支持该操作');
	}
	const match = recordPath.exec(pathname)?.groups;
	const table = match && application.tables.find(table => table.id === match.tableId);
	if (!table || (match.store && !table.catalog)) {
		throw new RequestError(404, '接口不存在');
	}
	const id = match.recordId && Number(match.recordId);
	if (id !== undefined && !Number.isSafeInteger(id)) {
		throw new RequestError(400, '记录标识无效');
	}
	if (method === 'GET' && match.store === 'favorites') {
		authorizeStore(session, table, 'favorites');
		return send(response, 200, favorites(database, table, session));
	}
	if (method === 'GET' && match.store === 'orders') {
		const scope = authorizeStore(session, table, 'orders');
		return send(response, 200, orders(database, table, session, scope));
	}
	if (method === 'GET' && !match.action) {
		authorize(session, table, match.query === 'export' ? 'export' : 'view');
		if (table.publication && searchParams.has('$live')) {
			if (searchParams.get('$live') !== '1') { throw new RequestError(400, '公开版本参数须为 1'); }
			session.live = true;
			searchParams.delete('$live');
		}
		if (match.query === 'count') {
			return send(response, 200, { count: count(database, table, searchParams, session) });
		}
		if (match.query === 'aggregate') {
			return send(response, 200, aggregate(database, table, searchParams, session));
		}
		if (session?.grants?.some(grant => grant.pageId === 'table:' + table.id && grant.summaryOnly)) {
			throw new RequestError(403, '仅允许查看汇总数据');
		}
		const fields = projection(searchParams);
		return send(response, 200, id ? detail(database, table, id, session, fields) : list(database, table, searchParams, session, fields));
	}
	if (match.query) { throw new RequestError(405, '此接口不支持该操作'); }
	if (match.action === 'versions' && table.publication) {
		authorize(session, table, 'view');
		if (method === 'GET') {
			const version = searchParams.has('version') ? Number(searchParams.get('version')) : undefined;
			if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) { throw new RequestError(400, '无效的版本号'); }
			return send(response, 200, versions(database, table, id, session, version));
		}
		if (method === 'POST') {
			return send(response, 200, decidePublication(database, table, id, session, await readRecord(request)));
		}
	}
	if (match.action === 'assignment' && table.workflow && (method === 'GET' || method === 'POST')) {
		authorizeWorkflow(session, table);
		return send(response, 200, assignment(database, table, id, session, method === 'POST' ? await readRecord(request) : undefined));
	}
	if (method === 'GET' && match.action === 'actions' && table.workflow) {
		authorizeWorkflow(session, table);
		return send(response, 200, actions(database, table, id, session));
	}
	if (method === 'GET' && match.action === 'history' && table.workflow) {
		authorizeWorkflow(session, table);
		return send(response, 200, history(database, table, id, session));
	}
	if (method === 'POST' && match.store === 'favorites') {
		authorizeStore(session, table, 'favorites');
		return send(response, 200, setFavorite(database, table, session, await readRecord(request)));
	}
	if (method === 'POST' && match.store === 'orders') {
		authorizeStore(session, table, 'place');
		const result = placeOrder(database, table, session, await readRecord(request), validate);
		return send(response, result.created ? 201 : 200, result.order);
	}
	if (method === 'POST' && !id) {
		authorize(session, table, 'create');
		return send(response, 201, write(database, application, table, 'create', id, await readRecord(request), validate, session));
	}
	if (method === 'PATCH' && id && !match.action) {
		authorize(session, table, 'update');
		return send(response, 200, write(database, application, table, 'update', id, await readRecord(request), validate, session));
	}
	if (method === 'POST' && (match.action === 'disable' || match.action === 'enable') && table.activeFieldId) {
		authorize(session, table, match.action);
		return send(response, 200, write(database, application, table, match.action, id, { [table.activeFieldId]: match.action === 'enable' }, validate, session));
	}
	if (method === 'POST' && match.transitionId && table.workflow) {
		const step = authorizeWorkflow(session, table, match.transitionId);
		const data = await readRecord(request, true);
		if (Object.keys(data).some(key => key !== 'fields') || ('fields' in data &&
			(!data.fields || typeof data.fields !== 'object' || Array.isArray(data.fields)))) {
			throw new RequestError(400, '流转操作仅接收 fields 字段对象');
		}
		return send(response, 200, transition(database, application, table, id, step, session, validate, data.fields));
	}
	throw new RequestError(405, '此接口不支持该操作');
}

/** Keep the HTTP boundary independent from the process and socket lifecycle. */
export function createHandler(context) {
	return async (request, response) => {
		response.setHeader('Cache-Control', 'no-store');
		response.setHeader('X-Content-Type-Options', 'nosniff');
		try {
			await route(request, response, context);
		} catch (error) {
			if (error instanceof RequestError) {
				send(response, error.status, { error: error.message });
			} else {
				console.error(error);
				send(response, 500, { error: '服务执行失败，请检查服务日志' });
			}
		}
	};
}

function serve(application, database, validate) {
	// Generation can replace the output folder while this preview is open. Pin assets to its API version.
	const assets = new Map([...assetTypes.keys()].map(name => [name, readFileSync(join(root, 'public', name))]));
	const forms = JSON.parse(readFileSync(join(root, 'public', 'forms.json'), 'utf8'));
	const host = process.env.HOST ?? '127.0.0.1';
	const port = Number(process.env.PORT ?? 3000);
	const version = process.env.VERSION ?? readFileSync(join(root, 'version.txt'), 'utf8').trim();
	const control = process.env.WIGGLY_CONTROL_FILE;
	const server = createServer(createHandler({ application, database, validate, version, assets, forms }));
	function shutdown() {
		if (!server.listening) {
			return;
		}
		server.close(() => {
			database.close();
			// Deleting the control file acknowledges that it is now safe to back up app.sqlite.
			if (control) {
				unwatchFile(control);
				unlinkSync(control);
			}
		});
	}
	server.listen(port, host, () => {
		const port = server.address().port;
		const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
		const status = { url, port, version };
		if (control) {
			writeFileSync(control, JSON.stringify({ ...status, pid: process.pid }), { flag: 'wx', mode: 0o600 });
			watchFile(control, { persistent: false, interval: 100 }, current => {
				if (current.nlink && readFileSync(control, 'utf8') === 'stop') {
					shutdown();
				}
			});
		}
		process.once('SIGTERM', shutdown);
		process.once('SIGINT', shutdown);
		console.log(JSON.stringify(status));
	});
}

/** Planning never creates a data directory or evaluates a project's handwritten code. */
async function main() {
	const application = JSON.parse(readFileSync(join(root, 'application.json'), 'utf8'));
	switch (process.argv[2]) {
		case '--schema':
			process.stdout.write(schemaSql(application));
			break;
		case '--plan': {
			using database = existsSync(filename) ? new DatabaseSync(filename, { readOnly: true }) : undefined;
			console.log(JSON.stringify(migrationPlan(database, application)));
			break;
		}
		case '--member':
		case '--revoke': {
			if (!application.access) {
				throw new Error('请先在设计工作台启用访问权限');
			}
			const issue = process.argv[2] === '--member';
			if (process.argv.length !== (issue ? 6 : 4)) {
				throw new Error('请使用 --member <成员名> <组织ID> <角色ID> 或 --revoke <成员名>');
			}
			if (!existsSync(filename)) {
				throw new Error('请确认 DATA_DIR 指向已初始化的数据库目录，新应用先执行 --migrate');
			}
			using database = new DatabaseSync(filename, { timeout: 5000 });
			if (issue) {
				console.log(issueMember(database, application.access, process.argv[3], process.argv[4], process.argv[5]));
			} else {
				revokeMember(database, process.argv[3]);
			}
			break;
		}
		case '--upgrade-from':
		case '--migrate': {
			mkdirSync(directory, { recursive: true, mode: 0o700 });
			if (process.argv[2] === '--upgrade-from') {
				// Include committed WAL pages. A plain copy of app.sqlite can silently lose these rows.
				using previous = new DatabaseSync(process.argv[3], { readOnly: true });
				writeFileSync(filename, '', { flag: 'wx', mode: 0o600 });
				await backup(previous, filename);
			}
			using database = new DatabaseSync(filename, { timeout: 5000 });
			migrate(database, application);
			break;
		}
		case undefined: {
			const validate = await loadValidation(application);
			mkdirSync(directory, { recursive: true, mode: 0o700 });
			const database = new DatabaseSync(filename, { timeout: 5000 });
			migrate(database, application);
			serve(application, database, validate);
			break;
		}
		default:
			throw new Error('可用命令为 --schema、--plan、--migrate、--upgrade-from、--member 或 --revoke');
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
	await main();
}
