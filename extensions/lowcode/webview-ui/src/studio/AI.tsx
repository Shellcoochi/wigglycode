/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { pageCount, visitPage, type Application, type Field } from '../../../src/application';
import { ActionButton, Dialog, Icon } from './controls';
import { types as fieldTypes } from './Model';
import { fieldFor, tableFor } from './RecordFields';

export interface Proposal {
	app: Application;
	version: number;
	proposalId: string;
	summary: string[];
	checks: string[];
}

export interface AIState {
	phase: 'editing' | 'generating' | 'cancelling' | 'applying';
	message?: string;
	error?: string;
}

export function InstructionDialog({ app, instruction, edit, state, configure, submit, close }: {
	app: Application;
	instruction: string;
	edit: (text: string) => void;
	state: AIState;
	configure: () => void;
	submit: () => void;
	close: () => void;
}) {
	const generating = state.phase !== 'editing';
	return <Dialog title="AI 开发" confirm={generating ? '生成中…' : '生成方案'}
		disabled={generating || !instruction.trim()} onConfirm={submit} close={close}
		cancel={state.phase === 'cancelling' ? '正在取消…' : generating ? '取消生成' : '取消'}>
		<div className="row ai-context">
			<Icon name="circuit-board" /><strong>{app.name}</strong>
			<small>{app.tables.length} 张表 · {app.rules.length} 条规则 · {pageCount(app)} 个页面</small>
			<span className="grow" />
			<ActionButton icon="settings-gear" variant="ghost" disabled={generating} onClick={configure}>配置模型</ActionButton>
		</div>
		<label className="ai-instruction">开发需求
			<textarea autoFocus rows={6} required readOnly={generating} value={instruction} onChange={e => edit(e.target.value)}
				placeholder={pageCount(app)
					? '描述要修改的表、字段、页面或业务规则，以及希望保留的内容。'
					: '例如，创建一个建筑工作室网站，首页介绍服务，用按钮链接到作品、联系我们两个页面。'} />
		</label>
		<small>生成方案时会向已配置的模型发送需求、设计结构和页面静态文案。请勿包含密钥或真实业务记录。确认后才会写入工程。</small>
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
	return [field.label, kind, field.required ? '必填' : '可选', field.unique && '唯一'].filter(Boolean).join(' · ');
}

/** Match design objects by stable identifiers. Layout coordinates and transient editor state are not model operations. */
function describe(app: Application) {
	const items = new Map<string, Item>();
	items.set('name', { title: '应用', values: new Map([['名称', app.name]]) });
	for (const table of app.tables) {
		const values = new Map([['表名', table.name]]);
		for (const field of table.fields) {
			values.set(field.id, fieldDescription(field));
		}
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
			['页面标题', page.title],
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
		visitPage(page.components[0], node => {
			if (typeof node.props?.children === 'string') {
				values.set(node.title + ' · ' + node.id, node.props.children);
			}
			if (typeof node.props?.['data-page'] === 'string') {
				values.set('跳转 · ' + node.id, node.props['data-page']);
			}
		});
		items.set('site.' + page.meta.id, { title: '网站页面 · ' + page.meta.name, values });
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
			if (from !== to) { rows.push({ label, from, to }); }
		}
		if (rows.length) {
			result.push({ id, title: (next ?? old!).title, kind: !old ? '新增' : !next ? '移除' : '修改', rows });
		}
	}
	return result;
}

export function ProposalPreview({ current, proposal, cancel, apply }: {
	current: Application;
	proposal: Proposal;
	cancel: () => void;
	apply: (run: boolean) => void;
}) {
	const diff = changes(current, proposal.app);
	return <Dialog title="AI 变更预览" confirm="应用更改" close={cancel} onConfirm={() => apply(false)}
		extraAction={<ActionButton icon="play" onClick={() => apply(true)}>应用并运行</ActionButton>}>
		<section className="ai-preview">
			<h3>检查结果</h3>
			<ul>{proposal.checks.map((check, index) => <li key={index}>
				<Icon name={check.startsWith('未覆盖') ? 'info' : 'check'} />{check}
			</li>)}</ul>
			<details><summary>生成计划 · {proposal.summary.length} 项</summary>
				<ol>{proposal.summary.map((line, index) => <li key={index}>{line}</li>)}</ol>
			</details>
			<h3>变更明细 · {diff.length} 个对象</h3>
			{!diff.length && <p>方案与当前设计一致。</p>}
			{diff.map(item => <section key={item.id}>
				<h3><small>{item.kind}</small>{item.title}</h3>
				<dl>{item.rows.map(({ label, from, to }) => <div key={label}>
					<dt>{label}</dt>
					<dd>{from !== undefined && <del>{from || '未设置'}</del>}
						{to !== undefined && <ins>{to || '未设置'}</ins>}</dd>
				</div>)}</dl>
			</section>)}
			<details><summary>查看完整设计</summary><pre>{JSON.stringify(proposal.app, null, 2)}</pre></details>
		</section>
		<small>「应用并运行」会迁移本机开发库并启动服务。撤销仅恢复设计文件。</small>
	</Dialog>;
}
