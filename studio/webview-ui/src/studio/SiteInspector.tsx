/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { Textarea } from '../components/ui/textarea';
import { useLayoutEffect, useRef, useState } from 'react';
import { repeatsRecords, tablePageId, visitPage, type Application, type Table } from '../../../src/application';
import { applyPageOperations, findNode, type DesignerNode, type PageOperation, type PageSchema } from '../../../src/pageModel';
import { bindCollection, buttonActions, gradients, cardDetail, cardField, collectionViews } from '../../../src/site';
import { changeLayout, layoutStyle, type Device } from '../../../src/pageLayout';
import { Color } from './Color';
import { TableAppearance } from './TableAppearance';
import type { BindingMode } from './Bindings';
import { SharedPanel } from './SharedPanel';
import { DisplaySettings } from './DisplaySettings';
import { icons, iconName, pastedRows } from '../../../src/displayData';
import { AdvancedStyle } from './AdvancedStyle';
import { LayoutSettings } from './LayoutSettings';
import { aggregations } from '../../../src/dashboard';
import { Input } from '../components/ui/input';
import { NumberSetter } from '../components/web-designer/setter/number-setter';
import type { NodePatch } from '../components/web-designer/types';
import { Switch } from '../components/ui/switch';
import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { ActionButton, Dialog, Icon } from './controls';
import { CardDialog, cardFields, ChangeCardSource, FieldPicker } from './DataCards';
import { staticContent, type PageEditing } from './PagePalette';
import { canMoveNode } from './pageMove';
import { fieldFor, tableFor } from './RecordFields';
import './siteInspector.css';

type View = keyof typeof collectionViews;
type Site = NonNullable<Application['site']>;

/** Embed a single local web font so previews and exported pages need no font server. */
function PageFont({ page, commit }: { page: PageSchema; commit: (value: PageSchema) => void }) {
	const [error, setError] = useState('');
	const input = useRef<HTMLInputElement>(null);
	const reader = useRef<FileReader | null>(null);
	useLayoutEffect(() => () => reader.current?.abort(), [page]);
	return <>
		<Input hidden type="file" accept=".woff2" ref={input} onChange={event => {
			const file = event.target.files?.[0];
			if (!file) { return; }
			event.target.value = '';
			setError('');
			reader.current?.abort();
			const load = reader.current = new FileReader();
			load.onerror = () => setError('字体读取失败');
			load.onload = () => {
				const font = String(load.result).split(',')[1];
				if (!font.startsWith('d09GMg')) { setError('请选择 WOFF2 字体'); return; }
				commit({ ...page, meta: { ...page.meta, font } });
			};
			load.readAsDataURL(file);
		}} />
		<ActionButton icon="text-size" title="导入页面字体 · WOFF2" onClick={() => input.current!.click()}>{page.meta.font ? '替换页面字体' : '导入字体'}</ActionButton>
		{page.meta.font && <Button variant="tool" size="tool" type="button" onClick={() => {
			const { font, ...meta } = page.meta;
			commit({ ...page, meta });
		}}>移除页面字体</Button>}
		{error && <small role="alert">{error}</small>}
	</>;
}

/** Plain spreadsheet paste maps one line to one new sibling. Missing trailing columns keep the original text. */
function RepeatLayers({ editing }: { editing: PageEditing }) {
	const [open, show] = useState(false);
	const [text, setText] = useState('');
	const { labels, glyphs, repeatable } = staticContent(editing.node!);
	if (!repeatable || !labels.length) { return null; }
	const rows = pastedRows(text);
	// Append icons after the original text columns, preserving existing clipboard layouts.
	const columns = labels.length + glyphs.length;
	const invalid = rows.findIndex(row => row.length > columns || row.slice(labels.length).some(value => !iconName(value)));
	return <>
		<ActionButton icon="copy" onClick={() => { setText(''); show(true); }}>批量复制</ActionButton>
		{open && <Dialog expandable title="批量复制" confirm={'新增 ' + rows.length + ' 份'} disabled={!rows.length || invalid >= 0}
			onConfirm={() => editing.repeat(rows)} close={() => show(false)}>
			<p>每行新增一份，保留原件。可直接粘贴表格，缺少的末尾列沿用原文。</p>
			<ol className="repeat-columns">
				{labels.map(label => <li key={label.id}>{String(label.props!.children)}</li>)}
				{glyphs.map(glyph => <li key={glyph.id}>图标 · {icons[String(glyph.props!.name)]}</li>)}
			</ol>
			{glyphs.length > 0 && <details><summary>可选图标名称 · 放在文字列之后</summary>{Object.values(icons).join('、')}</details>}
			<Textarea aria-label="批量内容" rows={7} value={text} placeholder="按上方列顺序粘贴，列之间用制表符分隔" onChange={event => setText(event.target.value)} />
			{invalid >= 0 && <small role="alert">第 {invalid + 1} 行{rows[invalid].length > columns
				? '超过 ' + columns + ' 列' : '的图标名称无效，请查看可选图标名称'}</small>}
		</Dialog>}
	</>;
}

