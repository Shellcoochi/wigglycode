/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { defaultPage, referencesFor, renameField, type Application, type Field, type Table } from '../../../src/application';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, TablePicker, nextId, type Editor } from './controls';

export const types: Record<Field['type'], string> = {
	text: '文本', number: '数字', datetime: '日期时间', boolean: '布尔值', reference: '关联表'
};

const cardWidth = 238;
const rowHeight = 32;
const headerHeight = 42;
const cardHeight = (table: Table) => headerHeight + (table.fields.length + 2) * rowHeight + 2;

/** Keep the table's edit form and the default page in sync without reordering user-selected columns. */
function saveField(app: Application, table: Table, original: Field | undefined, field: Field, active: boolean) {
	const result = original && original.id !== field.id
		? renameField(app, table.id, original.id, field.id)
		: structuredClone(app);
	const target = result.tables.find(item => item.id === table.id)!;
	const page = result.pages.find(item => item.tableId === table.id)!;
	const previousActive = target.activeFieldId;
	if (original) {
		target.fields[table.fields.indexOf(original)] = field;
	} else {
		target.fields.push(field);
		page.columns.push(field.id);
		if (field.type === 'reference' || field.type === 'boolean') {
			page.filters.push(field.id);
		}
	}
	if (active) {
		target.activeFieldId = field.id;
		page.fields = page.fields.filter(id => id !== field.id);
	} else if (previousActive === field.id) {
		delete target.activeFieldId;
	}
	for (const item of target.fields) {
		const include = item.required || (!original && item.id === field.id) || item.id === previousActive;
		if (include && item.id !== target.activeFieldId && !page.fields.includes(item.id)) {
			page.fields.push(item.id);
		}
	}
	return result;
}

type ModelAction = { kind: 'create' } | { kind: 'rename' | 'remove'; table: Table }
	| { kind: 'field'; table: Table; field?: Field } | { kind: 'drop'; table: Table; field: Field };

function ModelDialog({ app, action, commit, close }: {
	app: Application;
	action: ModelAction;
	commit: (app: Application, tableId?: string) => void;
	close: () => void;
}) {
	const table = action.kind === 'create' ? undefined : action.table;
	const original = action.kind === 'field' || action.kind === 'drop' ? action.field : undefined;
	const [name, setName] = useState(table?.name ?? '');
	const [tableId, setTableId] = useState(table?.id ?? nextId('table', app.tables));
	const [field, setField] = useState<Field>(original ?? {
		id: nextId('field', table?.fields ?? []), type: 'text', label: '', required: true, unique: false
	});
	const [active, setActive] = useState(!!original && original.id === table?.activeFieldId);
	const uses = table && original ? referencesFor(app, table.id, original.id) : [];

	if (action.kind === 'drop' || action.kind === 'remove') {
		const id = action.table.id;
		const remove = () => {
			const result = structuredClone(app);
			if (original) {
				const target = result.tables.find(item => item.id === id)!;
				target.fields = target.fields.filter(item => item.id !== original.id);
				if (target.activeFieldId === original.id) {
					delete target.activeFieldId;
				}
				const page = result.pages.find(item => item.tableId === id)!;
				for (const key of ['fields', 'columns', 'filters'] as const) {
					page[key] = page[key].filter(value => value !== original.id);
				}
			} else {
				result.tables = result.tables.filter(item => item.id !== id);
				result.pages = result.pages.filter(item => item.tableId !== id);
				result.rules = result.rules.filter(item => item.tableId !== id);
			}
			commit(result);
		};
		return <Dialog title={original ? '删除字段' : '删除数据表'} close={close} onConfirm={remove} danger confirm="删除">
			<p>确定从设计中移除「{original?.label ?? name}」？{!original && '对应的页面与写入规则也会移除。'}</p>
			{uses.length > 0 && <p>相关引用：{uses.join('、')}</p>}
			<small>请先解除其他表、规则和表达式中的引用。变更数据库前请预检迁移。</small>
		</Dialog>;
	}

	const save = () => {
		if (!table) {
			const x = 32 + app.tables.length % 2 * 362;
			const y = Math.max(32, ...app.tables.filter(t => Math.abs(t.x - x) < cardWidth).map(t => t.y + cardHeight(t) + 40));
			const added: Table = { id: tableId, name, x, y, fields: [field] };
			if (active) { added.activeFieldId = field.id; }
			commit({ ...app, tables: [...app.tables, added], pages: [...app.pages, defaultPage(added)] }, added.id);
		} else if (action.kind === 'rename') {
			commit({
				...app,
				tables: app.tables.map(t => t === table ? { ...t, name } : t),
				pages: app.pages.map(p => p.tableId === table.id && p.title === table.name ? { ...p, title: name } : p)
			});
		} else {
			commit(saveField(app, table, original, field, active));
		}
	};
	const title = !table ? '新建数据表' : action.kind === 'rename' ? '修改表名' : original ? '编辑字段' : '添加字段';
	return <Dialog title={title} close={close} onConfirm={save} confirm={!table ? '创建数据表' : '确定'}>
		{(!table || action.kind === 'rename') && <div className="pair">
			<label>表名<Input required value={name} placeholder="例如 客户" onChange={e => setName(e.target.value)} /></label>
			<label>接口标识<Input required readOnly={!!table} value={tableId} onChange={e => setTableId(e.target.value)} /></label>
		</div>}
		{!table && <><small>主键 ID 和创建时间由系统生成。添加第一个业务字段后即可创建页面和接口。</small><h3>首个字段</h3></>}
		{action.kind !== 'rename' && <>
			<div className="pair">
				<label>字段名<Input required value={field.label} placeholder="例如 客户编号" onChange={e => setField({ ...field, label: e.target.value })} /></label>
				<label>字段标识<Input required value={field.id} onChange={e => setField({ ...field, id: e.target.value })} /></label>
			</div>
			<small>标识以字母开头，可包含数字和下划线。保留默认标识即可开始使用。</small>
			<label>数据类型<select value={field.type} onChange={e => {
				const type = e.target.value as Field['type'];
				const next = { ...field, type };
				if (type === 'reference') {
					next.reference = app.tables[0].id;
				} else {
					delete next.reference;
				}
				setActive(false);
				setField(next);
			}}>
				{Object.entries(types).map(([value, label]) => <option key={value} value={value} disabled={value === 'reference' && !app.tables.length}>{label}</option>)}
			</select></label>
			{field.type === 'reference' && <label>关联到<select value={field.reference} onChange={e => setField({ ...field, reference: e.target.value })}>
				{app.tables.map(t => <option value={t.id} key={t.id}>{t.name} · ID</option>)}
			</select></label>}
			<div className="row">
				<label><input type="checkbox" checked={field.required} onChange={e => setField({ ...field, required: e.target.checked })} />必填</label>
				<label><input type="checkbox" disabled={active} checked={field.unique} onChange={e => setField({ ...field, unique: e.target.checked })} />唯一</label>
				{field.type === 'boolean' && <label><input type="checkbox" checked={active} onChange={e => {
					setActive(e.target.checked);
					if (e.target.checked) { setField({ ...field, unique: false }); }
				}} />作为启用状态</label>}
			</div>
			{active && <small>新记录默认启用。停用操作由系统处理，此字段不出现在编辑表单内。</small>}
			{uses.length > 0 && <aside>修改标识将同步更新 {uses.length} 处引用<p>{uses.join('、')}</p></aside>}
		</>}
	</Dialog>;
}

