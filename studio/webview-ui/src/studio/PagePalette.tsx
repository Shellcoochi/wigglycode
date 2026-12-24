/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState, type Ref } from 'react';
import { iconName } from '../../../src/displayData';
import { repeatsRecords, tablePageId, visitPage, type Table } from '../../../src/application';
import { applyPageOperations, findNode, findParentNodeId, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { recordPart, type RecordPart } from '../../../src/recordLayout';
import { independent, instanceId, instantiate, sharedComponents, sharedScope } from '../../../src/sharedComponents';
import { generateNodeId } from '../components/web-designer/utils/tools';
import { cardDetail, cardField, collectionBlock, collectionViews, group, landingSection, landingSections, recordFormButton, shopAction, siteBlock } from '../../../src/site';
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
	['heading', '标题', 'text-size'], ['paragraph', '正文', 'list-flat'],
	['image', '图片', 'file-media'], ['button', '操作按钮', 'link']
] as const;
/** Column groups are ordinary containers. They can be moved, resized or emptied independently. */
function splitRow(count: number) {
	const columns = Array.from({ length: count }, (_, index) =>
		group('column_' + index, '第 ' + (index + 1) + ' 栏', [], { minHeight: 96, padding: 12, flex: '1 1 0' }));
	return group('row', count === 2 ? '两栏' : '三栏', columns, { gap: 16 }, true);
}

const sectionIcons = { banner: 'section-banner', services: 'section-services', slider: 'section-slider', pricing: 'section-pricing' };
const viewIcons = { table: 'table', cards: 'dashboard', metric: 'graph', chart: 'dashboard', board: 'layout', shop: 'package' };

