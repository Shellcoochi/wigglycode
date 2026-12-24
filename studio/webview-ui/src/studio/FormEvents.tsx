/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import { validateApplication, type Application, type Field, type Table } from '../../../src/application';
import { compatibleFields, lookupMatches, type FormLookup } from '../../../src/formEvents';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, type Editor } from './controls';
import { fieldFor, pageFor, tableFor } from './RecordFields';
import './formEvents.css';

type Events = NonNullable<Table['form']>;
type Success = NonNullable<Events['success']>;
type RuleCheck = FormLookup['checks'][number];
const outcomes = { close: '关闭表单', detail: '打开记录详情', again: '继续新增' };
const operators = { lte: '不大于', gte: '不小于', eq: '等于' };

/** A rule can only use an input with a matching unique key in another table. */
function matches(app: Application, table: Table, inputs: Field[]) {
	return inputs.flatMap(input => app.tables.filter(item => item !== table).flatMap(source =>
		lookupMatches(input, source).map(match => ({
			field: input.id, tableId: source.id, match,
			label: input.label + ' → ' + source.name + ' · ' + fieldFor(source, match).label
		}))
	));
}

/** Show compatible pairs together so changing either side never leaves a stale field ID. */
function LookupEditor({ sources, inputs, existing, save, close, app }: {
	app: Application; sources: ReturnType<typeof matches>; inputs: Field[]; existing?: FormLookup;
	save: (rule: FormLookup) => void; close: () => void;
}) {
	const [draft, setDraft] = useState<FormLookup>(() => existing ?? {
		field: sources[0].field, tableId: sources[0].tableId, match: sources[0].match, assign: [], checks: []
	});
	const source = tableFor(app, draft.tableId);
	const pairs = inputs.flatMap(target => compatibleFields(target, source).map(from => ({
		target, from, name: target.label + ' ← ' + source.name + ' · ' + from.label
	})));
	const options = pairs.filter(pair => pair.target.id !== draft.field);
	const unused = options.filter(pair => !draft.assign.some(item => item.target === pair.target.id));
	const selected = sources.findIndex(item => item.field === draft.field && item.tableId === draft.tableId && item.match === draft.match);
	const modify = (index: number, changes: Partial<RuleCheck>) => setDraft({
		...draft, checks: draft.checks.map((check, i) => i === index ? { ...check, ...changes } : check)
	});
	return <Dialog expandable title="回填与跨表校验" confirm="应用规则" close={close} onConfirm={() => save(draft)}
		disabled={!draft.assign.length && !draft.checks.length}>
		<label>输入值匹配<NativeSelect value={selected} aria-label="输入值匹配" onChange={event => {
			const { tableId, field, match } = sources[event.target.selectedIndex];
			setDraft({ tableId, field, match, assign: [], checks: [] });
		}}>
			{sources.map((item, index) => <option key={index} value={index}>{item.label}</option>)}
		</NativeSelect></label>
		<small>输入完成后按唯一值查找。切换匹配条件会清空本次编辑中的映射和校验。</small>
		<div className="event-step stack">
			<div className="row"><strong className="grow">匹配后回填</strong>
				<ActionButton icon="add" disabled={!unused.length} onClick={() => setDraft({
					...draft, assign: [...draft.assign, { source: unused[0].from.id, target: unused[0].target.id }]
				})}>添加回填</ActionButton>
			</div>
			{draft.assign.map((item, index) => <div key={index} className="row">
				<NativeSelect className="grow" aria-label="回填映射" value={options.findIndex(pair => pair.target.id === item.target && pair.from.id === item.source)}
					onChange={event => {
						const { from, target } = options[event.target.selectedIndex];
						setDraft({ ...draft, assign: draft.assign.map((entry, i) => index === i ? { source: from.id, target: target.id } : entry) });
					}}>
					{options.map(({ name, target }, i) => <option key={i} value={i}
						disabled={draft.assign.some((entry, k) => k !== index && entry.target === target.id)}>{name}</option>)}
				</NativeSelect>
				<ActionButton icon="trash" variant="ghost" title="删除回填" onClick={() =>
					setDraft({ ...draft, assign: draft.assign.filter((_, i) => index !== i) })} />
			</div>)}
			<small>{options.length ? '回填结果只读。保存时服务端会再次查询。' : '请先加入与来源同类型的目标控件。'}</small>
		</div>
		<div className="event-step stack">
			<div className="row"><strong className="grow">保存前校验</strong>
				<ActionButton icon="add" disabled={!pairs.length} onClick={() => {
					const { target, from } = pairs[0];
					setDraft({ ...draft, checks: [...draft.checks, { field: target.id, source: from.id, operator: 'eq', message: '' }] });
				}}>添加校验</ActionButton>
			</div>
			{draft.checks.map((check, index) => {
				const field = inputs.find(item => item.id === check.field)!;
				return <div key={index} className="stack">
					<div className="row">
						<NativeSelect className="grow" aria-label="校验字段" value={pairs.findIndex(pair => pair.target.id === check.field && pair.from.id === check.source)}
							onChange={event => {
								const { target, from } = pairs[event.target.selectedIndex];
								modify(index, { field: target.id, source: from.id, operator: target.type === 'number' ? check.operator : 'eq' });
							}}>
							{pairs.map(({ target, from }, i) => <option key={i} value={i}>{target.label} 与 {source.name} · {from.label}</option>)}
						</NativeSelect>
						<NativeSelect aria-label="比较方式" value={check.operator} onChange={event => modify(index, { operator: event.target.value as RuleCheck['operator'] })}>
							{Object.entries(operators).map(([id, name]) => <option key={id} value={id} disabled={field.type !== 'number' && id !== 'eq'}>{name}</option>)}
						</NativeSelect>
						<ActionButton icon="trash" variant="ghost" title="删除校验" onClick={() =>
							setDraft({ ...draft, checks: draft.checks.filter((_, i) => i !== index) })} />
					</div>
					<Input aria-label="校验失败提示" required placeholder="校验失败时向填写人显示的提示" value={check.message}
						onChange={event => modify(index, { message: event.target.value })} />
				</div>;
			})}
		</div>
	</Dialog>;
}

