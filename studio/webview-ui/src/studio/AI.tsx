/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { NativeSelect } from '../components/ui/native-select';
import { Textarea } from '../components/ui/textarea';
import { resolveScope, type DesignScope } from '../../../src/designScope';
import { pageCount, tablePageId, type Application, type Field } from '../../../src/application';
import type { DesignerNode } from '../../../src/pageModel';
import type { Proposal } from '../../../src/protocol';
import { actionLabels, scopeLabels } from './AccessPanel';
import { ActionButton, Dialog, Icon } from './controls';
import { types as fieldTypes } from './Model';
import { fieldFor, tableFor } from './RecordFields';

export type { Proposal };

export interface AIState {
	phase: 'editing' | 'generating' | 'cancelling' | 'applying';
	message?: string;
	error?: string;
}

export function InstructionDialog({ app, instruction, edit, state, scope, focus, selectScope, configure, submit, close }: {
	scope: DesignScope;
	focus?: DesignScope;
	selectScope: (target: DesignScope) => void;
	app: Application;
	instruction: string;
	edit: (text: string) => void;
	state: AIState;
	configure: () => void;
	submit: () => void;
	close: () => void;
}) {
	const generating = state.phase !== 'editing';
	const selected = scope.kind === 'selection';
	const key = (value: DesignScope) => value.kind === 'table' ? tablePageId(value.tableId)
		: value.kind === 'page' ? 'page:' + value.pageId : value.kind;
	const options: DesignScope[] = [
		...(focus?.kind === 'selection' ? [focus] : []),
		...(app.site?.pages ?? []).map(page => ({ kind: 'page' as const, pageId: page.meta.id })),
		...app.tables.map(table => ({ kind: 'table' as const, tableId: table.id })), { kind: 'application' }
	];
	return <Dialog title="AI 开发" confirm={generating ? '生成中…' : '生成方案'}
		disabled={generating || !instruction.trim()} onConfirm={submit} close={close}
		cancel={state.phase === 'cancelling' ? '正在取消…' : generating ? '取消生成' : '取消'}>
		<div className="row ai-context">
			<Icon name="circuit-board" /><strong>{app.name}</strong>
			<small>{app.tables.length} 张表 · {app.rules.length} 条规则 · {pageCount(app)} 个页面</small>
			<span className="grow" />
			<ActionButton icon="settings-gear" variant="ghost" disabled={generating} onClick={configure}>配置模型</ActionButton>
		</div>
		<label>编辑范围
			<NativeSelect aria-label="编辑范围" value={key(scope)} disabled={generating}
				onChange={event => selectScope(options[event.target.selectedIndex])}>
				{options.map(item => <option key={key(item)} value={key(item)}>
					{item.kind === 'page' ? (focus && 'pageId' in focus && focus.pageId === item.pageId ? '当前页' : '页面') + ' · ' +
						app.site!.pages.find(page => page.meta.id === item.pageId)!.meta.name : resolveScope(app, item).title}
				</option>)}
			</NativeSelect>
			<small>{selected ? '只改选中组件及子项。修改主组件会影响其他实例时，需改选整个应用。'
				: scope.kind === 'table' ? '包括这张表的字段、管理页、表单事件、流程操作和来源映射。'
				: scope.kind === 'page' ? '只改此页的内容、布局和交互。跨页联动或新建表时请选择整个应用。'
				: '可新建表和页面，或联动修改多个对象。角色、发布和审批授权须手动配置。'}</small>
		</label>
		<label className="ai-instruction">开发需求
			<Textarea autoFocus rows={6} required readOnly={generating} value={instruction} onChange={e => edit(e.target.value)}
				placeholder={selected ? '例如，把这张卡片的手机端间距改成 12 像素，保持桌面端不变。'
					: scope.kind === 'table' ? '例如，保存后打开详情，提示“已保存”，保留原有表单回填。'
					: pageCount(app)
					? '描述要修改的表、字段、页面或业务规则，以及希望保留的内容。'
					: '例如，创建一个建筑工作室网站，首页介绍服务，用按钮链接到作品、联系我们两个页面。'} />
		</label>
		<small>将向已配置的模型发送需求、范围内的设计结构、静态文案和相关表字段。请勿填写密钥或真实业务记录。</small>
		{generating && <p className="busy" role="status">{state.phase === 'cancelling' ? '正在停止生成…' : state.message ?? '正在请求模型…'}</p>}
		{state.error && <p className="error" role="alert">{state.error}</p>}
	</Dialog>;
}

type Property = string | string[];
interface Item {
	title: string;
	values: ReadonlyMap<string, Property>;
}

