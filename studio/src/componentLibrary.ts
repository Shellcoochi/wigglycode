/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';
import { tablePageId, validateApplication, visitPage, type Application } from './application';
import { applyPageOperations, findNode, findParentNodeId, nodeSchema, parseValue, validatePage, type DesignerNode, type PageSchema } from './pageModel';
import { instanceId, sharedComponents, syncShared, validateShared } from './sharedComponents';
import { picture, sitePage } from './site';

const componentFile = z.object({ format: z.literal('wiggly-component/1'), component: nodeSchema }).strict();
const references = ['data-page', 'data-collection', 'data-create'] as const;
type Position = { parentId: string; index: number };
type Reference = { key: string; source: string; options: { id: string; name: string }[] };
type Release = NonNullable<NonNullable<DesignerNode['shared']>['release']>;

/** Preserve selection and update one subtree without changing sibling order. */
export function replaceComponent(page: PageSchema, item: DesignerNode) {
	const next = structuredClone(page);
	const parent = findParentNodeId(next.components, item.id)!;
	const children = findNode(parent, next.components)!.children!;
	children[children.findIndex(child => child.id === item.id)] = item;
	next.meta.updatedAt = new Date().toISOString();
	return next;
}

/** Only built-in illustrations and the image formats supported by the inspector travel in a component file. */
function portableImage(src: string) {
	if (/^data:image\/(?:jpeg|png|gif|webp);base64,[\da-z+/]+=*$/i.test(src)) { return true; }
	return (['lake', 'court', 'forest', 'bridge', 'camp'] as const).some(scene => picture('image', '', scene).props!.src === src);
}