const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** Use one transaction for the entire selection, including text, button labels and local images. */
function SectionContent({ node, page, commit }: { node: DesignerNode; page: PageSchema; commit: (next: PageSchema) => void }) {
	const [open, show] = useState(false);
	const [images, setImages] = useState<Record<string, string>>({});
	const [selected, select] = useState<string[]>([]);
	const [filter, search] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const fields = useRef<HTMLDivElement>(null);
	const readers = useRef<FileReader[]>([]);
	useLayoutEffect(() => () => readers.current.forEach(reader => reader.abort()), [page]);
	const { pictures, labels } = staticContent(node);
	if (!pictures.length && !labels.length) { return null; }

	async function load(files: File[]) {
		setError('');
		const targets = selected.length ? selected : pictures.map(item => item.id);
		if (files.length > targets.length || files.some(file => !imageTypes.includes(file.type))) {
			setError('最多选择 ' + targets.length + ' 张 PNG、JPEG、WebP 或 GIF 图片');
			return;
		}
		setBusy(true);
		try {
			readers.current = files.map(() => new FileReader());
			const results = await Promise.all(files.map((file, index) => new Promise<string>((resolve, reject) => {
				const reader = readers.current[index];
				reader.onload = () => resolve(String(reader.result));
				reader.onerror = () => reject(new Error('无法读取 ' + file.name));
				reader.onabort = () => reject(new Error('已取消读取图片'));
				reader.readAsDataURL(file);
			})));
			setImages(previous => ({ ...previous, ...Object.fromEntries(results.map((src, index) => [targets[index], src])) }));
			select([]);
		} catch (issue) { setError(issue.message); }
		finally { setBusy(false); }
	}
	function save() {
		const operations: PageOperation[] = Object.entries(images).map(([id, src]) => ({
			type: 'update', id, patch: { props: { src } }
		}));
		fields.current!.querySelectorAll('textarea').forEach(({ value }, index) => {
			const label = labels[index];
			if (value !== label.props!.children) {
				operations.push({ type: 'update', id: label.id, patch: { props: { children: value } } });
			}
		});
		if (operations.length) { commit(applyPageOperations(page, operations)); }
		show(false);
	}
	return <>
		<ActionButton icon="edit" onClick={() => { setImages({}); select([]); search(''); setError(''); show(true); }}>{node.id === 'root' ? '整页改图文' : '批量改图文'}</ActionButton>
		{open && <Dialog expandable title={'编辑图文 · ' + node.title} confirm="应用修改" disabled={busy || !!error} onConfirm={save} close={() => show(false)}>
			{pictures.length > 0 && <>
				<label>{selected.length ? '按点选顺序替换 ' + selected.length + ' 张图片' : '按图层顺序换图，也可先点选下方图片'}
					<Input type="file" multiple disabled={busy} accept={imageTypes.join(',')} onChange={event => {
						const files = Array.from(event.target.files!);
						event.target.value = '';
						if (files.length) { void load(files); }
					}} />
				</label>
				<div className="section-previews">{pictures.map((item, index) => {
					const order = selected.indexOf(item.id);
					return <Button variant="tool" size="tool" type="button" key={item.id} disabled={busy} aria-pressed={order >= 0} title={String(item.props!.alt)}
						onClick={() => { setError(''); select(order >= 0 ? selected.filter(id => id !== item.id) : [...selected, item.id]); }}>
						<img src={images[item.id] ?? String(item.props!.src)} alt={String(item.props!.alt)} />
						<span>{order >= 0 ? '第 ' + (order + 1) + ' 张' : (images[item.id] ? '✓ ' : '') + (index + 1) + ' ' + item.props!.alt}</span>
					</Button>;
				})}</div>
				{error && <small role="alert">{error}</small>}
			</>}
			{labels.length > 5 && <Input type="search" placeholder="筛选文案或图层名" value={filter} onChange={event => search(event.target.value)} />}
			<div className="stack" ref={fields}>{labels.map(item => <label key={item.id}
				style={{ display: (item.title + ' ' + item.props!.children).toLowerCase().includes(filter.toLowerCase()) ? undefined : 'none' }}>{item.title}
				<Textarea rows={String(item.props!.children).length > 24 ? 3 : 1} defaultValue={String(item.props!.children)} />
			</label>)}</div>
		</Dialog>}
	</>;
}