/** Draw foreign keys against the same fixed row metrics as the DOM cards, including self-references. */
function Links({ tables }: { tables: Table[] }) {
	return <svg className="links" aria-hidden="true">
		{tables.flatMap(table => table.fields.map((field, index) => {
			if (!field.reference) { return null; }
			const parent = tables.find(t => t.id === field.reference)!;
			const right = table.x >= parent.x;
			const outside = Math.abs(table.x - parent.x) < cardWidth + 40;
			const x = parent.x + (right || outside ? cardWidth : 0);
			const y = parent.y + headerHeight + rowHeight / 2;
			const endX = table.x + (!right || outside ? cardWidth : 0);
			const endY = table.y + headerHeight + (index + 1.5) * rowHeight;
			const bend = outside ? Math.max(x, endX) + 44 : (x + endX) / 2;
			return <g key={table.id + '.' + field.id}>
				<path d={'M' + x + ' ' + y + ' H' + bend + ' V' + endY + ' H' + endX} />
				<circle cx={x} cy={y} r="3" /><circle cx={endX} cy={endY} r="3" />
				<text x={x + (bend > x ? 12 : -12)} y={y - 5}>1</text>
				<text x={endX + (bend > endX ? 12 : -12)} y={endY - 5}>{field.unique ? '1' : 'N'}</text>
			</g>;
		}))}
	</svg>;
}

