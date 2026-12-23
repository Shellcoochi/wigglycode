/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { readableFields, requiredWorkflowFields, writableFields } from '../../../src/access';
import { appendField, editableField, tablePageId, validateApplication, type Application, type Table } from '../../../src/application';
import { participants, type Workflow } from '../../../src/workflow';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, nextId, type Editor } from './controls';
import './workflow.css';

type Transition = Workflow['transitions'][number];
type Edit = { kind: 'remove' } | { kind: 'edit'; focus?: string } | { kind: 'add'; from: string };
type Props = Pick<Editor, 'app' | 'update'> & { table: Table };

/** Save the field, bindings and workflow as one undoable edit. Removing a flow never drops stored values. */
function withWorkflow(app: Application, table: Table, flow?: Workflow, label?: string) {
	const next = structuredClone(app);
	const target = next.tables.find(item => item.id === table.id)!;
	const pageId = tablePageId(table.id);
	if (!flow) {
		// Preserve the effective write set when the state column becomes an ordinary text field.
		for (const role of participants(next, pageId)) {
			const grant = role.grants.find(item => item.pageId === pageId)!;
			if (grant.actions.includes('update') || grant.actions.includes('create')) {
				grant.writeFields = writableFields(target, grant, editableField);
			}
		}
		delete target.workflow;
		return validateApplication(next);
	}
	if (!target.workflow) {
		const page = next.pages.find(item => item.tableId === table.id)!;
		const fresh = !target.fields.some(field => field.id === flow.fieldId);
		if (fresh) {
			appendField(next, target, { id: flow.fieldId, label: label!, type: 'text', required: false, unique: false });
		}
		// A new state column is visible only to the roles that need it. Existing values
		// may contain business data, so changing the binding must never expose those fields.
		for (const role of participants(next, pageId)) {
			const grant = role.grants.find(item => item.pageId === pageId)!;
			if (fresh && requiredWorkflowFields({ ...target, workflow: flow }, grant, role.id).has(flow.fieldId)) {
				grant.readFields!.push(flow.fieldId);
			}
			if (grant.writeFields) { grant.writeFields = grant.writeFields.filter(id => id !== flow.fieldId); }
		}
		page.fields = page.fields.filter(id => id !== flow.fieldId);
		if (!page.columns.includes(flow.fieldId)) { page.columns.push(flow.fieldId); }
		if (!page.filters.includes(flow.fieldId)) { page.filters.push(flow.fieldId); }
	}
	target.workflow = flow;
	return validateApplication(next);
}

/** An unassigned operation is kept in the dialog until its role and destination are complete. */
function operation(from: string, existing: Transition[]): Transition {
	return { id: nextId('step', existing), from, to: '', name: '', roleId: '' };
}

