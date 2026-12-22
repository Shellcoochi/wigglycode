/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useRef, useState } from 'react';
import { renderDisplay, type AppPage, type Application, type Rule, type Table } from '../../../src/application';
import { Input } from '../components/ui/input';
import { Switch } from '../components/ui/switch';
import { ActionButton, Dialog, Icon, TablePicker, nextId, type Editor, type Selection } from './controls';

function relations(app: Application) {
	return app.tables.flatMap(table => table.fields.flatMap(field => {
		if (!field.reference) { return []; }
		const parent = app.tables.find(t => t.id === field.reference)!;
		const states = parent.fields.filter(f => f.type === 'boolean');
		return states.length ? [{ table, field, parent, states }] : [];
	}));
}

function RuleEditor({ app, update, selected, close }: Pick<Editor, 'app' | 'update'> & {
	selected?: Rule;
	close: () => void;
}) {
	const choices = relations(app);
	const [index, setIndex] = useState(selected ? choices.findIndex(rel => rel.table.id === selected.tableId && rel.field.id === selected.referenceId) : 0);
	const { table, field, parent, states } = choices[index];
	const [state, setState] = useState(selected?.activeFieldId ?? parent.activeFieldId ?? states[0].id);
	const [message, setMessage] = useState(selected?.message ?? '关联记录已停用，无法写入');
	const save = () => {
		const rule: Rule = {
			id: selected?.id ?? nextId('rule', app.rules), enabled: selected?.enabled ?? true,
			tableId: table.id, referenceId: field.id, activeFieldId: state, message
		};
		update({ ...app, rules: selected ? app.rules.map(r => r === selected ? rule : r) : [...app.rules, rule] });
		close();
	};
	return <Dialog title={selected ? '编辑写入规则' : '新建写入规则'} confirm="确定" onConfirm={save} close={close}>
		<label>查询 · 关联记录<select value={index} onChange={e => {
			const next = Number(e.target.value);
			setIndex(next);
			setState(choices[next].parent.activeFieldId ?? choices[next].states[0].id);
		}}>{choices.map((choice, i) =>
			<option key={i} value={i}>{choice.table.name} · {choice.field.label} → {choice.parent.name} · ID</option>
		)}</select></label>
		<label>条件 · {parent.name}的以下字段为真时放行<select value={state} onChange={e => setState(e.target.value)}>
			{states.map(f => <option key={f.id} value={f.id}>{f.label} · {f.id}</option>)}
		</select></label>
		<aside>写入 · {table.name}<code>/api/{table.id}</code></aside>
		<label>返回 · 条件不满足时拒绝写入并提示<Input required value={message} onChange={e => setMessage(e.target.value)} /></label>
	</Dialog>;
}