/** Keep images in the design itself so export, deployment and the canvas resolve the very same bytes. */
function ImageSettings({ node, patch }: { node: DesignerNode; patch: (patch: NodePatch) => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [error, setError] = useState('');
	const props = node.props ?? {};
	const reader = useRef<FileReader | null>(null);
	useLayoutEffect(() => () => reader.current?.abort(), [node]);
	function replaceImage(file: File) {
		setError('');
		if (!imageTypes.includes(file.type)) {
			setError('请选择 PNG、JPEG、WebP 或 GIF 图片');
			return;
		}
		reader.current?.abort();
		const load = reader.current = new FileReader();
		load.onerror = () => setError('图片读取失败，请重新选择');
		load.onload = () => patch({ props: { src: String(load.result) } });
		load.readAsDataURL(file);
	}
	return <>
		<Input hidden type="file" ref={input} accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => {
			const file = event.target.files?.[0];
			if (file) { replaceImage(file); }
			event.target.value = '';
		}} />
		<ActionButton icon="file-media" onClick={() => input.current!.click()}>替换图片</ActionButton>
		{error && <p role="alert" className="error">{error}</p>}
		<label>图片说明<Input value={String(props.alt ?? '')} onChange={event => patch({ props: { alt: event.target.value } })} /></label>
		<div className="site-grid">
			<label>比例<NativeSelect value={node.style?.aspectRatio ?? 'auto'} onChange={event => patch({ style: { aspectRatio: event.target.value } })}>
				<option value="auto">原图</option>{['1 / 1', '4 / 3', '3 / 4', '16 / 9', '16 / 7'].map(ratio =>
					<option key={ratio} value={ratio}>{ratio.replace(' / ', ' ∶ ')}</option>)}
			</NativeSelect></label>
			<label>适配<NativeSelect value={String(props.objectFit ?? 'cover')} onChange={event => patch({ props: { objectFit: event.target.value } })}>
				<option value="cover">填满</option><option value="contain">完整</option>
			</NativeSelect></label>
		</div>
	</>;
}

/** Preserve responsive expressions until the user explicitly sets a fixed size. */
function Spacing({ label, value, change }: { label: string; value?: string | number; change: (value: number | string) => void }) {
	return <label>{label}<NumberSetter min={0} value={typeof value === 'number' ? value : ''} placeholder="自动" onChange={change} /></label>;
}

type ChangeProperties = (patch: NodePatch, remove?: string[]) => void;

/** The selector uses a leading colon to distinguish local actions from site and table routes.
 * Replace action keys together so an undo step never leaves a second, hidden click target. */
function ButtonAction({ app, page, node, patch, table, shop }: {
	page: PageSchema;
	app: Application; node: DesignerNode; patch: ChangeProperties; table?: Table; shop: boolean;
}) {
	const props = node.props ?? {};
	const regions: DesignerNode[] = [];
	visitPage(page.components[0], (target, card) => {
		if (target.isContainer && !card && !target.props?.['data-collection']) { regions.push(target); }
	});
	const selected = props['data-section-action'] ? ':section:' + props['data-section-action'] : props['data-shop-action'] ? ':' + props['data-shop-action']
		: props['data-create'] ? ':create:' + props['data-create']
			: props['data-edit'] ? ':edit' : props['data-detail'] ? ':detail' : String(props['data-page'] ?? '');
	function bind(action: NonNullable<NodePatch['props']>, title: string) {
		if (props.children === node.title) { action.children = title; }
		patch({ title, props: action }, buttonActions.filter(key => !Object.hasOwn(action, key)));
	}
	return <label>点击动作<NativeSelect aria-label="点击动作" value={selected} onChange={event => {
		const value = event.target.value;
		if (!value) {
			bind({}, String(props.children));
		} else if (value.startsWith(':section:')) {
			bind({ 'data-section-action': value.slice(9) }, String(props.children));
		} else if (value === ':cart' || value === ':favorite') {
			bind({ 'data-shop-action': value.slice(1) }, value === ':cart' ? '加入购物车' : '收藏');
		} else if (value === ':detail') {
			bind({ 'data-detail': true }, '查看详情');
		} else if (value === ':edit') {
			bind({ 'data-edit': true }, '编辑记录');
		} else if (value.startsWith(':create:')) {
			const target = tableFor(app, value.slice(':create:'.length));
			bind({ 'data-create': target.id }, '新增' + target.name);
		} else {
			bind({ 'data-page': value }, event.target.selectedOptions[0].text);
		}
	}}>
		<option value="">无动作</option>
		{Object.entries({ jump: '滚动到', previous: '上一项', next: '下一项', toggle: '展开或收起' }).map(([action, label]) =>
			<optgroup key={action} label={label}>{regions.map(item =>
				<option key={item.id} value={':section:' + action + ':' + item.id}>{label} · {item.title}</option>)}</optgroup>)}
		{shop && <><option value=":cart">加入购物车</option><option value=":favorite">切换收藏</option></>}
		{table && <optgroup label="当前记录">
			<option value=":detail">打开当前记录详情</option>
			<option value=":edit">编辑当前记录</option>
		</optgroup>}
		{app.tables.length > 0 && <optgroup label="本页打开新增表单">
			{app.tables.map(item => <option value={':create:' + item.id} key={item.id}>新增{item.name}</option>)}
		</optgroup>}
		<optgroup label="跳转页面">
			{app.site?.pages.map(item => <option value={item.meta.id} key={item.meta.id}>{item.meta.name}</option>)}
			{app.pages.map(item => <option value={tablePageId(item.tableId)} key={tablePageId(item.tableId)}>{item.title} · 业务页</option>)}
		</optgroup>
	</NativeSelect></label>;
}