/** Stage all transitions together so a return path can be changed without saving an unreachable graph. */
function WorkflowDialog({ app, table, update, edit, close }: Props & { edit: Edit; close: () => void }) {
	const flow = table.workflow;
	const freshId = nextId('status', table.fields);
	const [fieldId, setFieldId] = useState(flow?.fieldId ?? freshId);
	const [label, setLabel] = useState('流程状态');
	const [initial, setInitial] = useState(flow?.initial ?? '草稿');
	const [steps, setSteps] = useState(() => {
		const prior = flow?.transitions ?? [];
		return edit.kind === 'add' ? [...prior, operation(edit.from, prior)] : prior;
	});
	const pageId = tablePageId(table.id);
	const roles = participants(app, pageId).map(role => {
		const grant = role.grants.find(item => item.pageId === pageId)!;
		const read = readableFields(table, grant);
		const missing = table.fields.filter(field => (field.id === table.activeFieldId || field.id === fieldId) && !read.includes(field.id));
		return { ...role, missing: missing.map(field => field.label).join('、') };
	});
	if (edit.kind === 'remove') {
		return <Dialog title="移除流程？" confirm="移除流程" danger close={close} onConfirm={() => {
			update(withWorkflow(app, table));
			close();
		}}>
			<p>「{table.name}」将不再受流转规则限制。已具备编辑权限的角色可以修改任意状态下的记录。</p>
			<p>保留状态字段和已有数据，原有写入权限不变。再次创建流程时，可以重新选择该字段。</p>
		</Dialog>;
	}
	const focus = edit.kind === 'add' ? steps.at(-1)?.id : edit.focus;
	const states = new Set([initial, ...steps.flatMap(step => [step.from, step.to])].map(value => value.trim()).filter(Boolean));
	const eligible = table.fields.filter(field => field.type === 'text' && !field.required && !field.unique);
	function patch(index: number, change: Partial<Transition>) {
		setSteps(steps.map((step, i) => i === index ? { ...step, ...change } : step));
	}
	function save() {
		if (!initial.trim()) { throw new Error('请填写初始状态'); }
		if (fieldId === freshId && !label.trim()) { throw new Error('请填写状态字段名称'); }
		for (const [index, step] of steps.entries()) {
			if (!step.from.trim() || !step.name.trim() || !step.to.trim() || !step.roleId) {
				throw new Error('请补全第 ' + (index + 1) + ' 条流转的状态、操作和角色');
			}
		}
		update(withWorkflow(app, table, { fieldId, initial, transitions: steps }, label));
		close();
	}
	return <Dialog title={flow ? '编辑流程' : '创建流程'} confirm={flow ? '保存流程' : '创建流程'} close={close} onConfirm={save}>
		<div className="workflow-setup">
			<label>初始状态<Input required value={initial} onChange={event => {
				const value = event.target.value;
				if (!flow && steps[0]?.from === initial) { patch(0, { from: value }); }
				setInitial(value);
			}} /></label>
			<label>状态字段<select disabled={!!flow} value={fieldId} onChange={event => setFieldId(event.target.value)}>
				{!flow && <option value={freshId}>新建专用字段</option>}
				{eligible.map(field => <option key={field.id} value={field.id}>{field.label} · {field.id}</option>)}
			</select></label>
			{fieldId === freshId && <label>字段名称<Input required value={label} onChange={event => setLabel(event.target.value)} /></label>}
		</div>
		<small>{flow
			? '调整状态名称不会改写已有记录。请保留这些记录仍需使用的流转路径。'
			: '状态由流程维护，显示在列表和筛选项中。复用已有字段会保留其值，并从编辑表单中移除此字段。'}</small>
		{fieldId === freshId && <small>新状态字段仅授权流转处理人和可编辑、停用此表记录的角色查看。</small>}
		{roles.some(role => role.missing) && <small>灰色角色缺少字段读取权限，请先到「权限」中勾选相应字段。</small>}
		<div className="workflow-steps">
			<datalist id="workflow-states">{[...states].map(state => <option key={state} value={state} />)}</datalist>
			{steps.map((step, index) => <fieldset key={step.id} className="workflow-step" aria-label={'第 ' + (index + 1) + ' 条流转'}>
				<label>从哪个状态<Input required list="workflow-states" value={step.from} onChange={event => patch(index, { from: event.target.value })} /></label>
				<label>操作名称<Input required autoFocus={focus === step.id} placeholder="如 提交审批" value={step.name}
					onChange={event => patch(index, { name: event.target.value })} /></label>
				<label>到哪个状态<Input required list="workflow-states" placeholder="如 待审批" value={step.to}
					onChange={event => patch(index, { to: event.target.value })} /></label>
				<label>执行角色<select required value={step.roleId} onChange={event => patch(index, { roleId: event.target.value })}>
					<option disabled value="">选择成员角色</option>
					{roles.map(role => <option key={role.id} value={role.id} disabled={!!role.missing}>
						{role.name}{role.missing && ' · 需可读' + role.missing}
					</option>)}
				</select></label>
				<ActionButton icon="trash" variant="ghost" title={'删除第 ' + (index + 1) + ' 条流转'} disabled={steps.length === 1}
					onClick={() => setSteps(steps.filter(item => item !== step))} />
			</fieldset>)}
			<ActionButton icon="add" onClick={() => setSteps([...steps, operation('', [...steps, ...flow?.transitions ?? []])])}>添加流转</ActionButton>
		</div>
		<small>只有可查看此表的成员角色才能执行操作。新状态可直接输入，也可以选择已有状态。</small>
	</Dialog>;
}

