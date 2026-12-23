/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { AppPage, Table } from './application';
import type { DesignerNode, PageSchema } from './pageModel';
import { buttonActions, group, recordFormButton, sitePage, text } from './site';

/** A list owns one set of search inputs and one paged result. Actions can appear in several locations. */
const parts = {
	filters: { title: '筛选条件', component: 'Text' },
	table: { title: '数据列表', component: 'Text' },
	query: { title: '查询', component: 'Button', variant: 'secondary' },
	reset: { title: '清除筛选', component: 'Button', variant: 'ghost' },
	refresh: { title: '刷新列表', component: 'Button', variant: 'ghost' }
} as const;

export type RecordPart = keyof typeof parts;

/** Palette insertion clones the node. The initial layout keeps the same IDs until the first edit. */
export function recordPart(part: RecordPart): DesignerNode {
	const item = parts[part];
	return {
		id: part, title: item.title, componentName: item.component,
		props: {
			'data-record-part': part,
			...(item.component === 'Button' && { children: item.title, variant: item.variant })
		}
	};
}

/** The route supplies query state. A repeated card cannot own this state or redirect a list action. */
export function validateRecordPart(node: DesignerNode, seen?: Set<RecordPart>) {
	const part = node.props?.['data-record-part'];
	if (part === undefined) { return; }
	if (!seen) { throw new Error('列表组件只能放在管理页面的普通容器内 · ' + node.title); }
	if (typeof part !== 'string' || !Object.hasOwn(parts, part)) {
		throw new Error('未知列表组件 · ' + node.title);
	}
	const key = part as RecordPart;
	const item = parts[key];
	if (node.componentName !== item.component || buttonActions.some(action => node.props?.[action] !== undefined)) {
		throw new Error('列表组件的类型或操作不匹配 · ' + node.title);
	}
	if (item.component === 'Text') {
		if (seen.has(key)) { throw new Error('每个管理页面只能放置一个' + item.title); }
		seen.add(key);
	}
}

/** Untouched routes derive their tree from the current table. Once edited the stored composition
 * is authoritative, including an empty canvas and any user-defined replacements for the defaults. */
export function recordLayout(page: AppPage, table: Table): PageSchema {
	if (page.layout) { return page.layout; }
	const title = text('title', '页面标题', page.title, {
		width: 'auto', lineHeight: 1.4, color: '#1b2b34', fontWeight: 650, fontSize: 26, letterSpacing: '-.02em'
	}, 'h1');
	title.breakpoints = { mobile: { fontSize: 22 } };
	const create = recordFormButton(table, 'create');
	create.style = { ...create.style, height: 40, paddingInline: 18, borderRadius: 9 };
	const heading = group('heading', '标题栏', [title, create], {
		justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap'
	}, true);
	heading.props!.className = 'page-heading';
	const toolbar = group('toolbar', '工具栏', [
		recordPart('filters'), recordPart('query'), recordPart('reset'), recordPart('refresh')
	], { gap: 10, alignItems: 'center', flexWrap: 'wrap' }, true);
	toolbar.props!.className = 'toolbar';
	const records = group('records', '列表容器', [toolbar, recordPart('table')], { gap: 0 });
	records.props!.className = 'records';
	const layout = sitePage('records_' + table.id, page.title, [heading, records]);
	layout.components[0].style!.gap = 24;
	return layout;
}