/** Reopening a dialog always starts from the committed branch, including after undo. */
function AfterSave({ success, save, close }: { success?: Success; save: (value: Success) => void; close: () => void }) {
	const [action, setAction] = useState<Success['action']>(success?.action ?? 'close');
	const [message, setMessage] = useState(success?.message ?? '');
	return <Dialog title="保存成功后" close={close} confirm="确定" onConfirm={() => save({ action, message })}>
		<label>下一步<NativeSelect aria-label="保存成功后" value={action} onChange={event => setAction(event.target.value as Success['action'])}>
			{Object.entries(outcomes).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
		</NativeSelect></label>
		{action === 'again' && <small>新增后清空表单，编辑后关闭表单。</small>}
		<label>成功提示<Input value={message} placeholder="留空使用默认提示" onChange={event => setMessage(event.target.value)} /></label>
	</Dialog>;
}

/** Each confirmed branch is one document revision, including its field dependencies. */
export function FormEvents({ app, table, update }: Pick<Editor, 'app' | 'update'> & { table: Table }) {
	const [editing, setEditing] = useState<number | 'success'>();
	const [issue, setIssue] = useState('');
	const { lookups, success } = table.form ?? { lookups: [] };
	const inputs = pageFor(app, table).fields.map(id => fieldFor(table, id));
	const sources = matches(app, table, inputs);
	const close = () => setEditing(undefined);
	function apply(form: Events) {
		const next = structuredClone(app);
		tableFor(next, table.id).form = form;
		update(validateApplication(next));
		setIssue('');
		close();
	}
	return <section className="form-events">
		<div className="row"><h3 className="grow">表单事件</h3>
			<ActionButton icon="add" disabled={!sources.length} onClick={() => setEditing(lookups.length)}>添加规则</ActionButton>
		</div>
		{!sources.length && <small>请先在另一张表设置唯一的文本或数字字段，或在表单中添加关联选择。</small>}
		{lookups.map((rule, index) => <div className="row property" key={index}>
			<Button variant="tool" size="tool" type="button" className="grow" onClick={() => setEditing(index)}>
				{fieldFor(table, rule.field).label} → {tableFor(app, rule.tableId).name}
				<small>回填 {rule.assign.length} 项 · 校验 {rule.checks.length} 项</small>
			</Button>
			<ActionButton icon="trash" title="删除规则" variant="ghost" onClick={() => {
				try { apply({ ...table.form!, lookups: lookups.filter((_, i) => i !== index) }); }
				catch (error) { setIssue(error.message); }
			}} />
		</div>)}
		{issue && <p role="alert" className="issue">{issue}</p>}
		<div className="row"><small className="grow">保存成功后</small>
			<ActionButton icon="edit" onClick={() => setEditing('success')}>{outcomes[success?.action ?? 'close']}</ActionButton>
		</div>
		{table.workflow && <small>保存后记录处于「{table.workflow.initial}」。选择「打开记录详情」，办理人可以接着执行流程操作。</small>}
		<small>校验失败时保留输入并显示原因。</small>
		{editing === 'success' && <AfterSave success={success} close={close} save={value => apply({ lookups, success: value })} />}
		{typeof editing === 'number' && <LookupEditor app={app} inputs={inputs} sources={sources} existing={lookups[editing]} close={close}
			save={rule => { const next = [...lookups]; next[editing] = rule; apply({ lookups: next, success }); }} />}
	</section>;
}
