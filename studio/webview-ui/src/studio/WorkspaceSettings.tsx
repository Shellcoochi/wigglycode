/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog } from './controls';
import { restore, snapshot, type CanvasLayout } from './workbenchLayout';

/** Work on a list of named snapshots, only applying changes on explicit actions. */
export function WorkspaceSettings({ layout, apply, close, error }: {
	layout: CanvasLayout; apply: (layout: CanvasLayout) => void; close: () => void; error?: string;
}) {
	const [name, rename] = useState('');
	const presets = layout.presets ?? [];
	const [deleting, confirm] = useState<string>();
	function save() {
		const title = name.trim();
		if (!title) { throw new Error('请输入布局名称'); }
		if (presets.some(item => item.name === title)) { throw new Error('名称已存在，请换一个名称或更新原布局'); }
		apply({ ...layout, presets: [...presets, { name: title, data: snapshot(layout) }] });
		close();
	}
	return <Dialog title="工作区布局" confirm="保存为新布局" close={close} onConfirm={save} cancel="关闭">
		<small>{error ?? '当前布局、图层锁定和参考线自动保存在本机。切换布局保留当前工程的锁定和参考线。'}</small>
		<div className="preset-list">
			<div><strong>默认布局</strong><ActionButton icon="restore-dialog" variant="ghost" onClick={() => { apply(restore(layout, {})); close(); }}>恢复默认</ActionButton></div>
			{presets.map(item => <div key={item.name}>
				<strong>{item.name}</strong>
				{deleting === item.name ? <>
					<ActionButton icon="trash" variant="destructive" onClick={() => {
						apply({ ...layout, presets: presets.filter(value => value !== item) });
						confirm(undefined);
					}}>确认删除</ActionButton>
					<ActionButton icon="close" variant="ghost" title="保留布局" onClick={() => confirm(undefined)} />
				</> : <>
					<ActionButton icon="layout" variant="ghost" onClick={() => { apply(restore(layout, item.data)); close(); }}>应用</ActionButton>
					<ActionButton icon="save" variant="ghost" title={'用当前布局更新 · ' + item.name} onClick={() => {
						apply({ ...layout, presets: presets.map(value => value === item ? { ...item, data: snapshot(layout) } : value) });
						close();
					}} />
					<ActionButton icon="trash" variant="ghost" title={'删除布局 · ' + item.name} onClick={() => confirm(item.name)} />
				</>}
			</div>)}
		</div>
		<label>布局名称<Input placeholder="例如 视觉设计" maxLength={48} value={name} onChange={event => rename(event.target.value)} /></label>
	</Dialog>;
}
