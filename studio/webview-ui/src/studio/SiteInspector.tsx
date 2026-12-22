/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState } from 'react';
import { tablePageId, type Application } from '../../../src/application';
import { applyPageOperations, findNode, findParentNodeId, type DesignerNode, type PageOperation, type PageSchema } from '../../../src/pageModel';
import { bindCollection, collectionBlock, collectionViews, siteBlock } from '../../../src/site';
import { Input } from '../components/ui/input';
import { copyNode } from '../components/web-designer/hooks/use-clipboard';
import { NumberSetter } from '../components/web-designer/setter/number-setter';
import type { NodePatch } from '../components/web-designer/types';
import { ActionButton, type Editor } from './controls';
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

function Properties({ app, node, patch }: { app: Application; node: DesignerNode; patch: (patch: NodePatch) => void }) {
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
			<label>文字内容<textarea rows={3} value={String(props.children ?? '')} onChange={event => patch({ props: { children: event.target.value } })} /></label>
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
			<label>跳转到<select value={String(props['data-page'] ?? '')} onChange={event => patch({ props: { 'data-page': event.target.value } })}>
				<option value="" disabled>选择页面</option>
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

function CollectionSettings({ app, page, node, commit }: { app: Application; page: PageSchema; node: DesignerNode; commit: (page: PageSchema) => void }) {
	const view = node.props!['data-view'] as View;
	const table = app.tables.find(item => item.id === node.props!['data-collection'])!;
	const choices = view === 'shop' ? app.tables.filter(item => item.catalog) : app.tables;
	return <>
		<label>数据表<select value={table.id} onChange={event => commit(bindCollection(page, node.id, view, choices[event.target.selectedIndex]))}>
			{choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
		</select></label>
		<label>展示方式<select value={view} onChange={event => commit(bindCollection(page, node.id, event.target.value as View, table))}>
			{Object.entries(collectionViews).map(([id, label]) => <option value={id} key={id} disabled={id === 'shop' && !table.catalog}>{label}</option>)}
		</select></label>
		{view === 'shop' && <small>在数据模型中设置单价和库存字段，在权限中为会员勾选「下单」。</small>}
		{view === 'board' && <label>按字段分组<select value={String(node.props!['data-group'])}
			onChange={event => commit(bindCollection(page, node.id, view, table, event.target.value))}>
			{table.fields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}
		</select></label>}
	</>;
}

/** The application history stays authoritative. Selection is transient and never changes the published layout. */
export function SiteInspector({ app, update, page, selectedId, select }: InspectorProps) {
	const site = app.site!;
	const catalog = app.tables.find(table => table.catalog);
	const root = page.components[0];
	const selected = selectedId ? findNode(selectedId, page.components) : undefined;
	const node = selected && selected !== root ? selected : undefined;
	const parent = node ? findNode(findParentNodeId(page.components, node.id)!, page.components)! : root;
	const index = node ? parent.children!.indexOf(node) : -1;
	const container = node?.isContainer && !node.props?.['data-collection'] ? node : parent;

	const changeSite = (patch: Partial<Site>) => update({ ...app, site: { ...site, ...patch } });
	const commit = (next: PageSchema) => changeSite({ pages: site.pages.map(item => item.meta.id === next.meta.id ? next : item) });
	const apply = (change: PageOperation) => commit(applyPageOperations(page, [change]));
	const move = (offset: number) => apply({ type: 'move', id: node!.id, parentId: parent.id, index: index + offset });

	function insert(template: DesignerNode, into: DesignerNode, position?: number) {
		const child = copyNode(template);
		apply({ type: 'insert', parentId: into.id, index: position, node: child });
		select(child.id);
	}

	return <div className="site-inspector">
		{node && <section key={node.id}>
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
				? <CollectionSettings app={app} page={page} node={node} commit={commit} />
				: <Properties app={app} node={node} patch={patch => apply({ type: 'update', id: node.id, patch })} />}
		</section>}
		{!node && <small>在画布上选择内容，直接修改文字、图片和布局。</small>}
		<section>
			<h3>添加到{container === root ? '页面' : '「' + container.title + '」'}</h3>
			<div className="site-grid">
				{blocks.map(([kind, label, icon]) => <ActionButton key={kind} icon={icon} onClick={() => {
					const destination = site.pages.find(item => item.meta.id !== page.meta.id) ?? page;
					insert(siteBlock(kind, destination.meta.id), container, node && container !== node ? index + 1 : undefined);
				}}>{label}</ActionButton>)}
			</div>
			{!!app.tables.length && <>
				<h3>连接数据</h3>
				<div className="site-grid">
					{(Object.keys(collectionViews) as View[]).map(view => <ActionButton key={view} icon={viewIcons[view]}
						disabled={view === 'shop' && !catalog}
						onClick={() => insert(collectionBlock(view, view === 'shop' ? catalog! : app.tables[0]), container, node && container !== node ? index + 1 : undefined)}>
						{collectionViews[view]}
					</ActionButton>)}
				</div>
				{!catalog && <small>添加商品橱窗前，请先在数据模型中设置商品表。</small>}
			</>}
		</section>
		{!node && <section>
			<h3>网站外观</h3>
			<Color label="主题色" value={site.accent} change={accent => changeSite({ accent })} />
			<label>页脚文字<textarea rows={2} value={site.footer} onChange={event => changeSite({ footer: event.target.value })} /></label>
		</section>}
	</div>;
}