/** Bindings are edited here. The record value displayed in the canvas never enters the design document. */
function Properties({ app, page, node, patch, table, shop }: {
	page: PageSchema;
	app: Application; node: DesignerNode; patch: ChangeProperties; table?: Table; shop: boolean;
}) {
	const { componentName, props = {}, style = {} } = node;
	const accent = app.site?.accent ?? '#097567';
	const color = (key: 'color' | 'backgroundColor', label: string, initial: string) => {
		const value = style[key];
		return <Color label={label}
			value={typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : value === 'var(--site-accent)' ? accent : initial}
			change={value => patch({ style: { [key]: value } })} />;
	};
	switch (componentName) {
		case 'Image': return <ImageSettings node={node} patch={patch} />;
		case 'TextInput': return <label>输入提示<Input value={String(props.placeholder ?? '')}
			onChange={event => patch({ props: { placeholder: event.target.value } })} /></label>;
		case 'Switch': return <label><Checkbox checked={Boolean(props.checked)}
			onCheckedChange={isChecked => patch({ props: { checked: isChecked } })} />默认开启</label>;
		case 'Text': return <>
			{table && <label>内容来源<NativeSelect value={String(props['data-field'] ?? '')} onChange={event => {
				const id = event.target.value;
				if (id) {
					patch({ title: fieldFor(table, id).label, props: { 'data-field': id }, bindings: { children: undefined } }, ['children']);
				} else {
					patch({ title: '文字', props: { children: fieldFor(table, String(props['data-field'])).label } }, ['data-field', 'data-label']);
				}
			}}>
				<option value="">固定文字</option>
				{cardFields(table).map(field => <option value={field.id} key={field.id}>{table.name} · {field.label}</option>)}
			</NativeSelect></label>}
			{props['data-field']
				? <label><Checkbox checked={!!props['data-label']} onCheckedChange={isChecked => patch({ props: { 'data-label': isChecked } })} />显示字段名</label>
				: <label>文字内容<Textarea rows={3} value={String(props.children ?? '')} onChange={event => patch({ props: { children: event.target.value } })} /></label>}
			<div className="site-grid">
				<Spacing label="字号" value={style.fontSize} change={fontSize => patch({ style: { fontSize } })} />
				<label>字重<NativeSelect value={style.fontWeight ?? 400} onChange={event => patch({ style: { fontWeight: Number(event.target.value) } })}>
					<option value="400">常规</option><option value="500">中等</option><option value="600">半粗</option><option value="700">加粗</option>
				</NativeSelect></label>
				<label>对齐<NativeSelect aria-label="文字对齐" value={String(style.textAlign ?? props.align ?? 'left')}
					onChange={event => patch({ style: { textAlign: event.target.value } })}>
					<option value="left">居左</option><option value="center">居中</option><option value="right">居右</option>
				</NativeSelect></label>
				<label>字体<NativeSelect value={style.fontFamily ? 'serif' : 'system'} onChange={event => patch({
					style: { fontFamily: event.target.value === 'serif' ? '"Songti SC", "Noto Serif CJK SC", serif' : '' }
				})}><option value="system">系统</option><option value="serif">宋体</option></NativeSelect></label>
			</div>
			{color('color', '文字颜色', '#1b2b34')}
			{table && <label className="text-action">
				<Checkbox checked={!!props['data-detail']} aria-label="点击文字打开当前记录详情"
					onCheckedChange={isChecked => isChecked ? patch({ props: { 'data-detail': true } }) : patch({}, ['data-detail'])} />
				点击文字打开当前记录详情
			</label>}
		</>;
		case 'Button': return <>
			<label>按钮文字<Input value={String(props.children ?? '')} onChange={event => patch({ props: { children: event.target.value } })} /></label>
			{props['data-record-part'] ? <small>点击动作 · {node.title}</small>
				: <ButtonAction page={page} app={app} node={node} table={table} shop={shop} patch={patch} />}
			<div className="site-grid">
				<Spacing label="字号" value={style.fontSize} change={fontSize => patch({ style: { fontSize } })} />
				<Spacing label="圆角" value={style.borderRadius} change={borderRadius => patch({ style: { borderRadius } })} />
			</div>
			{color('backgroundColor', '按钮背景', accent)}
			{color('color', '文字颜色', '#ffffff')}
		</>;
		case 'Container': return <>
			{color('backgroundColor', '背景色', '#ffffff')}
		</>;
		default: throw new Error('未知页面组件 · ' + componentName);
	}
}

/** Store the list and item geometry on this collection, so multiple lists can use different designs. */
function CardAppearance({ style, patch }: { style: NonNullable<DesignerNode['style']>; patch: ChangeProperties }) {
	const sizes = [
		['--card-gap', '卡片间距', 16], ['--item-gap', '内容间距', 12],
		['--item-padding', '内边距', 20], ['--item-radius', '圆角', 14]
	] as const;
	return <details className="card-appearance">
		<summary>卡片外观</summary>
		<div className="site-grid">{sizes.map(([property, label, initial]) =>
			<Spacing key={property} label={label} value={style[property] ? parseFloat(String(style[property])) : initial}
				change={value => patch({ style: { [property]: value === '' ? '' : value + 'px' } })} />
		)}</div>
		<Color label="背景色" value={String(style['--item-background'] ?? '#ffffff')}
			change={color => patch({ style: { '--item-background': color } })} />
		<label><Checkbox checked={style['--item-border'] !== '0px'}
			onCheckedChange={isChecked => patch({ style: { '--item-border': isChecked ? '1px' : '0px' } })} />显示边框</label>
	</details>;
}