/** Derive the insertion point and editing scope once for the palette, inspector and selection path. */
export function pageEditing({ app, update }: Pick<Editor, 'app' | 'update'>, page: PageSchema,
	selectedId: string | undefined, select: (id?: string) => void, locate: (pageId: string, id: string) => void,
	management?: Table) {
	const site = app.site;
	const root = page.components[0];
	const selected = selectedId ? findNode(selectedId, page.components) : undefined;
	const node = selected && selected !== root ? selected : undefined;
	const parent = node ? findNode(findParentNodeId(page.components, node.id)!, page.components)! : root;
	const index = node ? parent.children!.indexOf(node) : -1;
	const container = node?.isContainer && (!node.props?.['data-collection'] || repeatsRecords(node)) ? node : parent;
	const shared = sharedComponents(management ? [] : site!.pages);
	const scope = sharedScope(page, selectedId ?? root.id);
	// Keep the selection intact when deleting a group would strand instances or erase slot contents.
	let removalIssue: string | undefined;
	let copyIssue: string | undefined;
	if (node) {
		visitPage(node, child => {
			const part = child.props?.['data-record-part'];
			if (part === 'filters' || part === 'table') {
				copyIssue = '当前页已包含「' + child.title + '」。要显示另一份数据，请插入数据表格。';
			}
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

	/** A managed page keeps its route and fields even if the author removes every component. */
	function commit(next: PageSchema, source = app) {
		if (management) {
			const pages = source.pages.map(item => item.tableId === management.id ? { ...item, layout: next } : item);
			update({ ...source, pages });
		} else {
			const website = source.site!;
			// Only explicitly paired sheets share seed rows. A layout change must never overwrite another page.
			const sheet = node?.props?.linkedSheet && findNode(node.id, next.components)?.props;
			const pages = website.pages.map(item => {
				if (item.meta.id === next.meta.id) { return next; }
				if (!sheet || sheet.text === node!.props!.text) { return item; }
				const peer = item.components[0].children?.find(child => child.props?.linkedSheet && child.props.dataset === sheet.dataset);
				return peer ? applyPageOperations(item, [{ type: 'update', id: peer.id, patch: { props: { text: sheet.text } } }]) : item;
			});
			update({ ...source, site: { ...website, pages } });
		}
	}

	/** Allocate a fresh subtree only at commit time, after any source selection. */
	function insert(template: DesignerNode, target = point, source = app, linked = false) {
		const { parentId, index } = target;
		const child = linked ? instantiate(template, generateNodeId()) : copyNode(independent(template));
		commit(applyPageOperations(page, [{ type: 'insert', parentId, index, node: child }]), source);
		select(child.id);
	}
	const fixed = !!scope.owner?.instanceOf && node !== scope.owner && (scope.locked || node === scope.slot);
	const duplicate = node && !fixed && !copyIssue ? () => insert(node, { parentId: parent.id, index: index + 1 }) : undefined;
	/** Insert all rows as siblings in a single undo step. Copy before editing so internal links follow each clone. */
	function repeat(rows: string[][]) {
		const copies = rows.map(row => {
			const copy = copyNode(independent(node!));
			const { labels, glyphs } = staticContent(copy);
			// Preserve custom layer names. A container named after its first label follows the pasted label.
			if (copy.isContainer && copy.title === labels[0].props!.children && row[0].trim()) {
				copy.title = row[0].trim();
			}
			row.forEach((children, column) => {
				if (column < labels.length) {
					const label = labels[column];
					label.props = { ...label.props, children };
				} else {
					const glyph = glyphs[column - labels.length];
					glyph.props = { ...glyph.props, name: iconName(children)! };
				}
			});
			return copy;
		});
		commit(applyPageOperations(page, copies.map((copy, offset) => ({
			type: 'insert', parentId: parent.id, index: index + offset + 1, node: copy
		}))));
		select(copies[copies.length - 1].id);
	}

	const remove = node && !fixed && !removalIssue ? () => {
		commit(applyPageOperations(page, [{ type: 'remove', id: node.id }]));
		select(parent === root ? undefined : parent.id);
	} : undefined;

	return { app, update, page, site, management, root, shared, scope, removalIssue, copyIssue, fixed, duplicate, repeat, remove, locate, node, parent, index, container, card, table, point, select, commit, insert };
}

/** Keep bulk editing and pasted columns in canvas order, excluding system-owned content. */
export function staticContent(node: DesignerNode) {
	let repeatable = true;
	const pictures: DesignerNode[] = [];
	const glyphs: DesignerNode[] = [];
	const labels: DesignerNode[] = [];
	function collect(item: DesignerNode) {
		// Do not edit locked components, repeated records or system-owned labels from a parent.
		if (item.instanceOf || item.shared || item.props?.['data-collection'] || item.props?.['data-record-part']) { repeatable = false; return; }
		if (item.componentName === 'Glyph') { glyphs.push(item); }
		if (item.componentName === 'Image' && !item.bindings?.src) { pictures.push(item); }
		if (['Text', 'Button'].includes(item.componentName) && !item.props?.['data-field'] && !item.bindings?.children &&
			typeof item.props?.children === 'string') { labels.push(item); }
		item.children?.forEach(collect);
	}
	collect(node);
	return { pictures, labels, glyphs, repeatable };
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
	const { app, page, site, management, container, node, point, root, card, table, insert, shared, scope } = editing;
	const [query, setQuery] = useState('');
	const [placement, setPlacement] = useState(false);
	const [pending, setPending] = useState<Target & { view: 'cards' | 'table' }>();
	const [form, setForm] = useState<{ target: Target; table: Table }>();
	const destination = management ? site?.pages[0]?.meta.id ?? tablePageId(management.id)
		: (site!.pages.find(item => item.meta.id !== page.meta.id) ?? page).meta.id;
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
		if (management) {
			const present = new Set();
			visitPage(root, item => present.add(item.props?.['data-record-part']));
			const actions: [RecordPart, string][] = [['filters', 'search'], ['table', 'table'], ['query', 'search'], ['reset', 'history'], ['refresh', 'refresh']];
			const items: Material[] = actions.filter(([key]) => key !== 'table' && key !== 'filters' || !present.has(key))
				.map(([key, icon]) => ({
					id: 'list-' + key, label: recordPart(key).title!, icon, collection: true, insert: target => insert(recordPart(key), target)
				}));
			items.unshift({ id: 'create-current', label: '新增记录', icon: 'add', insert: target => insert(recordFormButton(management), target) });
			groups.push({ name: management.name + ' · 列表操作', items });
		}
		groups.push({ name: '连接数据', items: app.tables.length
			? (Object.keys(collectionViews) as View[]).map((view): Material => ({
				id: view, label: collectionViews[view], icon: viewIcons[view], collection: true,
				disabled: view === 'shop' && !catalog,
				insert: target => view === 'cards' ? setPending({ ...target, view }) : insert(collectionBlock(view, view === 'shop' ? catalog! : management ?? app.tables[0]), target)
			})).concat({
				id: 'new-record', label: '新增表单', icon: 'add',
				insert: target => app.tables.length === 1 ? insert(recordFormButton(app.tables[0]), target) : setForm({ target, table: app.tables[0] })
			})
			: [
				{ id: 'table', label: '数据表格', icon: 'table', collection: true, insert: target => setPending({ ...target, view: 'table' }) },
				{ id: 'create', label: '新建表并插入数据卡片', icon: 'database', collection: true, insert: target => setPending({ ...target, view: 'cards' }) }
			]
		});
	}
	const basics: Material[] = blocks.map(([kind, label, icon]) => ({
		id: kind, label, icon, insert: target => insert(siteBlock(kind, destination), target)
	}));
	basics.push(
		{ id: 'glyph', label: '图标', icon: 'symbol-class', insert: target => insert({
			id: 'glyph', title: '图标', componentName: 'Glyph', props: { name: 'star' },
			style: { width: 40, height: 40, fontSize: 20, color: '#2563eb' }
		}, target) },
		{ id: 'input', label: '输入框', icon: 'edit', insert: target => insert({
			id: 'input', title: '输入框', componentName: 'TextInput', props: { placeholder: '请输入文字' }
		}, target) },
		{ id: 'sheet', label: '粘贴数据 · 图表与列表', icon: 'table', insert: target => insert({
			id: 'sheet', title: '数据展示', componentName: 'DisplayData',
			props: { kind: 'columns', text: '月份\t数量\n一月\t12\n二月\t20\n三月\t16', hint: '搜索', caption: '', subtitle: false },
			style: { minHeight: 240 }
		}, target) },
		{ id: 'group', label: '容器', icon: 'layers', insert: target => insert(siteBlock('group', destination), target) },
		{ id: 'row', label: '横向容器', icon: 'layout', insert: target => insert(group('row', '横向容器', [], {
			minHeight: 72, padding: 12, gap: 12, alignItems: 'center', flexWrap: 'wrap'
		}, true), target) },
		{ id: 'two', label: '两栏', icon: 'layout', insert: target => insert(splitRow(2), target) },
		{ id: 'three', label: '三栏', icon: 'layout', insert: target => insert(splitRow(3), target) }
	);
	groups.splice(card ? 1 : 0, 0, { name: '基础与布局', items: basics });
	groups.push({ name: '组合区块', items: [
		{ id: 'feature', label: '封面图文', icon: 'preview', insert: target => insert(siteBlock('feature', destination), target) },
		{ id: 'gallery', label: '作品图集', icon: 'layout', insert: target => insert(siteBlock('gallery', destination), target) }
	] });
	// Quick insertion always appends a peer section. A selected photo must not swallow the next section.
	if (!card && !management && !scope.owner) {
		const sections = (Object.keys(landingSections) as (keyof typeof landingSections)[]).map(kind => ({
			id: kind, label: landingSections[kind], icon: sectionIcons[kind],
			insert: (target: Target) => insert(landingSection(kind, destination), target)
		}));
		groups.unshift({ name: '快速搭建 · 点击追加到页尾', items: sections });
	}
	const term = query.trim().toLowerCase();
	const results = groups.map(({ name, items }) => ({
		name, items: items.filter(item => (name + item.label).toLowerCase().includes(term))
	})).filter(group => group.items.length);
	const hint = node && node !== container ? '插到「' + node.title + '」之后'
		: container === root ? '插入到页面' : container === card ? '插入到每张卡片' : '插入到「' + container.title + '」';
	return <div className="page-palette">
		<h3 className="palette-heading"><Icon name="add" />插入组件</h3>
		<div className="palette-tools">
			<label className="palette-search"><Icon name="search" />
				<Input ref={search} type="search" aria-label="搜索组件和字段" placeholder={card ? '搜索组件和字段' : '搜索组件'} value={query}
					onChange={event => setQuery(event.target.value)} onKeyDown={event => {
						if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery(''); }
					}} />
			</label>
			{!management && !card && !scope.owner && <ImportComponent editing={editing} />}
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
					})} onDragEnd={() => drag.end()} onClick={() => card && item.id === 'button' ? setPlacement(true) : item.insert(Object.hasOwn(landingSections, item.id) ? { parentId: root.id, index: root.children!.length } : point)}>
					<span>{item.label}</span>
				</ActionButton>)}</div>
			</section>)}
			{!results.length && <small role="status">没有匹配项，请更换关键词</small>}
		</div>
		{placement && <Dialog title="操作按钮放在哪里" confirm="插入到页面" close={() => setPlacement(false)} onConfirm={() => {
			insert(siteBlock('button', destination), { parentId: root.id, index: root.children!.length });
			setPlacement(false);
		}}>
			<p>页面按钮只出现一次，没有数据时也可使用。卡片按钮会随每条记录重复。</p>
			<ActionButton icon="add" onClick={() => {
				insert(siteBlock('button', destination));
				setPlacement(false);
			}}>插入到每张卡片</ActionButton>
		</Dialog>}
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
			insert(collectionBlock(pending.view, tableFor(next, id!)), pending, next);
			setPending(undefined);
		}} />)}
	</div>;
}
