/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState } from 'react';
import { tablePageId, type Application, type Table } from '../../../src/application';
import { applyPageOperations, findNode, findParentNodeId, type DesignerNode, type PageOperation, type PageSchema } from '../../../src/pageModel';
import { bindCollection, cardDetail, cardField, collectionBlock, collectionViews, siteBlock } from '../../../src/site';
import { Input } from '../components/ui/input';
import { copyNode } from '../components/web-designer/hooks/use-clipboard';
import { NumberSetter } from '../components/web-designer/setter/number-setter';
import type { NodePatch } from '../components/web-designer/types';
import { ActionButton, Dialog, Icon, type Editor } from './controls';
import { CardDialog, cardFields, ChangeCardSource, FieldPicker } from './DataCards';
import { ModelDialog } from './Model';
import { fieldFor, tableFor } from './RecordFields';
import { findCard } from './pageMove';
import './siteInspector.css';

type View = keyof typeof collectionViews;
type Site = NonNullable<Application['site']>;
interface InspectorProps extends Pick<Editor, 'app' | 'update'> {
	page: PageSchema;
	selectedId?: string;
	select: (id: string | undefined) => void;
}

const blocks = [
	['feature', '封面图文', 'preview'], ['gallery', '作品图集', 'layout'],
	['heading', '标题', 'text-size'], ['paragraph', '正文', 'list-flat'],
	['image', '图片', 'file-media'], ['button', '页面链接', 'link'], ['group', '容器', 'layers']
] as const;
const viewIcons = { cards: 'dashboard', metric: 'graph', board: 'layout', shop: 'package' };

/** Render actual color controls rather than exposing CSS variable names on the canvas. */
function Color({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
	return <label className="site-color">{label}
		<span>{value.toUpperCase()}<Input type="color" value={value} aria-label={label} onChange={event => change(event.target.value)} /></span>
	</label>;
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
		if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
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
		<input hidden type="file" ref={input} accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => {
			const file = event.target.files?.[0];
			if (file) { replaceImage(file); }
			event.target.value = '';
		}} />
		<ActionButton icon="file-media" onClick={() => input.current!.click()}>替换图片</ActionButton>
		{error && <p role="alert" className="error">{error}</p>}
		<label>图片说明<Input value={String(props.alt ?? '')} onChange={event => patch({ props: { alt: event.target.value } })} /></label>
		<div className="site-grid">
			<label>比例<select value={node.style?.aspectRatio ?? 'auto'} onChange={event => patch({ style: { aspectRatio: event.target.value } })}>
				<option value="auto">原图</option>{['1 / 1', '4 / 3', '3 / 4', '16 / 9', '16 / 7'].map(ratio =>
					<option key={ratio} value={ratio}>{ratio.replace(' / ', ' ∶ ')}</option>)}
			</select></label>
			<label>适配<select value={String(props.objectFit ?? 'cover')} onChange={event => patch({ props: { objectFit: event.target.value } })}>
				<option value="cover">填满</option><option value="contain">完整</option>
			</select></label>
		</div>
	</>;
}

/** Preserve responsive expressions until the user explicitly sets a fixed size. */
function Spacing({ label, value, change }: { label: string; value?: string | number; change: (value: number | string) => void }) {
	return <label>{label}<NumberSetter min={0} value={typeof value === 'number' ? value : ''} placeholder="自动" onChange={change} /></label>;
}

type ChangeProperties = (patch: NodePatch, remove?: string[]) => void;