/** Update measure and operation atomically so undo never restores an invalid pair. */
function ChartSettings({ node, table, locked, patch }: { node: DesignerNode; table: Table; locked: boolean; patch: ChangeProperties }) {
	const props = node.props!;
	const group = String(props['data-group']);
	const drill = String(props['data-drill'] ?? '');
	const measure = props['data-measure'];
	const numbers = table.fields.filter(field => field.type === 'number');
	return <>
		<label>图表类型<NativeSelect value={String(props['data-chart'])} disabled={locked}
			onChange={event => patch({ props: { 'data-chart': event.target.value } })}>
			<option value="bars">条形图</option><option value="table">汇总表</option>
		</NativeSelect></label>
		<label>分组字段<NativeSelect value={group} disabled={locked} onChange={event => {
			const id = event.target.value;
			patch({ props: { 'data-group': id, ...(id === drill && { 'data-drill': group }) } });
		}}>
			{table.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</NativeSelect></label>
		<label>统计方式<NativeSelect value={String(props['data-operation'])} disabled={locked} onChange={event => {
			const operation = event.target.value;
			if (operation === 'count') { patch({ props: { 'data-operation': operation } }, ['data-measure']); }
			else { patch({ props: { 'data-operation': operation, 'data-measure': measure ?? numbers[0].id } }); }
		}}>
			{Object.entries(aggregations).map(([id, name]) => <option key={id} value={id} disabled={id !== 'count' && !numbers.length}>{name}</option>)}
		</NativeSelect></label>
		{measure && <label>数值字段<NativeSelect value={String(measure)} disabled={locked}
			onChange={event => patch({ props: { 'data-measure': event.target.value } })}>
			{numbers.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</NativeSelect></label>}
		{!numbers.length && <small>在数据表中添加数字字段后，可统计合计、平均值和极值。</small>}
		<label>点击分组后<NativeSelect value={drill} disabled={locked} onChange={event => {
			if (event.target.value) { patch({ props: { 'data-drill': event.target.value } }); }
			else { patch({}, ['data-drill']); }
		}}>
			<option value="">查看明细</option>
			{table.fields.filter(field => field.id !== group).map(field => <option key={field.id} value={field.id}>按{field.label}下钻</option>)}
		</NativeSelect></label>
		<small>选择分组后{drill ? '继续分组，再点一次' : ''}查看该组记录。每层最多 200 组。</small>
	</>;
}

/** Changing a card's source or switching away from cards discards its child layout. Confirm before committing. */
function CollectionSettings({ app, page, node, device, locked, commit, patch, addField, addDetail }: {
	app: Application; page: PageSchema; node: DesignerNode; device: Device; commit: (page: PageSchema) => void;
	locked: boolean; patch: ChangeProperties; addField: (id: string) => void; addDetail: () => void;
}) {
	const [replace, setReplace] = useState<View>();
	const view = node.props!['data-view'] as View;
	const table = tableFor(app, String(node.props!['data-collection']));
	const choices = view === 'shop' ? app.tables.filter(item => item.catalog) : app.tables;
	const cards = repeatsRecords(node);
	/** Keep the base binding intact when a narrower viewport requests its own column count. */
	function setColumns(count: number) {
		if (device !== 'desktop') { patch({ style: { '--card-columns': count } }); }
		else if (count) { patch({ props: { 'data-columns': count } }); }
		else { patch({}, ['data-columns']); }
	}
	function switchView(next: View) {
		if (cards || next === 'cards') { setReplace(next); }
		else { commit(bindCollection(page, node.id, next, table)); }
	}
	return <>
		{cards
			? <div className="card-source">
				<div><small>数据来源</small><strong>{table.name}</strong></div>
				{!locked && view === 'cards' && <ActionButton icon="refresh" variant="ghost" onClick={() => setReplace('cards')}>重新生成</ActionButton>}
			</div>
			: <label>数据表<NativeSelect disabled={locked} value={table.id} onChange={event => commit(bindCollection(page, node.id, view, choices[event.target.selectedIndex]))}>
				{choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</NativeSelect></label>}
		<label>展示方式<NativeSelect disabled={locked} value={view} onChange={event => switchView(event.target.value as View)}>
			{Object.entries(collectionViews).map(([id, label]) => <option key={id} value={id} disabled={id === 'shop' && !table.catalog}>{label}</option>)}
		</NativeSelect></label>
		{cards && <>
			{!locked && <ChangeCardSource app={app} page={page} node={node} commit={commit} />}
			<div className="columns-control" role="group" aria-label="每行卡片数">
				{[0, 1, 2, 3, 4].map(count => <Button variant="tool" size="tool" key={count} type="button"
					aria-pressed={(node.style?.['--card-columns'] ?? node.props!['data-columns'] ?? 0) === count}
					onClick={() => setColumns(count)}>
					{count ? count + ' 列' : '自动'}
				</Button>)}
			</div>
			{!locked && <div className="site-grid">
				<FieldPicker table={table} insert={addField} />
				<ActionButton icon="add" onClick={addDetail}>详情按钮</ActionButton>
			</div>}
			<CardAppearance style={node.style ?? {}} patch={patch} />
			<small>点选任意卡片里的内容即可编辑。每条记录共用同一套排版。</small>
		</>}
		{view === 'shop' && <>
			<label>商品范围<NativeSelect aria-label="商品范围" value={node.props!['data-favorites'] ? 'favorites' : 'all'}
				onChange={event => event.target.value === 'favorites' ? patch({ props: { 'data-favorites': true } }) : patch({}, ['data-favorites'])}>
				<option value="all">全部在售商品</option><option value="favorites">当前会员的收藏</option>
			</NativeSelect></label>
			<small>在权限中为会员勾选「下单」后，会员可以加购、收藏并查看自己的收藏。</small>
		</>}
		{view === 'chart' && <ChartSettings node={node} table={table} locked={locked} patch={patch} />}
		{view === 'board' && <label>按字段分组<NativeSelect disabled={locked} value={String(node.props!['data-group'])}
			onChange={event => commit(bindCollection(page, node.id, view, table, event.target.value))}>
			{table.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</NativeSelect></label>}
		{replace === 'cards' && <CardDialog app={app} current={table} close={() => setReplace(undefined)} save={source => {
			commit(bindCollection(page, node.id, 'cards', source.table, undefined, source.fields));
			setReplace(undefined);
		}} />}
		{replace && replace !== 'cards' && <Dialog title={'切换为' + collectionViews[replace]} confirm="替换卡片" danger
			close={() => setReplace(undefined)} onConfirm={() => {
				commit(bindCollection(page, node.id, replace, table));
				setReplace(undefined);
			}}>切换展示方式会移除这份列表中自定义的卡片布局和按钮，原始记录保持不变。</Dialog>}
	</>;
}

/** Resolve possible parents only when the picker opens. Scanning the full tree for each
 * container on every keystroke would make a large page increasingly expensive to edit. */
function MoveParent({ editing, move }: { editing: PageEditing; move: (destination: DesignerNode) => void }) {
	const { page, parent, root, node } = editing;
	const [choices, setChoices] = useState<DesignerNode[]>();
	const targets = choices ?? [parent];
	function inspect() {
		const allowed: DesignerNode[] = [];
		visitPage(root, item => {
			if (item.isContainer && (item === parent || canMoveNode(page, node!.id, item.id))) { allowed.push(item); }
		});
		setChoices(allowed);
	}
	return <label className="move-parent">移到
		<NativeSelect aria-label="移到容器" value={parent.id} onFocus={inspect} onBlur={() => setChoices(undefined)} onChange={event => {
			const destination = targets[event.target.selectedIndex];
			move(destination);
		}}>
			{targets.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
		</NativeSelect>
	</label>;
}

/** Keep property editing independent of palette visibility and search. */
export function SiteInspector({ editing, device, openPalette, column, setMode, active }: {
	active: { current: HTMLElement | null };
	editing: PageEditing; device: Device; openPalette: () => void; column?: { id: string }; setMode: (mode: BindingMode) => void;
}) {
	const { app, update, page, management, root, node, parent, index, container, card, table, select, commit, insert } = editing;
	const target = node ?? root;
	const site = app.site;
	const part = node?.props?.['data-record-part'];
	const binding = management && app.pages.find(item => item.tableId === management.id)!;
	const grid = part === 'table' ? management : node?.props?.['data-view'] === 'table' ? tableFor(app, String(node.props['data-collection'])) : undefined;
	const { scope, removalIssue, fixed, duplicate, remove } = editing;
	const styled = { ...target, style: layoutStyle(target, device) };
	const overrides = device === 'desktop' ? undefined : target.breakpoints?.[device];
	const changeHeader = (header: Site['header']) => changeSite({ header: { ...site!.header, ...header } });
	const changeSite = (patch: Partial<Site>) => update({ ...app, site: { ...site!, ...patch } });
	const apply = (change: PageOperation) => commit(applyPageOperations(page, [change]));
	const move = (offset: number) => apply({ type: 'move', id: node!.id, parentId: parent.id, index: index + offset });

	/** A binding and a constant, like a detail action and a page link, must be replaced atomically. */
	const patch: ChangeProperties = (change, remove) => {
		const { style, ...content } = change;
		const layout = style ? changeLayout(page, target.id, device, style) : page;
		const next = Object.keys(content).length || remove
			? applyPageOperations(layout, [{ type: 'update', id: target.id, patch: content }]) : layout;
		if (remove) {
			const props = findNode(node!.id, next.components)!.props!;
			for (const key of remove) { delete props[key]; }
		}
		commit(next);
	};

	const addField = (id: string) => insert(cardField(fieldFor(table!, id)));
	const addDetail = () => insert(cardDetail());
	const gradientPicker = !scope.locked && (target.isContainer || target.componentName === 'Button') &&
		<div className="gradient-swatches">渐变
			{Object.entries(gradients).map(([name, value]) => <Button variant="tool" size="tool" type="button" key={name} title={name + '渐变'}
				aria-pressed={styled.style.backgroundImage === value} style={{ backgroundImage: value }}
				onClick={() => patch({ style: { backgroundImage: value } })} />)}
			<Button variant="tool" size="tool" type="button" title="清除渐变" onClick={() => patch({ style: { backgroundImage: undefined } })}>×</Button>
		</div>;
	// Keep each editor mounted so uncommitted field values survive changing the inspector tab.
	const siteSettings = !node && !binding && site;
	return <Tabs className="site-inspector" defaultValue="content" key={node ? 'node' : 'page'}>
		<header className="property-header">
		{node && <>
			<div className="row">
				<ActionButton icon="arrow-left" variant="ghost" title="返回上层" onClick={() => select(parent === root ? undefined : parent.id)} />
				{node.isContainer && !node.shared && !node.instanceOf
					? <Input key={node.title} className="layer-name" aria-label="图层名称" defaultValue={node.title} placeholder="容器名称"
						onKeyDown={event => {
							if (event.nativeEvent.isComposing) { return; }
							if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.value = node.title ?? ''; }
							if (event.key === 'Enter' || event.key === 'Escape') { event.currentTarget.blur(); }
						}}
						onBlur={event => {
							const title = event.target.value.trim();
							if (title && title !== node.title) { patch({ title }); }
							else { event.target.value = node.title ?? ''; }
						}} /> : <h3 className="grow">{node.title}</h3>}
				<ActionButton icon="close" variant="ghost" title="取消选择" onClick={() => select(undefined)} />
			</div>
		</>}
		{!node && <h3>{page.meta.name}</h3>}
		<TabsList aria-label="属性分区">
			<TabsTrigger value="content">{node ? '属性' : '页面外观'}</TabsTrigger>
			<TabsTrigger value="layout">布局</TabsTrigger>
			{node && <TabsTrigger value="structure">结构</TabsTrigger>}
			{siteSettings && <TabsTrigger value="site">全站</TabsTrigger>}
		</TabsList>
		<div className="style-scope">
			{device === 'desktop' ? '基础样式 · 所有宽度' : <>
				<span>{device === 'tablet' ? '平板及手机 ≤ 880' : '手机 ≤ 640'} px</span>
				{overrides ? <Button variant="tool" size="tool" type="button" onClick={() => commit(changeLayout(page, target.id, device))}>恢复继承</Button>
					: <span>{device === 'mobile' && target.breakpoints?.tablet ? '继承平板' : '继承基础'}</span>}
			</>}
		</div>
		</header>
		<TabsContent value="content" forceMount>
		<div className="section-tools">
			{node && duplicate && !scope.owner && !card && !part && <RepeatLayers key={node.id} editing={editing} />}
			{target.isContainer && !scope.owner && !card && !part && <SectionContent key={'content:' + target.id} node={target} page={page} commit={commit} />}
			{node && gradientPicker}
			{!scope.locked && <AdvancedStyle key={target.id + device} page={page} node={target} commit={commit} device={device} />}
		</div>
		{card && card !== node && <Button variant="tool" size="tool" type="button" className="card-context" onClick={() => select(card.id)}>
			<Icon name="arrow-left" /><span>{table!.name} · 全部卡片</span>
		</Button>}
		{node && <section key={node.id}>
			{node.componentName === 'DisplayData' || node.componentName === 'Glyph'
				? <DisplaySettings pages={site?.pages ?? []} node={node} save={props => patch({ props })} />
				: part === 'filters' ? <ActionButton icon="search" onClick={() => setMode('filters')}>设置筛选字段</ActionButton>
				: part === 'table' ? <ActionButton icon="table" onClick={() => setMode('columns')}>选择和排列字段</ActionButton>
				: node.props?.['data-collection']
				? <CollectionSettings locked={scope.locked} app={app} page={page} node={styled} device={device} commit={commit} patch={patch} addField={addField} addDetail={addDetail} />
				: <Properties page={page} shop={card?.props?.['data-view'] === 'shop'} app={app} node={styled} table={table} patch={patch} />}
			{grid && <TableAppearance app={app} table={grid} node={styled} patch={patch} initialColumn={column} />}
			{!scope.locked && node.isContainer && container === node && <ActionButton variant="default" icon="add" onClick={openPalette}>
				{node === card ? '向卡片插入组件' : '向容器插入组件'}
			</ActionButton>}
		</section>}
		{!node && <section>
			<div className="page-quick"><ActionButton icon="add" onClick={openPalette}>插入组件</ActionButton>
			{!binding && <PageFont page={page} commit={commit} />}</div>
			<h3>页面外观</h3>
			<Color label="页面背景" value={String(styled.style.backgroundColor ?? '#ffffff')} change={backgroundColor => patch({ style: { backgroundColor } })} />
			{gradientPicker}
			{!binding && <label className="inspector-toggle">全宽画布<Switch aria-label="全宽画布"
				checked={!String(root.props?.className ?? '').split(/\s+/).includes('site-section')}
				onCheckedChange={checked => {
					const names = new Set(String(root.props?.className ?? '').split(/\s+/).filter(Boolean));
					if (checked) { names.delete('site-section'); } else { names.add('site-section'); }
					patch({ props: { className: [...names].join(' ') } });
				}} /></label>}
			{binding && <label className="inspector-toggle">显示默认导航<Switch aria-label="显示默认导航" checked={!binding.hideNavigation} onCheckedChange={checked => {
				const pages = app.pages.map(item => item === binding ? { ...item, hideNavigation: !checked } : item);
				update({ ...app, pages });
			}} /></label>}
			{!binding && site && <label>当前页面页头<SelectSetter label="当前页面页头" value={page.meta.header ?? 'shared'}
				onChange={header => commit({ ...page, meta: { ...page.meta, header } })}
				options={[{ value: 'shared', label: '使用共享页头' }, { value: 'hidden', label: '无导航专题页' }]} /></label>}
		</section>}
		</TabsContent>
		<TabsContent value="layout" forceMount>
			<section><LayoutSettings node={styled} change={style => patch({ style })} active={node ? active : undefined} /></section>
		</TabsContent>
		{node && <TabsContent value="structure" forceMount>
			<section>
			<h3>图层顺序</h3>
			<div className="site-order">
				<ActionButton icon="arrow-up" title="上移" disabled={fixed || index === 0} onClick={() => move(-1)} />
				<ActionButton icon="arrow-down" title="下移" disabled={fixed || index === parent.children!.length - 1} onClick={() => move(1)} />
				<ActionButton icon="copy" title={editing.copyIssue ?? '复制'} disabled={!duplicate} onClick={duplicate} />
				<ActionButton icon="trash" title="删除" disabled={!remove} onClick={remove} />
			</div>
			{removalIssue && !node.shared && <small>{removalIssue}</small>}
			{!fixed && <MoveParent editing={editing} move={destination =>
				apply({ type: 'move', id: node.id, parentId: destination.id, index: destination.children?.length ?? 0 })} />}
			{!management && <SharedPanel editing={editing} />}
			</section>
		</TabsContent>}
		{siteSettings && <TabsContent value="site" forceMount>
			<section>
		{!binding && site && <>
				{page.meta.header !== 'hidden' && <>
					<h3>共享页头</h3>
					<label className="inspector-toggle">侧栏与顶部工具栏<Switch checked={!!site.header?.sidebar} onCheckedChange={sidebar => changeHeader({ sidebar })} /></label>
					{site.header?.sidebar && <>
						<label>菜单分组<Input value={page.meta.menuGroup ?? ''} placeholder="留空为一级入口" onChange={event => commit({ ...page, meta: { ...page.meta, menuGroup: event.target.value } })} /></label>
						<label>菜单图标<SelectSetter label="菜单图标" value={page.meta.menuIcon ?? ''} onChange={value => commit({ ...page, meta: { ...page.meta, menuIcon: value || undefined } })}
							options={[{ value: '', label: '默认' }, ...Object.entries(icons).map(([value, label]) => ({ value, label }))]} /></label>
						<label>菜单文字<Input value={page.meta.menuLabel ?? ''} placeholder={page.meta.name} onChange={event => commit({ ...page, meta: { ...page.meta, menuLabel: event.target.value } })} /></label>
						<label>入口位置<SelectSetter label="入口位置" value={page.meta.menuSlot ?? 'main'} onChange={menuSlot => commit({ ...page, meta: { ...page.meta, menuSlot } })}
							options={[{ value: 'main', label: '侧栏' }, { value: 'quick', label: '快捷新增' }, { value: 'account', label: '头像菜单' },
								{ value: 'alerts', label: '侧栏和通知' }, { value: 'inbox', label: '侧栏和消息' }, { value: 'appearance', label: '侧栏和外观' }]} /></label>
						<label>头像名称<Input value={site.header.userLabel ?? ''} onChange={event => changeHeader({ userLabel: event.target.value })} /></label>
						<label>身份说明<Input value={site.header.userRole ?? ''} onChange={event => changeHeader({ userRole: event.target.value })} /></label>
					</>}
					<label>品牌名称<Input value={site.header?.brand ?? ''} placeholder={app.name} onChange={event => changeHeader({ brand: event.target.value })} /></label>
					<Color label="页头背景" value={site.header?.background ?? '#ffffff'} change={background => changeHeader({ background })} />
					<Color label="导航文字" value={site.header?.foreground ?? '#1b2b34'} change={foreground => changeHeader({ foreground })} />
					<label className="inspector-toggle">滚动时固定页头<Switch checked={!!site.header?.sticky} onCheckedChange={sticky => changeHeader({ sticky })} /></label>
			</>}
			<h3>全站外观</h3>
			<Color label="主题色" value={site.accent} change={accent => changeSite({ accent })} />
			<label>页脚文字<Textarea rows={2} value={site.footer} onChange={event => changeSite({ footer: event.target.value })} /></label>
			</>}
			</section>
		</TabsContent>}
	</Tabs>;
}