function fieldDescription(field: Field) {
	const kind = field.reference ? '关联 ' + field.reference : fieldTypes[field.type];
	return [field.label, kind, field.required ? '必填' : '可选', field.unique && '唯一', field.multiline && '多行'].filter(Boolean).join(' · ');
}

const settings: Record<string, string> = {
	'data-page': '页面跳转', 'data-field': '绑定字段', 'data-label': '显示标签', 'data-view': '数据视图',
	'data-detail': '查看详情', 'data-create': '新增表单', 'data-edit': '编辑表单', 'data-collection': '数据表',
	'data-group': '分组', 'data-operation': '统计方式', 'data-measure': '统计字段', 'data-drill': '下钻',
	'data-chart': '图表', 'data-columns': '列数', 'data-shop-action': '商品操作', 'data-favorites': '仅收藏',
	children: '文案', gap: '间距', padding: '内边距', fontSize: '字号', color: '文字颜色', backgroundColor: '背景色',
	flexDirection: '排列方向', '--card-columns': '每行列数'
};

/** One row per property keeps a mobile change distinct from the same desktop property. */
function describeLayer(item: DesignerNode, page: string, items: Map<string, Item>, parent: string) {
	const values = new Map<string, Property>([['所属图层', parent], ['图层名', item.title ?? item.id]]);
	for (const [name, value] of Object.entries(item.props ?? {})) {
		if (value !== undefined) { values.set(settings[name] ?? name, String(value)); }
	}
	if (item.shared) {
		values.set('共享组件', item.shared.name);
		if (item.shared.release) { values.set('组件版本', 'V' + item.shared.release.history.length); }
	}
	if (item.instanceOf) { values.set('关联主组件', item.instanceOf); }
	if (item.slot) { values.set('插槽', item.slot + (item.customSlot ? '（独立编辑）' : '')); }
	for (const [device, layout] of Object.entries({ 桌面: item.style, 平板: item.breakpoints?.tablet, 手机: item.breakpoints?.mobile })) {
		for (const [name, value] of Object.entries(layout ?? {})) {
			values.set(device + ' · ' + (settings[name] ?? name), value === null ? '清除' : String(value));
		}
	}
	if (item.children?.length) {
		values.set('子项顺序', item.children.map(child => (child.title ?? child.componentName) + ' (' + child.id + ')'));
	}
	items.set(page + '.' + item.id, { title: (item.title ?? item.componentName) + ' · ' + item.id, values });
	for (const child of item.children ?? []) { describeLayer(child, page, items, item.id); }
}

