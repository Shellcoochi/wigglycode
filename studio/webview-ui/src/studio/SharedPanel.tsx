/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { visitPage } from '../../../src/application';
import { findNode, findParentNodeId, type DesignerNode, type PageSchema } from '../../../src/pageModel';
import { includesShared, independent, instantiate } from '../../../src/sharedComponents';
import { Input } from '../components/ui/input';
import { generateNodeId } from '../components/web-designer/utils/tools';
import { ActionButton, Dialog, Icon } from './controls';
import type { PageEditing } from './PagePalette';

/** Replace a complete subtree, including keys removed by a reset. Keep IDs so selection survives undo. */
function replace(page: PageSchema, item: DesignerNode) {
	const next = structuredClone(page);
	const parent = findParentNodeId(next.components, item.id)!;
	const children = findNode(parent, next.components)!.children!;
	children[children.findIndex(child => child.id === item.id)] = item;
	next.meta.updatedAt = new Date().toISOString();
	return next;
}

/** Editing a shared component changes the document once, even when it spans several pages. */
export function SharedPanel({ editing }: { editing: PageEditing }) {
	const { page, app, site, shared, scope, card, commit, update, locate, select } = editing;
	const node = editing.node!;
	const { owner, slot } = scope;
	const [dialog, show] = useState<'name' | 'slot' | 'restore' | 'reset' | 'remove'>();
	const [name, rename] = useState('');
	const close = () => show(undefined);
	const change = (next: DesignerNode) => commit(replace(page, next));

	/** Slot labels are unique inside one definition. Component names appear in one global palette. */
	function assignName() {
		const value = name.trim();
		if (dialog === 'slot') {
			visitPage(owner!, item => {
				if (item.slot === value) { throw new Error('该组件已有同名插槽'); }
			});
			change({ ...node, slot: value });
		} else {
			for (const item of shared.definitions.values()) {
				if (item.node.shared!.name === value) { throw new Error('组件库已有同名组件'); }
			}
			change({ ...node, shared: { name: value, id: generateNodeId() } });
		}
		close();
	}
	const naming = (dialog === 'name' || dialog === 'slot') &&
		<Dialog title={dialog === 'slot' ? '设为插槽' : '创建共享组件'} confirm="确认创建" disabled={!name.trim()} close={close} onConfirm={assignName}>
			<label>{dialog === 'slot' ? '插槽名称' : '组件名称'}<Input required autoFocus value={name} onChange={event => rename(event.target.value)} /></label>
			<small>{dialog === 'slot' ? '每个实例都可以单独替换这个容器里的内容。' : '这里将成为主组件。可在其他页面从组件库插入实例。'}</small>
		</Dialog>;
	if (!owner) {
		if (card && card !== node || includesShared(node)) { return null; }
		return <>
			<ActionButton icon="symbol-class" onClick={() => show('name')}>创建共享组件</ActionButton>
			{naming}
		</>;
	}

	if (owner.shared) {
		const key = owner.shared.id;
		const instances = shared.instances.filter(item => item.node.instanceOf === key);
		const linked = instances.map(item => item.page.meta.name);
		let containsSlot = false;
		visitPage(node, item => { if (item.slot) { containsSlot = true; } });

		/** Preserve every page's local content when removing the definition from the library. */
		function stopSharing() {
			const pages = site.pages.map(item => {
				let next = item === page ? replace(item, independent(owner!)) : item;
				for (const instance of instances) {
					if (instance.page === item) { next = replace(next, independent(instance.node)); }
				}
				return next;
			});
			update({ ...app, site: { ...site, pages } });
			close();
		}
		return <div className="shared-panel">
			<strong><Icon name="symbol-class" />主组件 · {owner.shared.name}</strong>
			{instances.length ? <>
				<small>将同步到 {instances.length} 个实例 · {[...new Set(linked)].join('、')}</small>
				<div className="instance-list">{instances.map(({ page, node }, index) =>
					<button key={page.meta.id + '/' + node.id} onClick={() => locate(page.meta.id, node.id)}>
						{page.meta.name} · 实例 {index + 1}
					</button>)}</div>
			</> : <small>从其他页面的组件库插入实例</small>}
			{node === owner && <button onClick={() => show('remove')}>取消共享</button>}
			{node.slot && <>
				<small>插槽 · {node.slot}</small>
				{!editing.removalIssue && <button onClick={() => change({ ...node, slot: undefined })}>移除插槽</button>}
			</>}
			{node !== owner && node.isContainer && !node.props?.['data-collection'] && !slot && !containsSlot &&
				<button onClick={() => show('slot')}>设为插槽</button>}
			{naming}
			{dialog === 'remove' && <Dialog title="取消共享" close={close} confirm="转为独立副本" onConfirm={stopSharing}>
				主组件和 {instances.length} 个实例将分别保留当前内容，之后可独立编辑。
			</Dialog>}
		</div>;
	}

	const main = shared.definitions.get(owner.instanceOf!)!;
	const reset = () => instantiate(main.node, owner.id);
	return <div className="shared-panel">
		<strong><Icon name="symbol-class" />实例 · {main.node.shared!.name}</strong>
		<small>{slot?.customSlot ? '独立插槽 · ' + slot.slot : '本地修改仅影响此实例，结构跟随主组件。'}</small>
		<div className="instance-actions">
			<button onClick={() => locate(main.page.meta.id, main.node.id)}>编辑主组件</button>
			<button onClick={() => show('reset')}>恢复实例</button>
			<button onClick={() => change(independent(owner))}>解除关联</button>
		</div>
		{slot === node && (slot.customSlot ? <button onClick={() => show('restore')}>恢复插槽</button>
			: <button onClick={() => change({ ...node, customSlot: true })}>独立编辑插槽</button>)}
		{slot && slot !== node && <button onClick={() => select(slot.id)}>选择插槽 · {slot.slot}</button>}
		{dialog === 'restore' && <Dialog title="恢复插槽" confirm="恢复默认内容" danger close={close} onConfirm={() => {
			const original = findNode(node.id, [reset()])!;
			change({ ...node, children: original.children, customSlot: undefined });
			close();
		}}>将用主组件的内容替换插槽「{node.slot}」中的独立内容。</Dialog>}
		{dialog === 'reset' && <Dialog title="恢复实例" confirm="恢复全部属性" danger close={close} onConfirm={() => {
			change(reset());
			select(owner.id);
			close();
		}}>将清除当前实例的所有局部修改和独立插槽内容，重新跟随主组件。</Dialog>}
	</div>;
}