/** Bindings are edited here. The record value displayed in the canvas never enters the design document. */
function Properties({ app, node, patch, table }: {
	app: Application; node: DesignerNode; patch: ChangeProperties; table?: Table;
}) {
	const { componentName, props = {}, style = {} } = node;
	const accent = app.site!.accent;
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
		case 'Switch': return <label><input type="checkbox" checked={Boolean(props.checked)}
			onChange={event => patch({ props: { checked: event.target.checked } })} />默认开启</label>;
		case 'Text': return <>
			{table && <label>内容来源<select value={String(props['data-field'] ?? '')} onChange={event => {
				const id = event.target.value;
				if (id) {
					patch({ title: fieldFor(table, id).label, props: { 'data-field': id }, bindings: { children: undefined } }, ['children']);
				} else {
					patch({ title: '文字', props: { children: fieldFor(table, String(props['data-field'])).label } }, ['data-field', 'data-label']);
				}
			}}>
				<option value="">固定文字</option>
				{cardFields(table).map(field => <option value={field.id} key={field.id}>{table.name} · {field.label}</option>)}
			</select></label>}
			{props['data-field']
				? <label><input type="checkbox" checked={!!props['data-label']} onChange={event => patch({ props: { 'data-label': event.target.checked } })} />显示字段名</label>
				: <label>文字内容<textarea rows={3} value={String(props.children ?? '')} onChange={event => patch({ props: { children: event.target.value } })} /></label>}
			<div className="site-grid">
				<Spacing label="字号" value={style.fontSize} change={fontSize => patch({ style: { fontSize } })} />
				<label>字重<select value={style.fontWeight ?? 400} onChange={event => patch({ style: { fontWeight: Number(event.target.value) } })}>
					<option value="400">常规</option><option value="500">中等</option><option value="600">半粗</option><option value="700">加粗</option>
				</select></label>
				<label>对齐<select value={String(props.align ?? 'left')} onChange={event => patch({ props: { align: event.target.value } })}>
					<option value="left">居左</option><option value="center">居中</option><option value="right">居右</option>
				</select></label>
				<label>字体<select value={style.fontFamily ? 'serif' : 'system'} onChange={event => patch({
					style: { fontFamily: event.target.value === 'serif' ? '"Songti SC", "Noto Serif CJK SC", serif' : '' }
				})}><option value="system">系统</option><option value="serif">宋体</option></select></label>
			</div>
			{color('color', '文字颜色', '#1b2b34')}
		</>;
		case 'Button': return <>
			<label>按钮文字<Input value={String(props.children ?? '')} onChange={event => patch({ props: { children: event.target.value } })} /></label>
			<label>点击动作<select value={props['data-detail'] ? ':detail' : String(props['data-page'] ?? '')} onChange={event => {
				if (event.target.value === ':detail') { patch({ props: { 'data-detail': true } }, ['data-page']); }
				else { patch({ props: { 'data-page': event.target.value } }, ['data-detail']); }
			}}>
				<option value="" disabled>选择页面</option>
				{table && <option value=":detail">打开当前记录详情</option>}
				{app.site!.pages.map(item => <option value={item.meta.id} key={item.meta.id}>{item.meta.name}</option>)}
				{app.pages.map(item => <option value={tablePageId(item.tableId)} key={tablePageId(item.tableId)}>{item.title} · 业务页</option>)}
			</select></label>
			{color('backgroundColor', '按钮背景', accent)}
			{color('color', '文字颜色', '#ffffff')}
			<Spacing label="圆角" value={style.borderRadius} change={borderRadius => patch({ style: { borderRadius } })} />
		</>;
		case 'Container': return <>
			<label>内容排列<select value={String(props.direction)} onChange={event => {
				const direction = event.target.value;
				const classes = String(props.className ?? '').split(' ').filter(name => name && name !== 'site-row');
				if (direction === 'row') { classes.push('site-row'); }
				patch({ props: { direction, className: classes.join(' ') } });
			}}><option value="col">纵向排列</option><option value="row">横向排列 · 小屏换行</option></select></label>
			<div className="site-grid">
				<Spacing label="间距" value={style.gap} change={gap => patch({ style: { gap } })} />
				<Spacing label="内边距" value={style.padding} change={padding => patch({ style: { paddingBlock: '', padding } })} />
			</div>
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
		<label><input type="checkbox" checked={style['--item-border'] !== '0px'}
			onChange={event => patch({ style: { '--item-border': event.target.checked ? '1px' : '0px' } })} />显示边框</label>
	</details>;
}