/** Match design objects by stable identifiers. Layout coordinates and transient editor state are not model operations. */
function describe(app: Application) {
	const items = new Map<string, Item>();
	const roleName = (id: string) => app.access!.roles.find(role => role.id === id)!.name;
	const application = new Map<string, Property>([['名称', app.name], ['访问控制', app.access ? '开启' : '关闭']]);
	if (app.site) {
		application.set('主题色', app.site.accent);
		application.set('页脚', app.site.footer);
		application.set('页面顺序', app.site.pages.map(page => page.meta.name + ' (' + page.meta.id + ')'));
		for (const [key, value] of Object.entries(app.site.header ?? {})) { application.set('共享页头 · ' + key, String(value)); }
	}
	if (app.access?.publicRoleId) { application.set('访客角色', roleName(app.access.publicRoleId)); }
	items.set('name', { title: '应用', values: application });
	for (const org of app.access?.organizations ?? []) {
		items.set('organization.' + org.id, { title: '组织 · ' + org.name, values: new Map<string, Property>([
			['名称', org.name], ['上级组织', org.parentId ? app.access!.organizations.find(parent => parent.id === org.parentId)!.name : '无'],
			['可用角色', org.roleIds.map(roleName)]
		]) });
	}
	for (const table of app.tables) {
		const values = new Map<string, Property>([['表名', table.name]]);
		for (const field of table.fields) {
			values.set(field.id, fieldDescription(field));
		}
		if (table.catalog) { values.set('商品 · 名称、售价、库存', [table.catalog.nameField, table.catalog.priceField, table.catalog.stockField].join('、')); }
		if (table.publication) {
			values.set('内容编辑', roleName(table.publication.authorRoleId));
			values.set('内容审核', roleName(table.publication.reviewerRoleId));
		}
		if (table.workflow) {
			values.set('状态字段', table.workflow.fieldId);
			values.set('初始状态', table.workflow.initial);
			values.set('流程专用字段', table.workflow.nodeOnly ?? []);
		}
		for (const source of table.sources ?? []) {
			values.set('文件来源 · ' + source.id, [source.name + ' · ' + source.format + ' · 匹配 ' + source.key,
				...source.mappings.map(pair => pair.column + ' → ' + pair.field)]);
		}
		for (const step of table.workflow?.transitions ?? []) {
			values.set('流程操作 · ' + step.id, [step.name + ' · ' + step.from + ' → ' + step.to,
				'处理角色 ' + roleName(step.roleId),
				'处理范围 ' + { role: '角色', organization: '本组织', owner: '发起人' }[step.handler ?? 'role'], '可填 ' + (step.fields?.join('、') || '无'), '必填 ' + (step.required?.join('、') || '无')]);
		}
		if (table.form?.success) {
			const { action, message } = table.form.success;
			values.set('保存后', { detail: '查看详情', close: '关闭', again: '继续新增' }[action] + (message ? ' · ' + message : ''));
		}
		table.form?.lookups.forEach((rule, index) => {
			values.set('查询 ' + (index + 1), [rule.field + ' → ' + rule.tableId + '.' + rule.match,
				...rule.assign.map(pair => pair.source + ' → ' + pair.target),
				...rule.checks.map(check => [check.field, check.operator, check.source, check.message].join(' '))]);
		});
		if (table.activeFieldId) { values.set('启用状态', table.activeFieldId); }
		items.set('table.' + table.id, { title: '数据表 · ' + table.name + '（' + table.id + '）', values });
	}
	for (const rule of app.rules) {
		items.set('rule.' + rule.id, { title: '写入规则 · ' + rule.id, values: new Map([
			['关联字段', rule.tableId + '.' + rule.referenceId],
			['检查字段', rule.activeFieldId],
			['状态', rule.enabled ? '启用' : '停用'],
			['拒绝提示', rule.message]
		]) });
	}
	for (const page of app.pages) {
		const table = tableFor(app, page.tableId);
		const fields = (ids: string[]) => ids.map(id => fieldFor(table, id).label + ' (' + id + ')');
		items.set('page.' + page.tableId, { title: '页面 · ' + page.title + '（' + page.tableId + '）', values: new Map<string, Property>([
			['页面标题', page.title], ['路径', page.path ?? tablePageId(table.id)],
			['表单', fields(page.fields)],
			['列表', fields(page.columns)],
			['筛选', fields(page.filters)],
			['显示表达式', page.display],
			['提交后刷新', page.refresh ? '是' : '否'],
			['错误提示', page.errorMode === 'toast' ? '弹出提示' : '页面内显示']
		]) });
	}
	for (const page of app.site?.pages ?? []) {
		const values = new Map<string, Property>([['页面名称', page.meta.name]]);
		values.set('路径', page.meta.path ?? page.meta.id);
		values.set('导航', page.meta.hideNavigation ? '隐藏' : '显示');
		values.set('页头', page.meta.header === 'hidden' ? '隐藏' : '共享');
		describeLayer(page.components[0], 'layer.' + page.meta.id, items, page.meta.id);
		items.set('site.' + page.meta.id, { title: '网站页面 · ' + page.meta.name, values });
	}
	for (const role of app.access?.roles ?? []) {
		const values = new Map<string, Property>([['角色名', role.name]]);
		for (const grant of role.grants) {
			const table = app.tables.find(item => tablePageId(item.id) === grant.pageId);
			const name = table?.name ?? app.site!.pages.find(item => item.meta.id === grant.pageId)!.meta.name;
			const target = name + ' (' + grant.pageId + ')';
			values.set(target + ' · 操作', grant.actions.map(action => actionLabels[action]));
			if (table) {
				const field = (id: string) => fieldFor(table, id).label + ' (' + id + ')';
				values.set(target + ' · 范围', scopeLabels[grant.scope ?? 'all']);
				values.set(target + ' · 读取', grant.readFields?.map(field) ?? '全部字段');
				values.set(target + ' · 写入', grant.writeFields?.map(field) ?? '按操作权限与可读字段');
			}
		}
		items.set('role.' + role.id, { title: '权限 · ' + role.name, values });
	}
	return items;
}

/** Show just the added and removed bindings unless the relative order also changed. */
function compare(from: Property | undefined, to: Property | undefined) {
	if (Array.isArray(from) && Array.isArray(to)) {
		const old = new Set(from);
		const next = new Set(to);
		const retained = from.filter(id => next.has(id));
		if (to.filter(id => old.has(id)).every((id, index) => id === retained[index])) {
			return {
				from: from.filter(id => !next.has(id)).join('、') || undefined,
				to: to.filter(id => !old.has(id)).join('、') || undefined
			};
		}
	}
	return { from: Array.isArray(from) ? from.join('、') : from, to: Array.isArray(to) ? to.join('、') : to };
}

