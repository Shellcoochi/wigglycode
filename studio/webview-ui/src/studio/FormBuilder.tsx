/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { useMemo, useState, type DragEvent } from 'react';
import { appendField, defaultPage, editableField, tableGrants, validateApplication, type Application, type Field, type Table } from '../../../src/application';
import { formDependencies } from '../../../src/formEvents';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, nextId } from './controls';
import { FieldConstraints, patchField, nextTablePosition, types } from './Model';
import { PageDrag } from './pageMove';
import { fieldFor, pageFor } from './RecordFields';
import './formBuilder.css';

const tools = [
	{ type: 'text', name: '单行文本', icon: 'form-text' },
	{ type: 'text', name: '多行文本', icon: 'form-paragraph', multiline: true },
	{ type: 'number', name: '数字', icon: 'form-number' },
	{ type: 'datetime', name: '日期时间', icon: 'form-time' },
	{ type: 'boolean', name: '是非选择', icon: 'form-toggle' },
	{ type: 'reference', name: '关联记录', icon: 'link' }
] as const;

/** Keep the drag key stable while a new field's API identifier is being edited. */
interface Control {
	key: string;
	field: Field;
	created: boolean;
}

/** Only bindings are removed. The original table columns and their data survive a layout edit. */
function boundFields(app: Application, table: Table): Control[] {
	return pageFor(app, table).fields.map(id => ({ key: id, field: fieldFor(table, id), created: false }));
}

/** Resolve the exact schema shown at confirmation without writing a partial change into history. */
function planForm(app: Application, target: Table | undefined, name: string, id: string, fields: Control[]) {
	const next = structuredClone(app);
	if (target) {
		const table = next.tables.find(item => item.id === target.id)!;
		for (const { field, created } of fields) {
			if (created) { appendField(next, table, field); }
		}
		pageFor(next, table).fields = fields.map(item => item.field.id);
	} else {
		const table = { id, name, fields: fields.map(item => item.field), ...nextTablePosition(app.tables) };
		next.tables.push(table);
		next.pages.push(defaultPage(table));
	}
	return validateApplication(next);
}

/** Show exactly which columns will be created, reused or retained outside the form. */
function FormReview({ table, target, fields, protectedApp }: {
	table: Table; target?: Table; fields: Control[]; protectedApp: boolean;
}) {
	const added = fields.filter(item => item.created);
	const removed = target?.fields.filter(field => !fields.some(item => item.field === field)) ?? [];
	return <div className="form-review stack">
		<div>
			<h3><Icon name="table" />{target ? '复用' : '新建'}「{table.name}」<code>{table.id}</code></h3>
			<small>{target ? '更新这张表的新增与编辑表单，保留列表和筛选配置。' : '同时生成列表、录入表单和数据接口。'}</small>
		</div>
		<div>
			<h3>新增 {added.length} 个字段 · 复用 {fields.length - added.length} 个字段</h3>
			{fields.map(({ field, key, created }) => <div key={key} className="property row">
				<strong className="grow">{field.label}</strong><code>{field.id}</code>
				<small>{field.multiline ? '多行文本' : types[field.type]}{field.required && ' · 必填'}{field.unique && ' · 唯一'}</small>
				<span>{created ? '新增' : '复用'}</span>
			</div>)}
		</div>
		{removed.length > 0 && <p>保留原字段与数据，表单中不显示{removed.map(field => '「' + field.label + '」').join('、')}。</p>}
		{target && added.some(item => item.field.required || item.field.unique) && <small className="issue">
			已有数据库新增必填或唯一字段须手动迁移。请先在「发布」预检迁移。
		</small>}
		{protectedApp && added.length > 0 && <small>新字段不会自动授权。请在「权限」中为角色分配所需的字段和操作。</small>}
	</div>;
}

