/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tablePageId, type Application } from '../../../src/application';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Dialog, DialogContent, DialogTitle } from '../components/ui/dialog';
import { ActionButton, Icon } from './controls';

export const tabs = {
	pages: { label: '页面设计', icon: 'layout' }, data: { label: '数据模型', icon: 'database' },
	flow: { label: '流程', icon: 'layers' }, rules: { label: '规则', icon: 'server' },
	access: { label: '权限', icon: 'shield-compact' }
};
export type Tab = keyof typeof tabs | 'publish';
export interface Resource { key: string; tab: Tab; id: string; label: string; icon: string; group: string }

/** Keep stable identifiers in the tab bar. Resolve labels from the current revision after rename, deletion or undo. */
function resources(app: Application) {
	const result: Resource[] = [];
	function add(tab: Tab, id: string, label: string, icon: string, group: string) {
		result.push({ key: tab + '/' + id, tab, id, label, icon, group });
	}
	for (const { meta } of app.site?.pages ?? []) { add('pages', meta.id, meta.name, 'browser', meta.menuGroup || '网站页面'); }
	for (const page of app.pages) { add('pages', tablePageId(page.tableId), page.title, 'table', '管理页'); }
	if (!result.length) { add('pages', '', '开始设计', 'layout', '页面设计'); }
	for (const table of app.tables) { add('data', table.id, table.name, 'database', '数据模型'); }
	if (!app.tables.length) { add('data', '', '新建数据模型', 'database', '数据模型'); }
	for (const tab of ['flow', 'rules', 'access'] as const) {
		if (tab === 'access' || app.tables.length) { add(tab, '', tabs[tab].label, tabs[tab].icon, '工程'); }
	}
	return result;
}

interface EditorProps {
	app: Application;
	tab: Tab;
	route: string;
	table?: string;
	open: (resource: Resource) => void;
	finding: boolean;
	dismiss: () => void;
}

export function Editors({ app, tab, route, table, open, finding, dismiss }: EditorProps) {
	const all = useMemo(() => resources(app), [app]);
	const available = new Map(all.map(entry => [entry.key, entry]));
	const active = available.get(tab + '/' + (tab === 'pages' ? route : tab === 'data' ? table : '')) ?? all.find(item => item.tab === tab);
	const [keys, setKeys] = useState<string[]>([]);
	const bar = useRef<HTMLDivElement>(null);
	const opened = keys.filter(key => available.has(key));
	if (active && !opened.includes(active.key)) { opened.push(active.key); }
	useLayoutEffect(() => {
		if (opened.length !== keys.length || keys.some((key, index) => key !== opened[index])) { setKeys(opened); }
		const selected = bar.current?.querySelector<HTMLElement>('.editor-item[data-active=true]');
		if (selected) { selected.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }
	}, [active?.key, all]);
	function close(key: string) {
		const next = opened.filter(item => item !== key);
		if (key === active?.key) { open(available.get(next[Math.min(opened.indexOf(key), next.length - 1)])!); }
		setKeys(next);
	}
	return <>
		<div className="editor-strip" aria-label="已打开的编辑器" ref={bar}
			onWheel={event => {
				// A plain vertical wheel navigates overflowing tabs. Trackpad horizontal gestures remain native.
				if (!event.deltaX && !event.ctrlKey && !event.shiftKey) { event.currentTarget.scrollLeft += event.deltaY; }
			}}>
			{opened.map(key => {
				const resource = available.get(key)!;
				return <div key={key} className="editor-item" data-active={key === active?.key}
					onAuxClick={event => { if (event.button === 1 && opened.length > 1) { close(key); } }}>
					<Button type="button" size="tool" variant="tool" className="editor-switch"
						aria-label={'切换到' + resource.group + ' · ' + resource.label} aria-current={key === active?.key ? 'page' : undefined}
						onClick={() => open(resource)}><Icon name={resource.icon} /><span>{resource.label}</span>
						{opened.some(other => other !== key && available.get(other)!.label === resource.label) && <small>{resource.group}</small>}
					</Button>
					{opened.length > 1 && <ActionButton variant="ghost" title={'关闭' + resource.group + ' · ' + resource.label} icon="close" onClick={() => close(key)} />}
				</div>;
			})}
		</div>
		{finding && <ResourceFinder items={all} dismiss={dismiss} open={item => { open(item); dismiss(); }} />}
	</>;
}

/** Search all resources without changing the current module until the user confirms a match. */
function ResourceFinder({ items, open, dismiss }: { items: Resource[]; open: (item: Resource) => void; dismiss: () => void }) {
	const [query, filter] = useState('');
	const [index, select] = useState(0);
	const matches = items.filter(item => [item.group, item.label, item.id].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
	const current = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => { current.current?.scrollIntoView({ block: 'nearest' }); }, [index, query]);
	return <Dialog open onOpenChange={value => { if (!value) { dismiss(); } }}>
		<DialogContent className="resource-finder" aria-describedby={undefined}>
			<header className="row"><DialogTitle>快速打开</DialogTitle><span className="grow" />
				<small>{matches.length} 项</small><ActionButton title="关闭" icon="close" variant="ghost" onClick={dismiss} />
			</header>
			<Input aria-label="查找工程资源" placeholder="搜索页面、数据表或工作区" value={query} onChange={event => { filter(event.target.value); select(0); }}
				onKeyDown={event => {
					if (event.nativeEvent.isComposing || !matches.length) { return; }
					if (event.key === 'Enter') { open(matches[index]); }
					if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
						event.preventDefault();
						select((index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
					}
				}} />
			<div className="resource-list">
				{matches.map((item, i) => <Button type="button" key={item.key} ref={index === i ? current : undefined}
					variant="ghost" size="sm" aria-current={index === i ? 'true' : undefined} onClick={() => open(item)}>
					<Icon name={item.icon} /><span>{item.label}</span><small>{item.group}</small>
				</Button>)}
				{!matches.length && <p>没有匹配的工程资源</p>}
			</div>
			<footer className="finder-keys"><kbd>↑ ↓</kbd> 选择 <kbd>Enter</kbd> 打开 <kbd>Esc</kbd> 取消</footer>
		</DialogContent>
	</Dialog>;
}
