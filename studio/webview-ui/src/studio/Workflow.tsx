/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { NativeSelect } from '../components/ui/native-select';
import { useLayoutEffect, useState } from 'react';
import type { DesignScope } from '../../../src/designScope';
import { readableFields, requiredWorkflowFields, writableFields, type Grant } from '../../../src/access';
import { appendField, editableField, tablePageId, validateApplication, visitPage, type Application, type Table } from '../../../src/application';
import { autofillFields, formDependencies } from '../../../src/formEvents';
import { participants, transitionFields, type Workflow } from '../../../src/workflow';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, nextId, type Editor } from './controls';
import './workflow.css';
import { PublicationSettings } from './PublicationSettings';
import { pageFor } from './RecordFields';

type Transition = Workflow['transitions'][number];
type Edit = { kind: 'remove' } | { kind: 'edit'; focus?: string } | { kind: 'add'; from: string };
type Props = Pick<Editor, 'app' | 'update'> & { table: Table };
const handlers = { role: '角色范围内的成员', owner: '仅记录创建人', organization: '仅记录所属组织' } as const;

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
	const page = next.pages.find(item => item.tableId === table.id)!;
	if (!target.workflow) {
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
		if (!page.columns.includes(flow.fieldId)) { page.columns.push(flow.fieldId); }
		if (!page.filters.includes(flow.fieldId)) { page.filters.push(flow.fieldId); }
	}
	// A node-only field remains a database column with its existing grants. Removing
	// the restriction later must not silently insert a control into a custom form.
	page.fields = page.fields.filter(id => id !== flow.fieldId && !flow.nodeOnly?.includes(id));
	target.workflow = flow;
	return validateApplication(next);
}

/** An unassigned operation is kept in the dialog until its role and destination are complete. */
function operation(from: string, existing: Transition[]): Transition {
	return { id: nextId('step', existing), from, to: '', name: '', roleId: '' };
}