/** A local draft unifies click, drag and keyboard placement. Confirmation adds one workbench revision. */
export function FormBuilder({ app, table, close, commit }: {
	app: Application; table?: Table; close: () => void; commit: (app: Application, tableId: string) => void;
}) {
	const [target, setTarget] = useState(table);
	const [name, setName] = useState('');
	const [id, setId] = useState(() => nextId('table', app.tables));
	const [fields, setFields] = useState<Control[]>(() => table ? boundFields(app, table) : []);
	const [review, setReview] = useState<Application>();
	const [insertion, setInsertion] = useState<number>();
	const drag = useMemo(() => new PageDrag(), []);
	const dependencies = target && formDependencies(target);
	const available = target?.fields.filter(field => editableField(target, field.id) &&
		!target.workflow?.nodeOnly?.includes(field.id) && !fields.some(item => item.field === field));
	const hasCreators = target && tableGrants(app, target.id).some(({ grant }) => grant.actions.includes('create'));
	const tableId = target?.id ?? id;

	/** Switching the destination keeps new controls, but never copies bindings from another table. */
	function choose(value: string) {
		const next = app.tables.find(item => item.id === value);
		setTarget(next);
		setFields([...(next ? boundFields(app, next) : []), ...fields.filter(item => item.created)]);
	}

	function insert(item: Control, index: number) {
		const next = [...fields];
		next.splice(index, 0, item);
		setFields(next);
	}

	function move(from: number, to: number) {
		if (from === to) { return; }
		const next = [...fields];
		next.splice(to, 0, ...next.splice(from, 1));
		setFields(next);
	}

	function edit(control: Control, patch: Partial<Field>) {
		setFields(fields.map(item => item === control ? { ...item, field: patchField(item.field, patch) } : item));
	}

	function add(tool: typeof tools[number], index: number) {
		const taken = [...(target?.fields ?? []), ...fields.map(item => item.field)];
		const field: Field = {
			id: nextId('field', taken), label: '', type: tool.type, required: false, unique: false
		};
		if ('multiline' in tool) { field.multiline = tool.multiline; }
		if (tool.type === 'reference') { field.reference = ''; }
		insert({ key: crypto.randomUUID(), created: true, field }, index);
	}

	function palette(key: string, icon: string, label: string, place: (index: number) => void, disabled = false) {
		return <ActionButton key={key} icon={icon} draggable={!disabled} disabled={disabled} onClick={() => place(fields.length)}
			onDragStart={event => drag.start(event.dataTransfer, { kind: 'insert', id: key, insert: (_, index) => place(index) })}>
			{label}
		</ActionButton>;
	}

	function end() {
		drag.end();
		setInsertion(undefined);
	}

	/** The indicator is a gap before removal. Adjust it once when moving down the list. */
	function project(event: DragEvent<HTMLDivElement>, dropping: boolean) {
		const source = drag.source;
		if (!source || !drag.accepts(event.dataTransfer, dropping)) { return; }
		event.preventDefault();
		const row = (event.target as Element).closest<HTMLElement>('[data-form-row]');
		let index = fields.length;
		if (row) {
			const rect = row.getBoundingClientRect();
			index = Number(row.dataset.formRow) + Number(event.clientY >= rect.top + rect.height / 2);
		}
		if (!dropping) { setInsertion(index); return; }
		if (source.kind === 'insert') { source.insert('root', index); }
		else {
			const from = fields.findIndex(item => item.key === source.id);
			move(from, index - Number(index > from));
		}
		end();
	}

	if (review) {
		return <Dialog expandable key="review" title="确认表单与数据表" confirm={target ? '应用变更' : '创建表单'} close={close}
			extraAction={<ActionButton icon="edit" onClick={() => setReview(undefined)}>返回编辑</ActionButton>}
			onConfirm={() => commit(review, tableId)}>
			<FormReview target={target} table={review.tables.find(item => item.id === tableId)!} fields={fields} protectedApp={!!app.access} />
		</Dialog>;
	}
	return <Dialog expandable key="fields" title={table ? '设计表单字段' : '从表单开始'} confirm="核对数据表" close={close}
		disabled={!fields.length} onConfirm={() => setReview(planForm(app, target, name, id, fields))}>
		<div className="form-builder stack" onDragEnd={end}>
			<div className="row form-destination">
				{!table && app.tables.length > 0 && <label>保存到<NativeSelect value={target?.id ?? ''} onChange={event => choose(event.target.value)}>
					<option value="">新建数据表</option>
					{app.tables.map(item => <option key={item.id} value={item.id}>复用「{item.name}」</option>)}
				</NativeSelect></label>}
				{target ? <div className="grow">
					<h3>{pageFor(app, target).title}</h3>
					<small>移除控件会保留原字段。{hasCreators && '新增字段请先设为选填，配置新增权限后可再设为必填。'}</small>
				</div> : <>
					<label className="grow">表单名称<Input autoFocus required placeholder="例如 场地申请" value={name} onChange={event => setName(event.target.value)} /></label>
					<label>表标识<Input required aria-label="表标识" value={id} onChange={event => setId(event.target.value)} /></label>
				</>}
			</div>
			<div className="form-composer">
				<div className="form-tools">
					<h3>添加控件</h3>
					<small>点击添加，或拖到指定位置</small>
					<div className="form-choices">
						{tools.map(tool => palette(tool.icon, tool.icon, tool.name, index => add(tool, index), tool.type === 'reference' && !app.tables.length))}
					</div>
					{!app.tables.length && <small>已有其他表后可添加关联记录。</small>}
					{!!available?.length && <>
						<h3>复用已有字段</h3>
						<div className="form-choices">
							{available.map(field => palette(field.id, 'add', field.label, index => insert({ key: field.id, field, created: false }, index)))}
						</div>
					</>}
				</div>
				<div className="form-stack" onDragOver={event => project(event, false)} onDrop={event => project(event, true)}
					onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setInsertion(undefined); } }}>
					{fields.map((item, index) => {
						const { field, created } = item;
						const bound = dependencies?.has(field.id) && !created;
						const label = field.label || '第 ' + (index + 1) + ' 项';
						return <div className="form-control" key={item.key} data-form-row={index} data-before={insertion === index}>
							<div className="row">
								<span className="form-grip" title="拖动排序" draggable
									onDragStart={event => drag.start(event.dataTransfer, { kind: 'move', id: item.key })}><Icon name="form-grip-icon" /></span>
								<small>{field.multiline ? '多行文本' : types[field.type]}</small>
								{created ? <Input className="grow" autoFocus required aria-label={'字段名 ' + (index + 1)} value={field.label}
									placeholder="输入字段名称" onChange={event => edit(item, { label: event.target.value })} />
									: <strong className="grow">{field.label}</strong>}
								<label><Checkbox checked={field.required} disabled={!created || hasCreators && !field.required}
									onCheckedChange={isChecked => edit(item, { required: isChecked })} />必填</label>
								<div className="form-move">
									<ActionButton icon="chevron-up" title={'上移控件 ' + label} variant="ghost" disabled={!index} onClick={() => move(index, index - 1)} />
									<ActionButton icon="chevron-down" title={'下移控件 ' + label} variant="ghost" disabled={index === fields.length - 1} onClick={() => move(index, index + 1)} />
									<ActionButton icon="trash" title={'移除控件 ' + label} variant="ghost" disabled={bound || !created && field.required}
										onClick={() => setFields(fields.filter(other => other !== item))} />
								</div>
							</div>
							{created && <FieldConstraints field={field} access={!!app.access} change={patch => edit(item, patch)} />}
							{created ? <div className="row form-storage">
								<label>字段标识<Input required value={field.id} onChange={event => edit(item, { id: event.target.value })} /></label>
								{field.type === 'reference' && <label>关联到<NativeSelect required value={field.reference} onChange={event => edit(item, { reference: event.target.value })}>
									<option value="" disabled>选择数据表</option>
									{app.tables.map(parent => <option key={parent.id} value={parent.id}>{parent.name}</option>)}
								</NativeSelect></label>}
								<label><Checkbox checked={field.unique} onCheckedChange={isChecked => edit(item, { unique: isChecked })} />唯一</label>
							</div> : <small className="form-storage">已有字段 · {field.id}{bound && ' · 表单事件引用'}</small>}
						</div>;
					})}
					<div className="form-drop" data-before={insertion === fields.length}>
						{!fields.length && <Icon name="form-builder" />}
						{fields.length ? '拖到这里追加控件' : '拖入第一个控件，开始设计表单'}
					</div>
				</div>
			</div>
			<small>标识已自动填写，可按需修改。使用字母开头，支持数字和下划线。</small>
		</div>
	</Dialog>;
}