export function Services({ app, update, send }: Editor) {
	const [edit, setEdit] = useState<Rule | 'new'>();
	const [remove, setRemove] = useState<Rule>();
	const choices = relations(app);
	return <section className="content stack">
		<div className="row"><h2>服务端写入规则</h2><span className="grow" />
			<ActionButton icon="add" variant="default" disabled={!choices.length} onClick={() => setEdit('new')}>新建规则</ActionButton>
		</div>
		{!app.rules.length && <aside>{choices.length ? '选择关联记录的布尔字段，限制数据写入。' : '请先添加关联表字段，并在关联的目标表中设置布尔字段，例如「启用」。'}</aside>}
		{app.rules.map(rule => {
			const { table, field, parent, states } = choices.find(rel => rel.table.id === rule.tableId && rel.field.id === rule.referenceId)!;
			return <section className="box stack" key={rule.id}>
				<div className="row">
					<h3>{table.name} · 写入前</h3><code>{rule.id}</code><span className="grow" />
					<label><Switch checked={rule.enabled} onCheckedChange={enabled => update({
						...app, rules: app.rules.map(r => r === rule ? { ...rule, enabled } : r)
					})} />{rule.enabled ? '已启用' : '已停用'}</label>
					<ActionButton icon="edit" onClick={() => setEdit(rule)}>编辑规则</ActionButton>
					<ActionButton icon="trash" variant="ghost" title="删除规则" onClick={() => setRemove(rule)} />
				</div>
				<div className="flow">
					<aside><h3>查询</h3>根据「{field.label}」查询{parent.name}</aside>
					<Icon name="chevron-right" /><aside><h3>条件</h3>{parent.name} · {states.find(f => f.id === rule.activeFieldId)!.label} 为真</aside>
					<Icon name="chevron-right" /><aside><h3>写入</h3>允许写入{table.name}</aside>
				</div>
				<div className="reject">条件不满足 → 拒绝并返回「{rule.message}」</div>
			</section>;
		})}
		<h2>自定义校验</h2>
		<div className="box stack">
			<div className="row"><code>custom/validate.mjs</code><span className="grow" />
				<ActionButton icon="code" onClick={() => send('openCode')}>编辑模块</ActionButton>
			</div>
			<p>服务端写入前调用 validate，接收表标识、操作、当前记录和原记录。返回错误文案阻止写入，返回 undefined 放行。重新生成时保留此文件。</p>
		</div>
		{edit && <RuleEditor app={app} update={update} selected={edit === 'new' ? undefined : edit} close={() => setEdit(undefined)} />}
		{remove && <Dialog title="删除规则" confirm="删除" danger close={() => setRemove(undefined)} onConfirm={() => {
			update({ ...app, rules: app.rules.filter(rule => rule !== remove) });
			setRemove(undefined);
		}}>删除「{remove.id}」后，服务将不再执行这项校验。</Dialog>}
	</section>;
}

function sample(table: Table) {
	return Object.fromEntries([
		['id', 1], ['createdAt', '2026-01-01 10:00'],
		...table.fields.map(f => [f.id, { text: f.label + '示例', datetime: '2026-01-01 10:00', number: 123, boolean: true, reference: 1 }[f.type]])
	]);
}

/** Evaluate drafts through the shared interpolator. Invalid text never enters the application document. */
function DisplayEditor({ table, page, save, close }: {
	table: Table;
	page: AppPage;
	save: (value: string) => void;
	close: () => void;
}) {
	const input = useRef<HTMLTextAreaElement>(null);
	const [display, setDisplay] = useState(page.display);
	let preview = '';
	let error = '';
	try {
		preview = renderDisplay(display, sample(table));
	} catch (err) {
		error = err.message;
	}
	function insert(id: string) {
		const editor = input.current!;
		const token = '{{' + id + '}}';
		const start = editor.selectionStart;
		setDisplay(display.slice(0, start) + token + display.slice(editor.selectionEnd));
		editor.focus();
		requestAnimationFrame(() => editor.setSelectionRange(start + token.length, start + token.length));
	}
	return <Dialog title="列表显示表达式" confirm="应用" disabled={!!error} onConfirm={() => save(display)} close={close}>
		<p>点击字段插入占位符，可在字段间添加文字。清空后移除显示值。</p>
		<div className="row">
			{[{ id: 'id', label: 'ID' }, ...table.fields, { id: 'createdAt', label: '创建时间' }].map(f =>
				<ActionButton icon="add" key={f.id} onClick={() => insert(f.id)}>{f.label}</ActionButton>
			)}
		</div>
		<label>表达式<textarea ref={input} rows={3} value={display} aria-invalid={!!error} onChange={e => setDisplay(e.target.value)} /></label>
		{error ? <p role="alert" className="issue">{error}</p> : <aside><h3>示例预览</h3>{preview || '未设置'}</aside>}
	</Dialog>;
}

const lists = { columns: '列表列', fields: '新增与编辑', filters: '精确筛选' };