/** Compare the actual proposed snapshot, independently of the operation summary. */
function changes(current: Application, candidate: Application) {
	const before = describe(current);
	const after = describe(candidate);
	const result = [];
	for (const id of new Set([...after.keys(), ...before.keys()])) {
		const old = before.get(id);
		const next = after.get(id);
		const rows = [];
		for (const label of new Set([...(next?.values.keys() ?? []), ...(old?.values.keys() ?? [])])) {
			const { from, to } = compare(old?.values.get(label), next?.values.get(label));
			if (from !== to) {
				// Compare full image content, but never mount a multi-megabyte data URI in the review dialog.
				const display = (value?: string) => value?.startsWith('data:image/') ? '内嵌图片（' + value.length + ' 字符）' : value;
				rows.push({ label, from: display(from), to: display(to) });
			}
		}
		if (rows.length) {
			result.push({ id, title: (next ?? old!).title, kind: !old ? '新增' : !next ? '移除' : '修改', rows });
		}
	}
	return result;
}

/** Distinguish a structural comparison from a migration preflight against the actual target. */
function impacts(current: Application, next: Application) {
	const hints: string[] = [];
	for (const table of next.tables) {
		const old = current.tables.find(item => item.id === table.id);
		if (!old) { hints.push('新建数据表 · ' + table.name); continue; }
		const added = table.fields.filter(field => !old.fields.some(item => item.id === field.id));
		if (added.length) {
			hints.push(table.name + '新增列 · ' + added.map(field => field.label + (field.required ? '（必填）' : '')).join('、'));
		}
		if (old.fields.some(field => !table.fields.some(item => item.id === field.id))) { hints.push(table.name + ' 有字段移除或改名，请检查存量数据'); }
		if (JSON.stringify(old.workflow) !== JSON.stringify(table.workflow)) { hints.push(table.name + ' 流程已变更，需核对办理中的记录'); }
	}
	for (const table of current.tables) {
		if (!next.tables.some(item => item.id === table.id)) { hints.push('移除数据表 · ' + table.name); }
	}
	return hints;
}

/** Inspect both manual drafts and generated proposals against the correct baseline. */
export function DesignChanges({ current, next, diff = changes(current, next) }: {
	current: Application; next: Application; diff?: ReturnType<typeof changes>;
}) {
	const affected = impacts(current, next);
	const access = JSON.stringify(current.access) !== JSON.stringify(next.access);
	return <>
		<h3>影响范围</h3>
		<p>{access ? '角色、组织或字段权限有调整，请核对授权。' : '未改动角色与权限。'}
			{!next.access && !!next.tables.length && ' 当前应用未开启访问控制，匿名用户可读写数据。'}</p>
		{affected.length > 0 && <><ul>{affected.map((line, index) => <li key={index}>{line}</li>)}</ul>
			<small>这里比较设计结构。发布前请针对实际数据库执行迁移预检。</small></>}
		<h3>变更明细 · {diff.length} 个对象</h3>
		{!diff.length && <p>没有业务属性差异。</p>}
		{diff.map(item => <section key={item.id}>
			<h3><small>{item.kind}</small>{item.title}</h3>
			<dl>{item.rows.map(({ label, from, to }) => <div key={label}>
				<dt>{label}</dt>
				<dd>{from !== undefined && <del>{from || '未设置'}</del>}
					{to !== undefined && <ins>{to || '未设置'}</ins>}</dd>
			</div>)}</dl>
		</section>)}
	</>;
}

export function ProposalPreview({ current, dirty, proposal, cancel, apply }: {
	current: Application;
	dirty: boolean;
	proposal: Proposal;
	cancel: () => void;
	apply: (run: boolean) => void;
}) {
	const diff = changes(current, proposal.app);
	const changed = diff.length > 0;
	return <Dialog title="AI 变更预览" confirm="应用更改" close={cancel} disabled={!changed} onConfirm={() => apply(false)}
		extraAction={changed && !dirty && <ActionButton icon="play" onClick={() => apply(true)}>应用并运行</ActionButton>}>
		<section className="ai-preview">
			<h3>{resolveScope(current, proposal.scope).title}</h3>
			<ul>{proposal.checks.map((check, index) => <li key={index}>
				<Icon name={check.startsWith('未覆盖') ? 'info' : 'check'} />{check}
			</li>)}</ul>
			<details><summary>生成计划 · {proposal.summary.length} 项</summary>
				<ol>{proposal.summary.map((line, index) => <li key={index}>{line}</li>)}</ol>
			</details>
			{changed ? <DesignChanges current={current} next={proposal.app} diff={diff} /> : <p>方案与当前设计一致。</p>}
		</section>
		<small>应用到草稿后可一次撤销，手工改动会保留。{!dirty && '「应用并运行」会保存、迁移开发库并启动服务。'}</small>
	</Dialog>;
}