/** Files never transport page variables, connection samples, external resources or executable handlers. */
function validateComponent(node: DesignerNode) {
	if (!node.shared) { throw new Error('请选择主组件导出的组件包'); }
	validateShared([validatePage(sitePage('library', '组件库', [node]))]);
	visitPage(node, item => {
		if (Object.keys(item.bindings ?? {}).length) {
			throw new Error('组件包含本页绑定，请先移除绑定 · ' + item.title);
		}
		for (const [key, value] of Object.entries(item.props ?? {})) {
			if (/^(?:src|fallback)$/i.test(key)) {
				if (item.componentName !== 'Image' || typeof value !== 'string' || !portableImage(value)) {
					throw new Error('请在设计器内嵌入图片 · ' + item.title);
				}
			}
			if (/^(?:href|srcset|action|formaction|xlinkhref|asChild)$/i.test(key)) {
				throw new Error('组件包不允许此属性 · ' + key);
			}
		}
		for (const style of [item.style, item.breakpoints?.tablet, item.breakpoints?.mobile]) {
			if (Object.values(style ?? {}).some(value => typeof value === 'string' && /url\s*\(|image-set\s*\(|\\|\/\*/i.test(value))) {
				throw new Error('组件包不能引用外部样式资源 · ' + item.title);
			}
		}
	});
	return node.shared;
}

/** A content digest detects divergence, not publisher identity. The release log itself isn't component content. */
async function fingerprint(node: DesignerNode) {
	const { id, name } = node.shared!;
	const bytes = new TextEncoder().encode(JSON.stringify({ ...node, shared: { id, name } }));
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Re-export unchanged installations in the original project's vocabulary without creating a new branch. */
export async function releaseComponent(source: DesignerNode) {
	const component = parseValue(nodeSchema, source);
	const shared = validateComponent(component);
	const history = shared.release?.history ?? [];
	let base = await fingerprint(component);
	if (shared.release?.mappings && shared.release.base === base) {
		for (const { id, property, source } of shared.release.mappings) {
			const node = findNode(id, [component]);
			if (!node?.props?.[property]) { throw new Error('组件的目标映射已失效，请核对主组件'); }
			node.props[property] = source;
		}
		base = await fingerprint(component);
		if (base !== history.at(-1)) { throw new Error('组件的目标映射与原版不一致'); }
	}
	if (history.at(-1) !== base) { history.push(base); }
	shared.release = { history, base };
	return { format: 'wiggly-component/1' as const, component };
}

/** A route and a data table may have the same ID. Create buttons and lists share one table reference. */
function referenceKey(property: typeof references[number], value: string) {
	return (property === 'data-page' ? '页面' : '数据表') + ' · ' + value;
}

/** A team package references existing tables and routes. It never creates or authorizes them. */
function destinations(app: Application, source: DesignerNode) {
	const routes = [
		...app.site!.pages.map(page => ({ id: page.meta.id, name: page.meta.name })),
		...app.pages.map(page => ({ id: tablePageId(page.tableId), name: page.title }))
	];
	const links = new Map<string, Reference>();
	visitPage(source, item => {
		for (const key of references) {
			const value = item.props?.[key];
			if (value === undefined) { continue; }
			if (typeof value !== 'string' || !value) { throw new Error('请检查组件的引用 · ' + item.title); }
			const link = referenceKey(key, value);
			links.set(link, { key: link, source: value, options: key === 'data-page' ? routes : app.tables });
		}
	});
	return [...links.values()];
}

/** Compare local properties only. Child structure follows the master except in independent slots. */
function properties(node: DesignerNode) {
	return JSON.stringify([node.title, node.props ?? {}, node.style ?? {}, node.breakpoints ?? {}, node.bindings ?? {}]);
}

/** Inventory changed layers and refuse upgrades that would discard an instance override. */
function changes(source: DesignerNode, incoming: DesignerNode, instances: ReturnType<typeof sharedComponents>['instances']) {
	const result: string[] = [];
	const nodes = new Map<string, DesignerNode>();
	visitPage(source, node => nodes.set(node.id, node));
	visitPage(incoming, node => {
		const old = nodes.get(node.id);
		if (!old) { result.push('新增 · ' + node.title); return; }
		if (old.componentName !== node.componentName) { throw new Error('组件类型发生冲突 · ' + node.title); }
		if (properties(old) !== properties(node) || old.slot !== node.slot ||
			JSON.stringify(old.children?.map(item => item.id)) !== JSON.stringify(node.children?.map(item => item.id))) {
			result.push('调整 · ' + node.title);
		}
		nodes.delete(node.id);
	});
	for (const node of nodes.values()) {
		for (const instance of instances) {
			const local = findNode(instanceId(instance.node.id, source, node), [instance.node]);
			if (local && properties(node) !== properties(local)) {
				throw new Error('更新会删除「' + instance.page.meta.name + '」中有本地修改的「' + node.title + '」，请先解除实例关联或恢复实例');
			}
		}
		result.push('移除 · ' + node.title);
	}
	return result;
}

/** Validate the original revision before allowing any project-specific link mapping. */
export async function inspectComponent(app: Application, input: unknown) {
	const { component } = parseValue(componentFile, input);
	const { id, name, release } = validateComponent(component);
	if (!release || release.mappings || release.history.at(-1) !== release.base || release.base !== await fingerprint(component)) {
		throw new Error('组件包版本与内容不符，请从主组件重新导出');
	}
	const { definitions, instances } = sharedComponents(app.site!.pages);
	for (const item of definitions.values()) {
		if (item.node.shared!.id !== id && item.node.shared!.name === name) {
			throw new Error('组件库已有同名组件 · ' + name);
		}
	}
	const current = definitions.get(id);
	const previous = current?.node.shared!.release;
	if (current) {
		if (!previous || current.node.id !== component.id ||
			previous.history.some((digest, index) => release.history[index] !== digest)) {
			throw new Error('组件版本来源冲突，不能覆盖现有主组件');
		}
		if (previous.history.length >= release.history.length) { throw new Error('当前已是这个版本'); }
		if (previous.base !== await fingerprint(current.node)) {
			throw new Error('本地主组件已修改，请先撤销修改或取消共享并保留独立副本');
		}
	}
	const affected = instances.filter(item => item.node.instanceOf === id);
	const links = destinations(app, component);
	const mapping = Object.fromEntries(links.map(link => [
		link.key, link.options.some(item => item.id === link.source) ? link.source : ''
	]));
	if (current && previous?.mappings) {
		for (const { id, property, source } of previous.mappings) {
			const key = referenceKey(property, source);
			const target = findNode(id, [current.node])?.props?.[property];
			if (Object.hasOwn(mapping, key) && typeof target === 'string') { mapping[key] = target; }
		}
	}
	return {
		app, component, current, links, mapping, affected, name, version: release.history.length,
		previous: previous?.history.length,
		changes: current ? changes(current.node, component, affected) : []
	};
}

export type ComponentReview = Awaited<ReturnType<typeof inspectComponent>>;

/** Preflight the same synchronized document as the workbench. Hand back a single edit for its undo stack. */
export async function prepareComponent(review: ComponentReview, page: PageSchema, target: Position, mapping: Record<string, string>) {
	const { app, current, links } = review;
	const component = structuredClone(review.component);
	const mappings: NonNullable<Release['mappings']> = [];
	for (const link of links) {
		if (!link.options.some(item => item.id === mapping[link.key])) { throw new Error('请选择目标' + link.key); }
	}
	visitPage(component, node => {
		for (const key of references) {
			const value = node.props?.[key];
			if (typeof value !== 'string') { continue; }
			const target = mapping[referenceKey(key, value)];
			if (target !== value) {
				mappings.push({ id: node.id, property: key, source: value });
				node.props![key] = target;
			}
		}
	});
	if (mappings.length) {
		component.shared!.release!.mappings = mappings;
		component.shared!.release!.base = await fingerprint(component);
	}
	const owner = current?.page ?? page;
	const next = current ? replaceComponent(owner, component) :
		applyPageOperations(owner, [{ type: 'insert', ...target, node: component }]);
	const site = app.site!;
	const candidate = { ...app, site: { ...site, pages: site.pages.map(item => item === owner ? next : item) } };
	validateApplication(syncShared(app, candidate));
	return candidate;
}