/** Field permissions narrow a transition. An incompatible role change stays visible until corrected. */
function StepSettings({ table, fieldId, step, grant, patch, focused }: {
	table: Table;
	fieldId: string;
	step: Transition;
	grant?: Grant;
	patch: (change: Partial<Transition>) => void;
	focused: boolean;
}) {
	const handler = step.handler ?? 'role';
	const fields = step.fields ?? [];
	const required = step.required ?? [];
	const allowed = new Set(grant && transitionFields(table, fieldId, grant).map(field => field.id));
	const autofill = autofillFields(table);
	const columns = table.fields.filter(field => field.id !== fieldId && field.id !== table.activeFieldId && !autofill.has(field.id));
	const mandatory = columns.filter(field => fields.includes(field.id) && (field.required || required.includes(field.id)));
	/** Changing a required entry to optional retains its position in the operation form. */
	function change(id: string, mode: string) {
		const next = mode === 'none' ? fields.filter(key => key !== id) : fields.includes(id) ? fields : [...fields, id];
		patch({ fields: next, required: mode === 'required' ? [...required, id] : required.filter(key => key !== id) });
	}
	return <details className="workflow-settings" open={focused}>
		<summary>处理人范围与填写项 <small>{handlers[handler]} · 填写 {fields.length} 项 · 必填 {mandatory.length} 项</small></summary>
		<div className="row">
			<label>处理人范围<NativeSelect aria-label="处理人范围" value={handler} onChange={event => patch({ handler: event.target.value as Transition['handler'], assignment: undefined })}>
				{Object.entries(handlers).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
			</NativeSelect></label>
			<small>处理人须同时满足执行角色和记录范围。</small>
		</div>
		{handler === 'organization' && <label><Checkbox checked={!!step.assignment}
			onCheckedChange={isChecked => patch({ assignment: isChecked || undefined })} />办理前领单，可指派或转交给同组织同角色成员</label>}
		{!grant ? <small>选择执行角色后，可配置此操作要填写的字段。</small> : <>
			<div className="workflow-fields">
				{columns.map(({ id, label, required: fixed }) => {
					const selected = fields.includes(id);
					const permitted = allowed.has(id);
					const mode = !selected ? 'none' : fixed || required.includes(id) ? 'required' : 'optional';
					return <label key={id}>
						<span>{label}{!permitted && (selected ? <small className="error">请取消填写或更换角色</small> : <small>无读写权限</small>)}</span>
						<NativeSelect aria-label={label + ' · 填写要求'} value={mode}
							disabled={!permitted && !selected} onChange={event => change(id, event.target.value)}>
							<option value="none">不填写</option>
							{!fixed && <option value="optional" disabled={!permitted}>选填</option>}
							<option value="required" disabled={!permitted}>必填</option>
						</NativeSelect>
					</label>;
				})}
			</div>
			<small>数据表中的必填字段不能改为选填。未修改的字段保留原值。字段权限在「权限」中设置。</small>
		</>}
	</details>;
}

/** Report each role once across branches. A card can open record details without a management page. */
function ParticipantAccess({ app, table, steps }: Pick<Props, 'app' | 'table'> & { steps: Transition[] }) {
	const pageId = tablePageId(table.id);
	const selected = new Set(steps.map(step => step.roleId));
	const roles = participants(app, pageId).filter(role => selected.has(role.id));
	const unassigned = roles.filter(role => !app.access!.organizations.some(item => item.roleIds.includes(role.id)));
	// Embedded tables open the same detail dialog as management pages. A metric alone cannot handle a task.
	const embedded = new Set<string>();
	for (const page of app.site?.pages ?? []) {
		visitPage(page.components[0], node => {
			if (node.props?.['data-collection'] === table.id && node.props['data-view'] === 'table') {
				embedded.add(page.meta.id);
			}
		});
	}
	const noManagement = roles.filter(role => !role.grants.some(item => item.pageId === pageId
		? item.actions.includes('open') : embedded.has(item.pageId) && item.actions.includes('view')));
	if (!unassigned.length && !noManagement.length) { return null; }
	return <div className="workflow-settings" role="status" aria-label="执行角色检查">
		{unassigned.length > 0 && <p>{unassigned.map(role => role.name).join('、')}未分配组织。请在「角色权限」中勾选组织，才能签发成员令牌。</p>}
		{noManagement.length > 0 && <p>{noManagement.map(role => role.name).join('、')}未开放「{table.name}」管理页。请在「角色权限」中勾选「打开管理页」，或在可访问的页面上通过数据表格或数据卡片打开记录详情办理。</p>}
	</div>;
}

/** Stage all transitions together so a return path can be changed without saving an unreachable graph. */
function WorkflowDialog({ app, table, update, edit, close }: Props & { edit: Edit; close: () => void }) {
	const flow = table.workflow;
	const freshId = nextId('status', table.fields);
	const [fieldId, setFieldId] = useState(flow?.fieldId ?? freshId);
	const [label, setLabel] = useState('流程状态');
	const [initial, setInitial] = useState(flow?.initial ?? '草稿');
	const [reservation, setReservation] = useState(flow?.reservation);
	const [nodeOnly, setNodeOnly] = useState(flow?.nodeOnly ?? []);
	const [steps, setSteps] = useState(() => {
		const prior = flow?.transitions ?? [];
		return edit.kind === 'add' ? [...prior, operation(edit.from, prior)] : prior;
	});
	const pageId = tablePageId(table.id);
	const roles = participants(app, pageId).map(role => {
		const grant = role.grants.find(item => item.pageId === pageId)!;
		const read = readableFields(table, grant);
		const missing = table.fields.filter(field => (field.id === table.activeFieldId || field.id === fieldId) && !read.includes(field.id));
		return { ...role, grant, missing: missing.map(field => field.label).join('、') };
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
	const lastTarget = steps.at(-1)?.to.trim();
	// Branches need a free source. A linear chain can reuse the preceding destination explicitly.
	function appendStep(from: string) {
		setSteps([...steps, operation(from, [...steps, ...flow?.transitions ?? []])]);
	}
	const states = new Set([initial, ...steps.flatMap(step => [step.from, step.to])].map(value => value.trim()).filter(Boolean));
	const eligible = table.fields.filter(field => field.type === 'text' && !field.required && !field.unique);
	const dependencies = formDependencies(table);
	const optional = table.fields.filter(field => !field.required && field.id !== fieldId && field.id !== table.activeFieldId);
	const used = new Set(steps.flatMap(step => step.fields ?? []));
	function patch(index: number, change: Partial<Transition>) {
		const next = { ...steps[index], ...change };
		if (!next.assignment) { delete next.assignment; }
		setSteps(steps.map((step, i) => i === index ? next : step));
	}
	function save() {
		if (!initial.trim()) { throw new Error('请填写初始状态'); }
		if (fieldId === freshId && !label.trim()) { throw new Error('请填写状态字段名称'); }
		for (const [index, step] of steps.entries()) {
			if (!step.from.trim() || !step.name.trim() || !step.to.trim() || !step.roleId) {
				throw new Error('请补全第 ' + (index + 1) + ' 条流转的状态、操作和角色');
			}
		}
		update(withWorkflow(app, table, { fieldId, initial, transitions: steps, ...(reservation && { reservation }), ...(nodeOnly.length && { nodeOnly }) }, label));
		close();
	}
	return <Dialog expandable title={flow ? '编辑流程' : '创建流程'} confirm={flow ? '保存流程' : '创建流程'} close={close} onConfirm={save}>
		<div className="workflow-setup">
			<label>初始状态<Input required value={initial} onChange={event => {
				const value = event.target.value;
				if (!flow && steps[0]?.from === initial) { patch(0, { from: value }); }
				setInitial(value);
			}} /></label>
			<label>状态字段<NativeSelect disabled={!!flow} value={fieldId} onChange={event => setFieldId(event.target.value)}>
				{!flow && <option value={freshId}>新建专用字段</option>}
				{eligible.map(field => <option key={field.id} value={field.id}
					disabled={nodeOnly.includes(field.id) || used.has(field.id) || dependencies.has(field.id)}>{field.label} · {field.id}</option>)}
			</NativeSelect></label>
			{fieldId === freshId && <label>字段名称<Input required value={label} onChange={event => setLabel(event.target.value)} /></label>}
		</div>
		<small>{flow
			? '调整状态名称不会改写已有记录。发布变更前，需按原流程办结或迁移办理中的记录。'
			: '状态由流程维护，显示在列表和筛选项中。复用已有字段会保留其值，并从编辑表单中移除此字段。'}</small>
		{fieldId === freshId && <small>新状态字段仅授权流转处理人和可编辑、停用此表记录的角色查看。</small>}
		{roles.some(role => role.missing) && <small>灰色角色缺少字段读取权限，请先到「权限」中勾选相应字段。</small>}
		<label><Checkbox checked={!!reservation} onCheckedChange={isChecked => setReservation(isChecked
			? { resource: '', start: '', state: '' } : undefined)} />预约防冲突</label>
		{reservation && <section className="stack">
			<small>同一资源仅在占用状态下排他。结束时间可留空，此时按开始时刻判重。请选择必填字段。</small>
			{(['resource', 'start', 'end'] as const).map(key => <label key={key}>
				{{ resource: '预约资源', start: '开始时间', end: '结束时间' }[key]}
				<NativeSelect required={key !== 'end'} value={reservation[key] ?? ''} onChange={event => {
					const next = { ...reservation, [key]: event.target.value };
					if (!next.end) { delete next.end; }
					setReservation(next);
				}}>
					<option value="">请选择</option>
					{table.fields.filter(item => item.required && (key === 'resource' ? ['text', 'reference'].includes(item.type) : item.type === 'datetime'))
						.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
				</NativeSelect>
			</label>)}
			<label>占用状态<NativeSelect required value={reservation.state} onChange={event => setReservation({ ...reservation, state: event.target.value })}>
				<option value="">请选择</option>
				{[...states].filter(state => state !== initial).map(state => <option key={state}>{state}</option>)}
			</NativeSelect></label>
		</section>}
		{optional.length > 0 && <details className="workflow-settings">
			<summary>仅流程可填 <small>已选 {nodeOnly.length} 项</small></summary>
			<small>勾选后，保存流程时从普通新增和编辑表单移除控件，保留数据列。请在下方指定允许填写的操作。</small>
			<div className="workflow-fields">
				{optional.map(({ id, label }) => <label key={id}>
					<Checkbox aria-label={label + ' · 仅流程可填'} checked={nodeOnly.includes(id)}
						disabled={dependencies.has(id)} onCheckedChange={isChecked => setNodeOnly(isChecked
							? [...nodeOnly, id] : nodeOnly.filter(key => key !== id))} />
					<span>{label}{dependencies.has(id) ? <small>先移除对应表单事件</small>
						: nodeOnly.includes(id) && !used.has(id) && <small>还没有操作填写此项</small>}</span>
				</label>)}
			</div>
			<small>只可选非必填业务字段。取消勾选后，需手动将控件加回普通表单。</small>
		</details>}
		<div className="workflow-steps">
			<datalist id="workflow-states">{[...states].map(state => <option key={state} value={state} />)}</datalist>
			{steps.map((step, index) => <fieldset key={step.id} className="workflow-step" aria-label={'第 ' + (index + 1) + ' 条流转'}>
				<label>从哪个状态<Input required list="workflow-states" value={step.from} onChange={event => patch(index, { from: event.target.value })} /></label>
				<label>操作名称<Input required autoFocus={focus === step.id} placeholder="如 提交审批" value={step.name}
					onChange={event => patch(index, { name: event.target.value })} /></label>
				<label>到哪个状态<Input required list="workflow-states" placeholder="如 待审批" value={step.to}
					onChange={event => patch(index, { to: event.target.value })} /></label>
				<label>执行角色<NativeSelect required value={step.roleId} onChange={event => patch(index, { roleId: event.target.value })}>
					<option disabled value="">选择成员角色</option>
					{roles.map(role => <option key={role.id} value={role.id} disabled={!!role.missing}>
						{role.name}{role.missing && ' · 需可读' + role.missing}
					</option>)}
				</NativeSelect></label>
				<ActionButton icon="trash" variant="ghost" title={'删除第 ' + (index + 1) + ' 条流转'} disabled={steps.length === 1}
					onClick={() => setSteps(steps.filter(item => item !== step))} />
				<StepSettings table={table} step={step} fieldId={fieldId} grant={roles.find(role => role.id === step.roleId)?.grant}
					patch={change => patch(index, change)} focused={edit.kind === 'edit' && focus === step.id} />
			</fieldset>)}
			<ActionButton icon="add" onClick={() => appendStep('')}>添加流转</ActionButton>
			{lastTarget && <ActionButton icon="arrow-right"
				onClick={() => appendStep(lastTarget)}>
				从「{lastTarget}」继续
			</ActionButton>}
		</div>
		<ParticipantAccess app={app} table={table} steps={steps} />
		<small>只有可查看此表的成员角色才能执行操作。新状态可直接输入，也可以选择已有状态。</small>
	</Dialog>;
}

/** Group outgoing operations by their source. Branches and returns stay visible without duplicating the starting state. */
function Diagram({ app, table, open }: Pick<Props, 'app' | 'table'> & { open: (edit: Edit) => void }) {
	const flow = table.workflow!;
	const roles = new Map(participants(app, tablePageId(table.id)).map(role => [role.id, role.name]));
	const fields = new Map(table.fields.map(field => [field.id, field]));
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
				{outgoing.get(state)?.map(step => <Button variant="tool" size="tool" type="button" key={step.id} title={'编辑「' + step.name + '」'}
					onClick={() => open({ kind: 'edit', focus: step.id })}>
					<span className="workflow-action">
						<strong>{step.name}</strong>
						<small><Icon name="person" />{roles.get(step.roleId)}{step.handler && step.handler !== 'role' && ' · ' + handlers[step.handler]}</small>
						{!!step.fields?.length && <small>填写 {step.fields.map(id => {
							const field = fields.get(id)!;
							return field.label + (field.required || step.required?.includes(id) ? '（必填）' : '');
						}).join('、')}</small>}
					</span>
					<Icon name="arrow-right" /><span className="workflow-to">{step.to}</span><Icon name="edit" />
				</Button>)}
				<ActionButton icon="add" variant="ghost" title={'从「' + state + '」添加流转'} onClick={() => open({ kind: 'add', from: state })}>添加流转</ActionButton>
			</div>
		</div>)}
	</div>;
}

export function Workflows({ app, update, onAccess, scopeRef }: Editor & { onAccess: () => void; scopeRef: { current?: DesignScope } }) {
	const [selected, select] = useState(() => app.tables.find(item => item.workflow)?.id);
	const [edit, open] = useState<Edit>();
	const table = app.tables.find(item => item.id === selected) ?? app.tables[0];
	useLayoutEffect(() => {
		scopeRef.current = { kind: 'table', tableId: table.id };
		return () => { scopeRef.current = undefined; };
	}, [scopeRef, table.id]);
	const flow = table.workflow;
	const hasRoles = participants(app, tablePageId(table.id)).length > 0;
	const configured = app.tables.filter(item => item.workflow);
	return <section className="content stack workflow-panel">
		<div className="row">
			<h2>业务流程</h2>
			<SelectSetter label="选择业务表单" value={table.id} onChange={select}
				options={app.pages.map(page => ({ value: page.tableId, label: page.title }))} />
			<span className="grow" />
			{flow && <>
				<ActionButton variant="ghost" icon="trash" onClick={() => open({ kind: 'remove' })}>移除流程</ActionButton>
				<ActionButton icon="edit" variant="default" onClick={() => open({ kind: 'edit' })}>编辑流程</ActionButton>
			</>}
		</div>
		{configured.length > 0 && <div className="row workflow-shortcuts" role="group" aria-label="已配置流程">
			<small>已配置流程</small>
			{configured.map(item => <ActionButton key={item.id} variant="ghost" icon="git-branch" aria-pressed={item.id === table.id}
				onClick={() => select(item.id)}>{pageFor(app, item).title}</ActionButton>)}
		</div>}
		{flow ? <>
			<p>新记录从「{flow.initial}」开始。离开初始状态后，只能通过流转操作填写指定字段。</p>
			{!!flow.nodeOnly?.length && <small>仅流程可填 · {table.fields.filter(field => flow.nodeOnly!.includes(field.id)).map(field => field.label).join('、')}</small>}
			<Diagram app={app} table={table} open={open} />
			<ParticipantAccess app={app} table={table} steps={flow.transitions} />
			<div className="row"><small className="grow">状态字段 · {table.fields.find(field => field.id === flow.fieldId)!.label}</small>
				<ActionButton icon="shield" variant="ghost" onClick={onAccess}>管理角色权限</ActionButton>
			</div>
		</> : !table.publication && <div className="workflow-empty stack">
			<Icon name="git-branch" />
			<h2>为「{table.name}」设置流转流程</h2>
			<p>选择哪个角色能执行哪项操作，以及操作后的状态。只有初始状态的记录可以直接编辑。</p>
			{hasRoles ? <ActionButton icon="add" variant="default" onClick={() => open({ kind: 'add', from: '草稿' })}>创建流程</ActionButton> : <>
				<p>先启用访问控制，并为至少一个成员角色勾选此表的查看权限。未登录访客不能参与流转。</p>
				<ActionButton icon="shield" variant="default" onClick={onAccess}>设置角色权限</ActionButton>
			</>}
		</div>}
		{!flow && !table.catalog && !table.activeFieldId && !table.sources &&
			<PublicationSettings key={table.id} app={app} table={table} update={update} onAccess={onAccess} />}
		{edit && <WorkflowDialog app={app} table={table} update={update} edit={edit} close={() => open(undefined)} />}
	</section>;
}