export function Pages({ app, update, send, table, select }: Editor & Selection) {
	const page = app.pages.find(item => item.tableId === table.id)!;
	const [mode, setMode] = useState<keyof typeof lists>('columns');
	const [editing, setEditing] = useState<'title' | 'display'>();
	const [name, setName] = useState('');
	const bound = page[mode];
	const options = mode === 'fields' ? table.fields.filter(f => f.id !== table.activeFieldId)
		: [{ id: 'id', label: 'ID', required: false }, ...table.fields, { id: 'createdAt', label: '创建时间', required: false }];
	const ids = [...bound, ...options.map(f => f.id).filter(id => !bound.includes(id))];
	const patch = (changes: Partial<AppPage>) => update({ ...app, pages: app.pages.map(p => p === page ? { ...p, ...changes } : p) });
	const move = (from: number, to: number) => {
		const values = [...bound];
		values.splice(to, 0, ...values.splice(from, 1));
		patch({ [mode]: values });
	};
	const api = '/api/' + table.id;
	return <section className="content stack">
		<div className="row">
			<TablePicker table={table} select={select} app={app} /><h2>{page.title}</h2>
			<ActionButton icon="edit" title="修改页面标题" variant="ghost" onClick={() => { setName(page.title); setEditing('title'); }} />
			<span className="grow" />
			<ActionButton icon="layout" onClick={() => send('editPage', { tableId: table.id })}>页面设计器</ActionButton>
		</div>
		<div className="binding-grid">
			<div className="box stack">
				<h3>字段映射</h3>
				<div className="row">{(Object.keys(lists) as (keyof typeof lists)[]).map(key =>
					<button key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>{lists[key]}</button>
				)}</div>
				<div>{ids.map((id, i) => {
					const f = options.find(item => item.id === id)!;
					const checked = bound.includes(id);
					return <div key={id} className="row property">
						<label className="grow"><input type="checkbox" checked={checked}
							disabled={mode === 'fields' && f.required || mode === 'columns' && checked && bound.length === 1}
							onChange={() => patch({ [mode]: checked ? bound.filter(item => item !== id) : [...bound, id] })} />
							{f.label}{f.required && mode === 'fields' && ' *'}<code>{id}</code>
						</label>
						{checked && <>
							<ActionButton icon="chevron-up" title={'上移 ' + f.label} variant="ghost" disabled={!i} onClick={() => move(i, i - 1)} />
							<ActionButton icon="chevron-down" title={'下移 ' + f.label} variant="ghost" disabled={i === bound.length - 1} onClick={() => move(i, i + 1)} />
						</>}
					</div>;
				})}</div>
				<small>勾选字段后，页面按上方顺序显示。表单始终包含必填字段。</small>
			</div>
			<div className="box stack">
				<h3>接口与事件</h3>
				<small>选择数据表以绑定同一组读写接口。</small>
				<div className="routes">
					<div>列表<code>GET {api}</code></div>
					<div>详情<code>GET {api}/:id</code></div>
					<div>新增<code>POST {api}</code></div>
					<div>编辑<code>PATCH {api}/:id</code></div>
					{table.activeFieldId && <div>停用<code>POST {api}/:id/disable</code></div>}
				</div>
				<label><Switch checked={page.refresh} onCheckedChange={refresh => patch({ refresh })} />提交成功后刷新列表</label>
				<label>请求失败时<select value={page.errorMode ?? 'inline'} onChange={e => patch({ errorMode: e.target.value as AppPage['errorMode'] })}>
					<option value="inline">在页面内显示错误</option><option value="toast">弹出错误提示</option>
				</select></label>
			</div>
		</div>
		<div className="box stack">
			<div className="row"><h3>列表显示表达式</h3><span className="grow" />
				<ActionButton icon="code" onClick={() => setEditing('display')}>编辑表达式</ActionButton>
			</div>
			{page.display ? <><code>{page.display}</code><p>示例预览 · {renderDisplay(page.display, sample(table))}</p></>
				: <small>将多个字段组合成一个展示值，例如客户编号和名称。</small>}
		</div>
		{editing === 'title' && <Dialog title="修改页面标题" close={() => setEditing(undefined)} onConfirm={() => {
			patch({ title: name });
			setEditing(undefined);
		}} confirm="确定"><label>标题<Input required value={name} onChange={e => setName(e.target.value)} /></label></Dialog>}
		{editing === 'display' && <DisplayEditor page={page} table={table} save={display => {
			patch({ display });
			setEditing(undefined);
		}} close={() => setEditing(undefined)} />}
	</section>;
}
