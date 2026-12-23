/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState, type Ref } from 'react';
import { repeatsRecords, visitPage, type Table } from '../../../src/application';
import { applyPageOperations, findNode, findParentNodeId, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { independent, instanceId, instantiate, sharedComponents, sharedScope } from '../../../src/sharedComponents';
import { generateNodeId } from '../components/web-designer/utils/tools';
import { cardDetail, cardField, collectionBlock, collectionViews, recordFormButton, shopAction, siteBlock } from '../../../src/site';
import { Input } from '../components/ui/input';
import { copyNode } from '../components/web-designer/hooks/use-clipboard';
import { ActionButton, Dialog, Icon, TablePicker, type Editor } from './controls';
import { ImportComponent } from './ComponentLibrary';
import { CardDialog, cardFields } from './DataCards';
import { ModelDialog } from './Model';
import { tableFor } from './RecordFields';
import { findCard, type PageDrag } from './pageMove';

type View = keyof typeof collectionViews;
type Target = { parentId: string; index: number };

const blocks = [
	['feature', '封面图文', 'preview'], ['gallery', '作品图集', 'layout'],
	['heading', '标题', 'text-size'], ['paragraph', '正文', 'list-flat'],
	['image', '图片', 'file-media'], ['button', '操作按钮', 'link'], ['group', '容器', 'layers']
] as const;
const viewIcons = { cards: 'dashboard', metric: 'graph', chart: 'dashboard', board: 'layout', shop: 'package' };

/** Derive the insertion point and editing scope once for the palette, inspector and selection path. */
export function pageEditing({ app, update }: Pick<Editor, 'app' | 'update'>, page: PageSchema,
	selectedId: string | undefined, select: (id?: string) => void, locate: (pageId: string, id: string) => void) {
	const site = app.site!;
	const root = page.components[0];
	const selected = selectedId ? findNode(selectedId, page.components) : undefined;
	const node = selected && selected !== root ? selected : undefined;
	const parent = node ? findNode(findParentNodeId(page.components, node.id)!, page.components)! : root;
	const index = node ? parent.children!.indexOf(node) : -1;
	const container = node?.isContainer && (!node.props?.['data-collection'] || repeatsRecords(node)) ? node : parent;
	const shared = sharedComponents(site.pages);
	const scope = sharedScope(page, selectedId ?? root.id);
	// Keep the selection intact when deleting a group would strand instances or erase slot contents.
	let removalIssue: string | undefined;
	if (node) {
		visitPage(node, child => {
			if (child.shared && shared.instances.some(item => item.node.instanceOf === child.shared!.id)) {
				removalIssue = '请先在主组件「' + child.shared.name + '」取消共享，再删除。';
			}
			if (child.slot && scope.owner?.shared && shared.instances.some(item =>
				item.node.instanceOf === scope.owner!.shared!.id &&
				findNode(instanceId(item.node.id, scope.owner!, child), [item.node])!.customSlot)) {
				removalIssue = '插槽「' + child.slot + '」已有独立内容，请先恢复插槽或解除关联。';
			}
		});
	}
	const card = findCard(page, container.id);
	const table = card && tableFor(app, String(card.props!['data-collection']));
	const point = { parentId: container.id, index: node && container !== node ? index + 1 : container.children?.length ?? 0 };

	function commit(next: PageSchema, source = app) {
		update({ ...source, site: { ...site, pages: site.pages.map(item => item.meta.id === next.meta.id ? next : item) } });
	}

	/** Allocate a fresh subtree only at commit time, after any source selection. */
	function insert(template: DesignerNode, target = point, source = app, linked = false) {
		const child = linked ? instantiate(template, generateNodeId()) : copyNode(independent(template));
		commit(applyPageOperations(page, [{ type: 'insert', ...target, node: child }]), source);
		select(child.id);
	}
	return { app, update, page, site, root, shared, scope, removalIssue, locate, node, parent, index, container, card, table, point, select, commit, insert };
}

export type PageEditing = ReturnType<typeof pageEditing>;

/** A bound field or row action belongs to the list where its drag began. */
interface Material {
	id: string;
	label: string;
	icon: string;
	cardId?: string;
	collection?: boolean;
	linked?: boolean;
	disabled?: boolean;
	insert: (target: Target) => void;
}

/** Search and drag share the same materials as click insertion. No draft node is created on dragstart. */
export function PagePalette({ editing, drag, search }: {
	editing: PageEditing; drag: PageDrag; search: Ref<HTMLInputElement>;
}) {
	const { app, page, site, container, node, point, root, card, table, insert, shared, scope } = editing;
	const [query, setQuery] = useState('');
	const [pending, setPending] = useState<Target>();
	const [form, setForm] = useState<{ target: Target; table: Table }>();
	const destination = site.pages.find(item => item.meta.id !== page.meta.id) ?? page;
	const groups: { name: string; items: Material[] }[] = [];
	if (scope.locked) {
		return <div className="page-palette"><small>组件实例</small>
			<p>在右侧调整当前实例。要添加内容，请选择独立插槽，或返回页面。</p>
			<ActionButton icon="arrow-left" onClick={() => editing.select()}>返回页面</ActionButton>
		</div>;
	}
	if (!card && !scope.owner && shared.definitions.size) {
		groups.push({ name: '共享组件', items: [...shared.definitions.values()].map(({ node: source }) => ({
			id: 'shared-' + source.shared!.id, label: source.shared!.name, icon: 'symbol-class', linked: true,
			insert: target => insert(source, target, app, true)
		})) });
	}
	if (card && table) {
		if (card.props?.['data-view'] === 'shop') {
			groups.push({ name: '商品操作', items: (['cart', 'favorite'] as const).map(action => ({
				id: action, label: action === 'cart' ? '加购按钮' : '收藏按钮', icon: action === 'cart' ? 'package' : 'heart',
				cardId: card.id, insert: target => insert(shopAction(action), target)
			})) });
		}
		groups.push({ name: table.name + ' · 当前记录', items: [
			...cardFields(table).map((field): Material => ({
				id: 'field-' + field.id, label: field.label, icon: 'table', cardId: card.id,
				insert: target => insert(cardField(field), target)
			})),
			{ id: 'detail', label: '详情按钮', icon: 'link', cardId: card.id, insert: target => insert(cardDetail(), target) },
			{ id: 'edit', label: '编辑按钮', icon: 'edit', cardId: card.id, insert: target => insert(recordFormButton('edit'), target) }
		] });
	} else {
		const catalog = app.tables.find(item => item.catalog);
		groups.push({ name: '连接数据', items: app.tables.length
			? (Object.keys(collectionViews) as View[]).map((view): Material => ({
				id: view, label: collectionViews[view], icon: viewIcons[view], collection: true,
				disabled: view === 'shop' && !catalog,
				insert: target => view === 'cards' ? setPending(target) : insert(collectionBlock(view, view === 'shop' ? catalog! : app.tables[0]), target)
			})).concat({
				id: 'new-record', label: '新增表单', icon: 'add',
				insert: target => app.tables.length === 1 ? insert(recordFormButton(app.tables[0]), target) : setForm({ target, table: app.tables[0] })
			})
			: [{ id: 'create', label: '新建表并插入数据卡片', icon: 'database', collection: true, insert: setPending }]
		});
	}
	groups.push({ name: '基础组件', items: blocks.map(([kind, label, icon]) => ({
		id: kind, label, icon, insert: target => insert(siteBlock(kind, destination.meta.id), target)
	})) });
	const term = query.trim().toLowerCase();
	const results = groups.map(({ name, items }) => ({
		name, items: items.filter(item => (name + item.label).toLowerCase().includes(term))
	})).filter(group => group.items.length);
	const hint = node && node !== container ? '插到「' + node.title + '」之后'
		: container === root ? '插入到页面' : container === card ? '插入到每张卡片' : '插入到「' + container.title + '」';
	return <div className="page-palette">
		<div className="palette-tools">
			<label className="palette-search"><Icon name="search" />
				<Input ref={search} type="search" aria-label="搜索组件和字段" placeholder={card ? '搜索组件和字段' : '搜索组件'} value={query}
					onChange={event => setQuery(event.target.value)} onKeyDown={event => {
						if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
					}} />
			</label>
			{!card && !scope.owner && <ImportComponent editing={editing} />}
		</div>
		<small>{hint}，或拖到指定位置</small>
		<div className="palette-results">
			{results.map(group => <section key={group.name}>
				<h3>{group.name}</h3>
				<div className="palette-grid">{group.items.map(item => <ActionButton key={item.id} icon={item.icon}
					data-material={item.id} draggable={!item.disabled} disabled={item.disabled}
					title={item.disabled ? '请先在数据模型中设置商品表' : item.label}
					onDragStart={event => drag.start(event.dataTransfer, {
						kind: 'insert', id: item.id, cardId: item.cardId, collection: item.collection, linked: item.linked,
						insert: (parentId, index) => item.insert({ parentId, index })
					})} onDragEnd={() => drag.end()} onClick={() => item.insert(point)}>
					<span>{item.label}</span>
				</ActionButton>)}</div>
			</section>)}
			{!results.length && <small role="status">没有匹配项，请更换关键词</small>}
		</div>
		{form && <Dialog title="插入新增表单" confirm="插入按钮" close={() => setForm(undefined)} onConfirm={() => {
			insert(recordFormButton(form.table), form.target);
			setForm(undefined);
		}}>
			<label>数据表<TablePicker app={app} table={form.table} select={id => setForm({ ...form, table: tableFor(app, id) })} /></label>
			<small>点击按钮将在本页打开「{form.table.name}」的新增表单。有新增权限时可见。</small>
		</Dialog>}
		{pending && (app.tables.length ? <CardDialog app={app} close={() => setPending(undefined)} save={source => {
			insert(collectionBlock('cards', source.table, undefined, source.fields), pending);
			setPending(undefined);
		}} /> : <ModelDialog app={app} action={{ kind: 'create' }} close={() => setPending(undefined)} commit={(next, id) => {
			insert(collectionBlock('cards', tableFor(next, id!)), pending, next);
			setPending(undefined);
		}} />)}
	</div>;
}