export function Model({ app, table, select, update, welcome }: Pick<Editor, 'app' | 'update'> & {
	table?: Table;
	select: (id: string) => void;
	welcome: ReactNode;
}) {
	const [action, setAction] = useState<ModelAction>();
	const [moving, setMoving] = useState<Table>();
	const start = useRef({ x: 0, y: 0 });
	const canvas = useRef<HTMLDivElement>(null);
	const tables = app.tables.map(item => moving?.id === item.id ? moving : item);

	function position(item: Table, event: PointerEvent) {
		return { ...item, x: Math.max(0, item.x + event.clientX - start.current.x), y: Math.max(0, item.y + event.clientY - start.current.y) };
	}

	function focusTable(id: string) {
		select(id);
		requestAnimationFrame(() => {
			canvas.current?.querySelector('[data-table="' + id + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		});
	}

	return <>
		{!table ? <section className="welcome">
			<h1>创建全栈应用</h1>
			<p>从数据表开始，自动生成接口和页面。也可以从模板或需求描述开始。</p>
			<div className="starts">
				<button onClick={() => setAction({ kind: 'create' })}>
					<Icon name="new-file" /><h2>空白应用</h2><p>设计第一张数据表</p>
				</button>
				{welcome}
			</div>
		</section> : <div className="model-layout">
			<div className="diagram">
				<div className="row tools">
					<TablePicker app={app} table={table} select={focusTable} />
					<span className="grow" /><ActionButton icon="add" onClick={() => setAction({ kind: 'create' })}>新建表</ActionButton>
				</div>
				<div className="board" ref={canvas}>
					<div className="sheet" style={{
						width: Math.max(...tables.map(t => t.x + cardWidth + 60)),
						height: Math.max(...tables.map(t => t.y + cardHeight(t) + 48))
					}}>
						<Links tables={tables} />
						{tables.map(t => <article key={t.id} data-table={t.id} className={table.id === t.id ? 'selected' : ''}
							style={{ left: t.x, top: t.y, width: cardWidth }} onClick={() => select(t.id)}>
							<button className="table-title" style={{ height: headerHeight }} title="拖动调整布局"
								onPointerDown={e => {
									if (e.button !== 0) { return; }
									e.currentTarget.setPointerCapture(e.pointerId);
									start.current = { x: e.clientX, y: e.clientY };
									select(t.id);
								}}
								onPointerMove={e => {
									if (e.currentTarget.hasPointerCapture(e.pointerId)) {
										setMoving(position(app.tables.find(item => item.id === t.id)!, e));
									}
								}}
								onPointerCancel={() => setMoving(undefined)}
								onPointerUp={e => {
									if (!e.currentTarget.hasPointerCapture(e.pointerId)) { return; }
									const origin = app.tables.find(item => item.id === t.id)!;
									const end = position(origin, e);
									if (origin.x !== end.x || origin.y !== end.y) {
										update({ ...app, tables: app.tables.map(item => item === origin ? end : item) });
									}
									setMoving(undefined);
								}}>
								<Icon name="table" /><strong>{t.name}</strong><code>{t.id}</code>
							</button>
							<div className="db-row system" style={{ height: rowHeight }}><Icon name="key" />ID<small>主键</small></div>
							{t.fields.map(f => <button key={f.id} className="db-row" style={{ height: rowHeight }} title={f.label + ' · ' + f.id}
								onClick={() => setAction({ kind: 'field', table: t, field: f })}>
								{f.type === 'reference' && <Icon name="link" />}
								<span>{f.label}</span>{f.required && <b>*</b>}
								{f.unique && <em>唯一</em>}
								<small>{t.activeFieldId === f.id ? '启用状态' : types[f.type]}</small>
							</button>)}
							<div className="db-row system" style={{ height: rowHeight }}>创建时间<small>系统</small></div>
						</article>)}
					</div>
				</div>
				<small className="caption">拖动表头调整布局 · 点击字段编辑属性 · * 必填</small>
			</div>
			<section className="inspector stack">
				<div className="row"><h2>{table.name}</h2><span className="grow" />
					<ActionButton icon="edit" title="修改表名" variant="ghost" onClick={() => setAction({ kind: 'rename', table })} />
					<ActionButton icon="trash" title="删除数据表" variant="ghost" onClick={() => setAction({ kind: 'remove', table })} />
				</div>
				<code>/api/{table.id}</code>
				<div className="row"><h3>字段 · {table.fields.length}</h3><span className="grow" />
					<ActionButton icon="add" onClick={() => setAction({ kind: 'field', table })}>添加字段</ActionButton>
				</div>
				<div>{table.fields.map(f => <div className="row property" key={f.id}>
					<button className="grow" onClick={() => setAction({ kind: 'field', table, field: f })}>
						{f.label}<code>{f.id}</code>
					</button>
					<small>{types[f.type]}</small>
					<ActionButton icon="trash" title={'删除字段 ' + f.label} disabled={table.fields.length === 1} variant="ghost" onClick={() => setAction({ kind: 'drop', table, field: f })} />
				</div>)}</div>
				<h3>表关系</h3>
				{!app.tables.some(t => t.fields.some(f => f.reference && (t.id === table.id || f.reference === table.id))) &&
					<small>添加「关联表」类型的字段，将记录关联到另一张表的主键。</small>}
				{app.tables.flatMap(t => t.fields.filter(f => f.reference && (t.id === table.id || f.reference === table.id)).map(f =>
					<button key={t.id + '.' + f.id} className="relation" onClick={() => setAction({ kind: 'field', table: t, field: f })}>
						{t.name} · {f.label} → {app.tables.find(item => item.id === f.reference)!.name} · ID
					</button>
				))}
			</section>
		</div>}
		{action && <ModelDialog action={action} app={app} close={() => setAction(undefined)} commit={(result, id) => {
			update(result);
			setAction(undefined);
			if (id) { focusTable(id); }
		}} />}
	</>;
}