/** Group outgoing operations by their source. Branches and returns stay visible without duplicating the starting state. */
function Diagram({ app, table, open }: Pick<Props, 'app' | 'table'> & { open: (edit: Edit) => void }) {
	const flow = table.workflow!;
	const roles = new Map(participants(app, tablePageId(table.id)).map(role => [role.id, role.name]));
	const states = new Set([flow.initial, ...flow.transitions.flatMap(step => [step.from, step.to])]);
	const outgoing = Map.groupBy(flow.transitions, step => step.from);
	return <div className="workflow-map">
		{[...states].map(state => <div key={state} className="workflow-source">
			<div className="workflow-from">
				<Icon name={state === flow.initial ? 'play' : outgoing.has(state) ? 'circle-large' : 'pass'} />
				<div><strong>{state}</strong>
					{state === flow.initial ? <small>初始状态</small> : !outgoing.has(state) && <small>结束状态</small>}
				</div>
			</div>
			<div className="workflow-paths">
				{outgoing.get(state)?.map(step => <button key={step.id} title={'编辑「' + step.name + '」'}
					onClick={() => open({ kind: 'edit', focus: step.id })}>
					<span className="workflow-action"><strong>{step.name}</strong><small><Icon name="person" />{roles.get(step.roleId)}</small></span>
					<Icon name="arrow-right" /><span className="workflow-to">{step.to}</span><Icon name="edit" />
				</button>)}
				<ActionButton icon="add" variant="ghost" title={'从「' + state + '」添加流转'} onClick={() => open({ kind: 'add', from: state })}>添加流转</ActionButton>
			</div>
		</div>)}
	</div>;
}

export function Workflows({ app, update, onAccess }: Editor & { onAccess: () => void }) {
	const [selected, select] = useState(() => app.tables.find(item => item.workflow)?.id);
	const [edit, open] = useState<Edit>();
	const table = app.tables.find(item => item.id === selected) ?? app.tables[0];
	const flow = table.workflow;
	const hasRoles = participants(app, tablePageId(table.id)).length > 0;
	return <section className="content stack workflow-panel">
		<div className="row">
			<h2>业务流程</h2>
			<select aria-label="选择业务表单" value={table.id} onChange={event => select(event.target.value)}>
				{app.pages.map(page => <option key={page.tableId} value={page.tableId}>{page.title}</option>)}
			</select>
			<span className="grow" />
			{flow && <>
				<ActionButton variant="ghost" icon="trash" onClick={() => open({ kind: 'remove' })}>移除流程</ActionButton>
				<ActionButton icon="edit" variant="default" onClick={() => open({ kind: 'edit' })}>编辑流程</ActionButton>
			</>}
		</div>
		{flow ? <>
			<p>新记录从「{flow.initial}」开始。离开初始状态后不能直接编辑，退回「{flow.initial}」后可以修改并重新提交。</p>
			<Diagram app={app} table={table} open={open} />
			<div className="row"><small className="grow">状态字段 · {table.fields.find(field => field.id === flow.fieldId)!.label}</small>
				<ActionButton icon="shield" variant="ghost" onClick={onAccess}>管理角色权限</ActionButton>
			</div>
		</> : <div className="workflow-empty stack">
			<Icon name="git-branch" />
			<h2>为「{table.name}」设置流转流程</h2>
			<p>选择哪个角色能执行哪项操作，以及操作后的状态。只有初始状态的记录可以直接编辑。</p>
			{hasRoles ? <ActionButton icon="add" variant="default" onClick={() => open({ kind: 'add', from: '草稿' })}>创建流程</ActionButton> : <>
				<p>先启用访问控制，并为至少一个成员角色勾选此表的查看权限。未登录访客不能参与流转。</p>
				<ActionButton icon="shield" variant="default" onClick={onAccess}>设置角色权限</ActionButton>
			</>}
		</div>}
		{edit && <WorkflowDialog app={app} table={table} update={update} edit={edit} close={() => open(undefined)} />}
	</section>;
}