/** Changing a card's source or switching away from cards discards its child layout. Confirm before committing. */
function CollectionSettings({ app, page, node, commit, patch, addField, addDetail }: {
	app: Application; page: PageSchema; node: DesignerNode; commit: (page: PageSchema) => void;
	patch: ChangeProperties; addField: (id: string) => void; addDetail: () => void;
}) {
	const [replace, setReplace] = useState<View>();
	const view = node.props!['data-view'] as View;
	const table = tableFor(app, String(node.props!['data-collection']));
	const choices = view === 'shop' ? app.tables.filter(item => item.catalog) : app.tables;
	const cards = view === 'cards';
	function switchView(next: View) {
		if (cards || next === 'cards') { setReplace(next); }
		else { commit(bindCollection(page, node.id, next, table)); }
	}
	return <>
		{cards
			? <div className="card-source">
				<div><small>数据来源</small><strong>{table.name}</strong></div>
				<ActionButton icon="refresh" variant="ghost" onClick={() => setReplace('cards')}>重新生成</ActionButton>
			</div>
			: <label>数据表<select value={table.id} onChange={event => commit(bindCollection(page, node.id, view, choices[event.target.selectedIndex]))}>
				{choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</select></label>}
		<label>展示方式<select value={view} onChange={event => switchView(event.target.value as View)}>
			{Object.entries(collectionViews).map(([id, label]) => <option key={id} value={id} disabled={id === 'shop' && !table.catalog}>{label}</option>)}
		</select></label>
		{cards && <>
			<ChangeCardSource app={app} page={page} node={node} commit={commit} />
			<div className="columns-control" role="group" aria-label="每行卡片数">
				{[0, 1, 2, 3, 4].map(count => <button key={count} type="button"
					aria-pressed={(node.props!['data-columns'] ?? 0) === count}
					onClick={() => count ? patch({ props: { 'data-columns': count } }) : patch({}, ['data-columns'])}>
					{count ? count + ' 列' : '自动'}
				</button>)}
			</div>
			<div className="site-grid">
				<FieldPicker table={table} insert={addField} />
				<ActionButton icon="add" onClick={addDetail}>详情按钮</ActionButton>
			</div>
			<CardAppearance style={node.style ?? {}} patch={patch} />
			<small>点选任意卡片里的内容即可编辑。每条记录共用同一套排版。</small>
		</>}
		{view === 'shop' && <small>在数据模型中设置单价和库存字段，在权限中为会员勾选「下单」。</small>}
		{view === 'board' && <label>按字段分组<select value={String(node.props!['data-group'])}
			onChange={event => commit(bindCollection(page, node.id, view, table, event.target.value))}>
			{table.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</select></label>}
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

/** The palette always inserts into the selected container or immediately after the selected leaf. */
export function SiteInspector({ app, update, page, selectedId, select }: InspectorProps) {
	const site = app.site!;
	const catalog = app.tables.find(table => table.catalog);
	const root = page.components[0];
	const selected = selectedId ? findNode(selectedId, page.components) : undefined;
	const node = selected && selected !== root ? selected : undefined;
	const parent = node ? findNode(findParentNodeId(page.components, node.id)!, page.components)! : root;
	const index = node ? parent.children!.indexOf(node) : -1;
	const container = node?.isContainer && (!node.props?.['data-collection'] || node.props['data-view'] === 'cards') ? node : parent;
	const card = findCard(page, container.id);
	const table = card && tableFor(app, String(card.props!['data-collection']));
	const [dialog, show] = useState<'cards' | 'create'>();
	const [panel, switchPanel] = useState<'insert' | 'properties'>(node ? 'properties' : 'insert');
	useLayoutEffect(() => {
		switchPanel(selectedId && selectedId !== 'root' ? 'properties' : 'insert');
	}, [selectedId]);

	const changeSite = (patch: Partial<Site>) => update({ ...app, site: { ...site, ...patch } });
	function commit(next: PageSchema, source = app) {
		update({ ...source, site: { ...site, pages: site.pages.map(item => item.meta.id === next.meta.id ? next : item) } });
	}
	const apply = (change: PageOperation) => commit(applyPageOperations(page, [change]));
	const move = (offset: number) => apply({ type: 'move', id: node!.id, parentId: parent.id, index: index + offset });

	/** A binding and a constant, like a detail action and a page link, must be replaced atomically. */
	const patch: ChangeProperties = (change, remove) => {
		const next = applyPageOperations(page, [{ type: 'update', id: node!.id, patch: change }]);
		if (remove) {
			const props = findNode(node!.id, next.components)!.props!;
			for (const key of remove) { delete props[key]; }
		}
		commit(next);
	};

	function insert(template: DesignerNode, into = container, position = node && into !== node ? index + 1 : undefined, source = app) {
		const child = copyNode(template);
		commit(applyPageOperations(page, [{ type: 'insert', parentId: into.id, index: position, node: child }]), source);
		select(child.id);
	}
	const addField = (id: string) => insert(cardField(fieldFor(table!, id)));
	const addDetail = () => insert(cardDetail());
	return <div className="site-inspector">
		<div className="inspector-switch">
			<button aria-pressed={panel === 'insert'} onClick={() => switchPanel('insert')}>插入</button>
			<button aria-pressed={panel === 'properties'} onClick={() => switchPanel('properties')}>{node ? '组件属性' : '网站外观'}</button>
		</div>
		{card && card !== node && <button className="card-context" onClick={() => select(card.id)}>
			<Icon name="arrow-left" /><span>{table!.name} · 全部卡片</span>
		</button>}
		{panel === 'properties' && node && <section key={node.id}>
			<div className="row">
				<ActionButton icon="arrow-left" variant="ghost" title="返回上层" onClick={() => select(parent === root ? undefined : parent.id)} />
				<h3 className="grow">{node.title}</h3>
				<ActionButton icon="close" variant="ghost" title="取消选择" onClick={() => select(undefined)} />
			</div>
			<div className="site-order">
				<ActionButton icon="arrow-up" title="上移" disabled={index === 0} onClick={() => move(-1)} />
				<ActionButton icon="arrow-down" title="下移" disabled={index === parent.children!.length - 1} onClick={() => move(1)} />
				<ActionButton icon="copy" title="复制" onClick={() => insert(node, parent, index + 1)} />
				<ActionButton icon="trash" title="删除" onClick={() => {
					apply({ type: 'remove', id: node.id });
					select(parent === root ? undefined : parent.id);
				}} />
			</div>
			{node.props?.['data-collection']
				? <CollectionSettings app={app} page={page} node={node} commit={commit} patch={patch} addField={addField} addDetail={addDetail} />
				: <Properties app={app} node={node} table={table} patch={patch} />}
			{node.isContainer && container === node && <ActionButton variant="default" icon="add" onClick={() => switchPanel('insert')}>
				{node === card ? '向卡片插入组件' : '向容器插入组件'}
			</ActionButton>}
		</section>}
		{panel === 'insert' && <section>
			<div className="row">
				<h3 className="grow">{container === root ? '插入到页面' : container === card ? '插入到每张卡片' : '插入到「' + container.title + '」'}</h3>
				{node && <ActionButton icon="close" variant="ghost" title="取消选择" onClick={() => select(undefined)} />}
			</div>
			{node && node !== container && <small>放在「{node.title}」之后</small>}
			{table && <div className="site-grid">
				<FieldPicker table={table} insert={addField} />
				<ActionButton icon="add" onClick={addDetail}>详情按钮</ActionButton>
			</div>}
			<div className="site-grid">
				{blocks.map(([kind, label, icon]) => <ActionButton key={kind} icon={icon} onClick={() => {
					const destination = site.pages.find(item => item.meta.id !== page.meta.id) ?? page;
					insert(siteBlock(kind, destination.meta.id));
				}}>{label}</ActionButton>)}
			</div>
			{!card && <>
				<h3>连接数据</h3>
				{app.tables.length ? <div className="site-grid">
					{(Object.keys(collectionViews) as View[]).map(view => <ActionButton key={view} icon={viewIcons[view]}
						disabled={view === 'shop' && !catalog}
						onClick={() => view === 'cards' ? show('cards') : insert(collectionBlock(view, view === 'shop' ? catalog! : app.tables[0]))}>
						{collectionViews[view]}
					</ActionButton>)}
				</div> : <ActionButton icon="database" onClick={() => show('create')}>新建表并插入数据卡片</ActionButton>}
			</>}
		</section>}
		{panel === 'properties' && !node && <section>
			<h3>网站外观</h3>
			<Color label="主题色" value={site.accent} change={accent => changeSite({ accent })} />
			<label>页脚文字<textarea rows={2} value={site.footer} onChange={event => changeSite({ footer: event.target.value })} /></label>
		</section>}
		{dialog === 'cards' && <CardDialog app={app} close={() => show(undefined)} save={source => {
			insert(collectionBlock('cards', source.table, undefined, source.fields));
			show(undefined);
		}} />}
		{dialog === 'create' && <ModelDialog app={app} action={{ kind: 'create' }} close={() => show(undefined)} commit={(next, id) => {
			insert(collectionBlock('cards', tableFor(next, id!)), container, undefined, next);
			show(undefined);
		}} />}
	</div>;
}
