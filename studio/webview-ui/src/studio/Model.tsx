/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { pageUsage } from './pageUsage';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { tablePageId, appendField, changeColumnField, defaultPage, referencesFor, renameField, setFieldLabel, tableGrants, type Application, type Field, type Table } from '../../../src/application';
import { productTable } from '../../../src/starters';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, TablePicker, nextId, type Editor } from './controls';

export const types: Record<Field['type'], string> = {
	text: '文本', number: '数字', datetime: '日期时间', boolean: '布尔值', reference: '关联表'
};

const cardWidth = 238;
const rowHeight = 32;
const headerHeight = 42;
const cardHeight = (table: Table) => headerHeight + (table.fields.length + 2) * rowHeight + 2;

/** Both table-first and form-first creation must leave space for the existing diagram cards. */
export function nextTablePosition(tables: Table[]) {
	const x = 32 + tables.length % 2 * 362;
	const y = Math.max(32, ...tables.filter(t => Math.abs(t.x - x) < cardWidth).map(t => t.y + cardHeight(t) + 40));
	return { x, y };
}

/** Keep the table's edit form and the default page in sync without reordering user-selected columns. */
function saveField(app: Application, table: Table, original: Field | undefined, field: Field, active: boolean) {
	const result = original && original.id !== field.id
		? renameField(app, table.id, original.id, field.id)
		: structuredClone(app);
	const target = result.tables.find(item => item.id === table.id)!;
	const page = result.pages.find(item => item.tableId === table.id)!;
	const previousActive = target.activeFieldId;
	if (original) {
		const index = table.fields.indexOf(original);
		if (original.label !== field.label) { setFieldLabel(result, target, target.fields[index], field.label); }
		target.fields[index] = field;
	} else {
		appendField(result, target, field);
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

type Catalog = NonNullable<Table['catalog']>;
const catalogLabels = [['nameField', '名称'], ['priceField', '单价'], ['stockField', '库存']] as const;

/** Creating a catalog supplies its core fields. Existing tables require an explicit mapping. */
function CatalogSettings({ app, table, enabled, toggle, mapping, change }: {
	app: Application;
	table?: Table;
	enabled: boolean;
	toggle: (value: boolean) => void;
	mapping: Catalog;
	change: (value: Catalog) => void;
}) {
	const names = table?.fields.filter(item => item.type === 'text' && item.required && !item.multiline) ?? [];
	const quantities = table?.fields.filter(item => item.type === 'number' && item.required && !item.unique) ?? [];
	const unavailable = !app.access ? '请先在「权限」中启用访问控制。'
		: table?.workflow ? '商品表不能同时使用审批流程。'
			: table && (!names.length || quantities.length < 2) ? '需要一个必填单行文本字段、两个必填且非唯一的数字字段。' : '';
	function binding(key: keyof Catalog, title: string, fields: Field[]) {
		return <label>{title}<NativeSelect required value={mapping[key]} onChange={event => change({ ...mapping, [key]: event.target.value })}>
			<option value="" disabled>选择字段</option>
			{fields.map(item => <option value={item.id} key={item.id}>{item.label} · {item.id}</option>)}
		</NativeSelect></label>;
	}
	return <aside className="stack">
		<label><Checkbox disabled={!!unavailable} checked={enabled} onCheckedChange={isChecked => toggle(isChecked)} />设为商品表</label>
		{unavailable && <small>{unavailable}</small>}
		{enabled && (table ? <>
			{binding('nameField', '商品名称', names)}
			<div className="pair">
				{binding('priceField', '单价（元）', quantities)}
				{binding('stockField', '库存', quantities)}
			</div>
			{mapping.priceField && mapping.priceField === mapping.stockField && <p className="error" role="alert">单价和库存需要使用不同的字段。</p>}
		</> : <p>自动添加商品名称、单价（元）和库存三个必填字段。</p>)}
		{enabled && <small>单价须大于零，最多两位小数。库存须为非负整数。添加「商品橱窗」后，为购买者授予「查看」和「下单」权限。</small>}
		{!enabled && table?.catalog && <small>取消前请先移除商品橱窗和订单权限。商品数据和字段将保留。</small>}
	</aside>;
}

/* Apply optional field changes without serializing cleared properties in the editor's undo history. */
export function patchField(field: Field, change: Partial<Field>): Field {
	const next = { ...field, ...change };
	if (!next.unique || !next.organizationUnique) { delete next.organizationUnique; }
	if (!next.mobile) { delete next.mobile; }
	if (next.minimum === undefined) { delete next.minimum; }
	if (next.maximum === undefined) { delete next.maximum; }
	return next;
}

/** Optional constraints share the same controls in the model and the form wizard. */
export function FieldConstraints({ field, access, change }: {
	field: Field; access: boolean; change: (patch: Partial<Field>) => void
}) {
	return <>
		{field.type === 'text' && <label><Checkbox checked={!!field.mobile}
			onCheckedChange={isChecked => change({ mobile: isChecked || undefined })} />中国大陆手机号</label>}
		{field.type === 'number' && <div className="pair">{(['minimum', 'maximum'] as const).map(key =>
			<label key={key}>{key === 'minimum' ? '最小值' : '最大值'}<Input type="number" step="any" value={field[key] ?? ''}
				onChange={event => change({ [key]: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label>)}</div>}
		{access && field.unique && ['text', 'number'].includes(field.type) && <label><Checkbox checked={!!field.organizationUnique}
			onCheckedChange={isChecked => change({ organizationUnique: isChecked || undefined })} />仅组织内唯一</label>}
	</>;
}

/** Edit a table or a field in a single validated design revision. */
export function ModelDialog({ app, action, commit, close }: {
	app: Application;
	action: ModelAction;
	commit: (app: Application, tableId?: string) => void;
	close: () => void;
}) {
	const table = action.kind === 'create' ? undefined : action.table;
	const original = action.kind === 'field' || action.kind === 'drop' ? action.field : undefined;
	const readers = action.kind === 'field' && !original ? tableGrants(app, action.table.id) : [];
	const creators = readers.some(({ grant }) => grant.actions.includes('create'));
	const [name, setName] = useState(table?.name ?? '');
	const [tableId, setTableId] = useState(table?.id ?? nextId('table', app.tables));
	const [field, setField] = useState<Field>(original ?? {
		id: nextId('field', table?.fields ?? []), type: 'text', label: '', required: !creators, unique: false
	});
	const [active, setActive] = useState(!!original && original.id === table?.activeFieldId);
	const [names, setNames] = useState(table?.sampleNames?.join('，') ?? '');
	const [shipping, setShipping] = useState(!!table?.shipping);
	const [catalog, setCatalog] = useState(!!table?.catalog);
	const [mapping, setMapping] = useState<Catalog>(table?.catalog ?? { nameField: '', priceField: '', stockField: '' });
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
				changeColumnField(result, id, original.id);
				for (const key of ['fields', 'columns', 'filters'] as const) {
					page[key] = page[key].filter(value => value !== original.id);
				}
				// Preserve an empty grant as an explicit denial, even if the last allowed field was removed.
				for (const { grant } of tableGrants(result, id)) {
					if (grant.readFields) { grant.readFields = grant.readFields.filter(value => value !== original.id); }
					if (grant.writeFields) { grant.writeFields = grant.writeFields.filter(value => value !== original.id); }
				}
			} else {
				result.tables = result.tables.filter(item => item.id !== id);
				result.pages = result.pages.filter(item => item.tableId !== id);
				result.rules = result.rules.filter(item => item.tableId !== id);
			}
			commit(result);
		};
		return <Dialog title={original ? '删除字段' : '删除数据表'} close={close} onConfirm={remove} danger confirm="删除">
			<p>确定从设计中移除「{original?.label ?? name}」？{original ? '关联的字段权限也会移除。' : '对应的页面与写入规则也会移除。'}</p>
			{uses.length > 0 && <p>相关引用：{uses.join('、')}</p>}
			<small>请先解除其他表、规则和表达式中的引用。变更数据库前请预检迁移。</small>
		</Dialog>;
	}

	const save = () => {
		const samples = names.split(/[,，]/).map(name => name.trim()).filter(Boolean);
		if (catalog && samples.length > 3) { throw new Error('最多填写三个样例商品名'); }
		if (!table) {
			const { x, y } = nextTablePosition(app.tables);
			const added: Table = catalog ? productTable(tableId, name, x, y) : { id: tableId, name, x, y, fields: [field] };
			if (catalog && samples.length) { added.sampleNames = samples; }
			if (catalog && shipping) { added.shipping = true; }
			if (!catalog && active) { added.activeFieldId = field.id; }
			commit({ ...app, tables: [...app.tables, added], pages: [...app.pages, defaultPage(added)] }, added.id);
		} else if (action.kind === 'rename') {
			const changed = { ...table, name };
			if (catalog && samples.length) { changed.sampleNames = samples; } else { delete changed.sampleNames; }
			if (catalog && shipping) { changed.shipping = true; } else { delete changed.shipping; }
			if (catalog) { changed.catalog = mapping; }
			else { delete changed.catalog; }
			commit({
				...app,
				tables: app.tables.map(t => t === table ? changed : t),
				pages: app.pages.map(p => p.tableId === table.id && p.title === table.name ? { ...p, title: name } : p)
			});
		} else {
			commit(saveField(app, table, original, field, active));
		}
	};
	const title = !table ? '新建数据表' : action.kind === 'rename' ? '编辑数据表' : original ? '编辑字段' : '添加字段';
	return <Dialog title={title} close={close} onConfirm={save} confirm={!table ? '创建数据表' : '确定'}>
		{(!table || action.kind === 'rename') && <div className="pair">
			<label>表名<Input required value={name} placeholder="例如 客户" onChange={e => setName(e.target.value)} /></label>
			<label>接口标识<Input required readOnly={!!table} value={tableId} onChange={e => setTableId(e.target.value)} /></label>
		</div>}
		{(!table || action.kind === 'rename') && <CatalogSettings app={app} table={table} enabled={catalog} toggle={setCatalog} mapping={mapping} change={setMapping} />}
		{catalog && (!table || action.kind === 'rename') && <label>样例商品名（仅预览）<Input aria-label="样例商品名" value={names}
			placeholder="最多三个，用逗号分隔" onChange={event => setNames(event.target.value)} /></label>}
		{catalog && (!table || action.kind === 'rename') && <label><Checkbox checked={shipping}
			onCheckedChange={isChecked => setShipping(isChecked)} />实物配送，结算时必填收货信息</label>}
		{!table && !catalog && <><small>主键 ID 和创建时间由系统生成。添加第一个业务字段后即可创建页面和接口。</small><h3>首个字段</h3></>}
		{(action.kind === 'field' || !table && !catalog) && <>
			<div className="pair">
				<label>字段名<Input required value={field.label} placeholder="例如 客户编号" onChange={e => setField({ ...field, label: e.target.value })} /></label>
				<label>字段标识<Input required value={field.id} onChange={e => setField({ ...field, id: e.target.value })} /></label>
			</div>
			<small>标识以字母开头，可包含数字和下划线。保留默认标识即可开始使用。</small>
			<label>数据类型<NativeSelect value={field.type} onChange={e => {
				const type = e.target.value as Field['type'];
				const next = { ...field, type };
				if (type !== 'text') { delete next.multiline; }
				if (type === 'reference') {
					next.reference = app.tables[0].id;
				} else {
					delete next.reference;
				}
				delete next.mobile;
				delete next.minimum;
				delete next.maximum;
				delete next.organizationUnique;
				setActive(false);
				setField(next);
			}}>
				{Object.entries(types).map(([value, label]) => <option key={value} value={value} disabled={value === 'reference' && !app.tables.length}>{label}</option>)}
			</NativeSelect></label>
			{field.type === 'reference' && <label>关联到<NativeSelect value={field.reference} onChange={e => setField({ ...field, reference: e.target.value })}>
				{app.tables.map(t => <option value={t.id} key={t.id}>{t.name} · ID</option>)}
			</NativeSelect></label>}
			<div className="row">
				<label><Checkbox checked={field.required} onCheckedChange={isChecked => setField({ ...field, required: isChecked })} />必填</label>
				<label><Checkbox disabled={active} checked={field.unique} onCheckedChange={isChecked => setField(patchField(field, { unique: isChecked }))} />唯一</label>
				{field.type === 'text' && <label><Checkbox checked={!!field.multiline} onCheckedChange={isChecked => setField({ ...field, multiline: isChecked })} />多行文本</label>}
				{field.type === 'boolean' && <label><Checkbox checked={active} onCheckedChange={isChecked => {
					setActive(isChecked);
					if (isChecked) { setField({ ...field, unique: false }); }
				}} />作为启用状态</label>}
			</div>
			<FieldConstraints field={field} access={!!app.access} change={patch => setField(patchField(field, patch))} />
			{active && <small>新记录默认启用。停用操作由系统处理，此字段不出现在编辑表单内。</small>}
			{readers.length > 0 && <small>新字段默认对已有角色隐藏，请在「角色权限」中授权。
				{creators && !active && '如需必填，请先保存为选填，允许能新增记录的角色填写后再改为必填。'}</small>}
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

export function Model({ app, table, select, update, welcome, openPage }: Pick<Editor, 'app' | 'update'> & {
	table?: Table;
	select: (id: string) => void;
	welcome: ReactNode;
	openPage: (id: string) => void;
}) {
	const [action, setAction] = useState<ModelAction>();
	const usages = useMemo(() => pageUsage(app).filter(page => page.tables.some(item => item.id === table?.id)), [app, table?.id]);
	const [moving, setMoving] = useState<Table>();
	const start = useRef({ x: 0, y: 0 });
	const canvas = useRef<HTMLDivElement>(null);
	const tables = app.tables.map(item => moving?.id === item.id ? moving : item);

	function position(item: Table, event: PointerEvent) {
		return { ...item, x: Math.max(0, item.x + event.clientX - start.current.x), y: Math.max(0, item.y + event.clientY - start.current.y) };
	}

	/** Returning from another workspace must reveal the selected table even when its id has not changed. */
	function revealTable(id: string) {
		canvas.current?.querySelector('[data-table="' + id + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}
	// Pointer selection starts a drag. Only navigation should scroll the board under the pointer.
	const initialTable = useRef(table?.id);
	useLayoutEffect(() => {
		if (initialTable.current) { revealTable(initialTable.current); }
	}, []);
	function focusTable(id: string) {
		select(id);
		requestAnimationFrame(() => revealTable(id));
	}

	return <>
		{!table ? <section className="welcome">
			<h1>数据模型</h1>
			<p>需要收集或管理数据时，在这里创建数据表。每张表都带有列表、表单和读写接口。</p>
			<div className="starts">
				<Button variant="tool" size="tool" type="button" onClick={() => setAction({ kind: 'create' })}>
					<Icon name="database" /><h2>新建数据表</h2><p>设计第一张数据表</p>
				</Button>
				{welcome}
			</div>
		</section> : <div className="model-layout">
			<div className="diagram">
				<div className="row tools">
					<TablePicker app={app} table={table} select={focusTable} />
					<ActionButton icon="locate" variant="ghost" title="定位当前表" onClick={() => revealTable(table.id)} />
					<span className="grow" /><ActionButton icon="add" variant="default" onClick={() => setAction({ kind: 'create' })}>新建表</ActionButton>
				</div>
				<div className="board" ref={canvas}>
					<div className="sheet" style={{
						width: Math.max(...tables.map(t => t.x + cardWidth + 60)),
						height: Math.max(...tables.map(t => t.y + cardHeight(t) + 48))
					}}>
						<Links tables={tables} />
						{tables.map(t => <article key={t.id} data-table={t.id} className={table.id === t.id ? 'selected' : ''}
							style={{ left: t.x, top: t.y, width: cardWidth }} onClick={() => select(t.id)}>
							<Button variant="tool" size="tool" type="button" className="table-title" style={{ height: headerHeight }} title="拖动调整布局"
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
							</Button>
							<div className="db-row system" style={{ height: rowHeight }}><Icon name="key" />ID<small>主键</small></div>
							{t.fields.map(f => <Button variant="tool" size="tool" type="button" key={f.id} className="db-row" style={{ height: rowHeight }} title={f.label + ' · ' + f.id}
								onClick={() => setAction({ kind: 'field', table: t, field: f })}>
								{f.type === 'reference' && <Icon name="link" />}
								<span>{f.label}</span>{f.required && <b>*</b>}
								{f.unique && <em>唯一</em>}
								<small>{t.activeFieldId === f.id ? '启用状态' : types[f.type]}</small>
							</Button>)}
							<div className="db-row system" style={{ height: rowHeight }}>创建时间<small>系统</small></div>
						</article>)}
					</div>
				</div>
				<small className="caption">拖动表头调整布局 · 点击字段编辑属性 · * 必填</small>
			</div>
			<section className="inspector stack">
				<div className="row"><h2>{table.name}</h2><span className="grow" />
					<ActionButton icon="edit" title="修改表名和商品设置" variant="ghost" onClick={() => setAction({ kind: 'rename', table })}>编辑表</ActionButton>
					<ActionButton icon="trash" title="删除数据表" variant="ghost" onClick={() => setAction({ kind: 'remove', table })} />
				</div>
				<code>/api/{table.id}</code>
				<details className="model-usage" key={table.id}>
					<summary>使用此表的页面 · {usages.length + 1}</summary>
					<div>
						<ActionButton variant="ghost" icon="table" onClick={() => openPage(tablePageId(table.id))}>打开管理页</ActionButton>
						{usages.map(({ meta, bindings }) => <Button key={meta.id} type="button" variant="ghost" size="sm"
							onClick={() => openPage(meta.id)}>
							<span>{meta.menuGroup && meta.menuGroup + ' / '}{meta.name}</span>
							<small>{[...new Set(bindings.filter(item => item.tableId === table.id).map(item => item.label))].join('、')}</small>
						</Button>)}
					</div>
				</details>
				{table.catalog && <aside><h3>商品表</h3>
					{catalogLabels.map(([key, label]) =>
						<p key={key}>{label} · {table.fields.find(item => item.id === table.catalog![key])!.label}</p>)}
				</aside>}
				<div className="row"><h3>字段 · {table.fields.length}</h3><span className="grow" />
					<ActionButton icon="add" onClick={() => setAction({ kind: 'field', table })}>添加字段</ActionButton>
				</div>
				<div>{table.fields.map(f => <div className="row property" key={f.id}>
					<Button variant="tool" size="tool" type="button" className="grow" onClick={() => setAction({ kind: 'field', table, field: f })}>
						<span>{f.label}</span><code>{f.id}</code>
					</Button>
					<small>{types[f.type]}</small>
					<ActionButton icon="trash" title={'删除字段 ' + f.label} disabled={table.fields.length === 1} variant="ghost" onClick={() => setAction({ kind: 'drop', table, field: f })} />
				</div>)}</div>
				<h3>表关系</h3>
				{!app.tables.some(t => t.fields.some(f => f.reference && (t.id === table.id || f.reference === table.id))) &&
					<small>添加「关联表」类型的字段，将记录关联到另一张表的主键。</small>}
				{app.tables.flatMap(t => t.fields.filter(f => f.reference && (t.id === table.id || f.reference === table.id)).map(f =>
					<Button variant="tool" size="tool" type="button" key={t.id + '.' + f.id} className="relation" onClick={() => setAction({ kind: 'field', table: t, field: f })}>
						{t.name} · {f.label} → {app.tables.find(item => item.id === f.reference)!.name} · ID
					</Button>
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
