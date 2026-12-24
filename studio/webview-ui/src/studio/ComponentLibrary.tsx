/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { NativeSelect } from '../components/ui/native-select';
import { useEffect, useState } from 'react';
import type { Application } from '../../../src/application';
import { inspectComponent, prepareComponent, releaseComponent, type ComponentReview } from '../../../src/componentLibrary';
import type { DesignerNode } from '../../../src/pageModel';
import { downloadJson } from '../download';
import { ActionButton, Dialog } from './controls';
import type { PageEditing } from './PagePalette';

/** Compute the release while reviewing it, keeping actual download and the history entry on the same user gesture. */
export function ExportComponent({ node, save, close }: {
	node: DesignerNode; save: (next: DesignerNode) => void; close: () => void;
}) {
	const [archive, setArchive] = useState<Awaited<ReturnType<typeof releaseComponent>>>();
	const [error, issue] = useState('');
	useEffect(() => {
		let active = true;
		releaseComponent(node).then(result => {
			if (active) { setArchive(result); }
		}, error => { if (active) { issue(error.message); } });
		return () => { active = false; };
	}, [node]);
	const version = archive?.component.shared!.release!.history.length;
	const changed = version !== node.shared!.release?.history.length;
	return <Dialog title="导出组件包" confirm="下载组件包" close={close} disabled={!archive} onConfirm={() => {
		downloadJson(node.shared!.name + '-v' + version + '.wiggly-component.json', archive);
		if (changed) { save(archive!.component); }
		close();
	}}>
		{error ? <p role="alert" className="issue">{error}</p> : <>
			<strong>{node.shared!.name} {version && ' · V' + version}</strong>
			<p>包含主组件的内容、样式、插槽和引用，不包含其他页面、数据记录或实例的局部修改。</p>
			<small>{changed ? '将把新版本记入当前设计。下载后请保存工程，方便后续升级。' : '内容未变，沿用当前版本。'}</small>
		</>}
	</Dialog>;
}

/** Mapping the imported references never grants access. An unresolved link keeps the proposal read-only. */
function ImportDialog({ editing, close }: { editing: PageEditing; close: () => void }) {
	const { app, page, container, update, locate } = editing;
	const [target] = useState(editing.point);
	const [review, inspect] = useState<ComponentReview>();
	const [mapping, map] = useState<Record<string, string>>({});
	const [proposal, propose] = useState<Application>();
	const [error, issue] = useState('');
	const [busy, pending] = useState(false);

	async function read(file: File) {
		pending(true);
		issue('');
		inspect(undefined);
		propose(undefined);
		try {
			const result = await inspectComponent(app, JSON.parse(await file.text()));
			if (editing.scope.owner && result.current?.node !== editing.scope.owner) {
				throw new Error('请选择当前主组件的新版组件包');
			}
			map(result.mapping);
			inspect(result);
		} catch (error) { issue(error instanceof SyntaxError ? '请选择有效的组件包文件' : error.message); }
		finally { pending(false); }
	}

	// Late completions from a previous selection must not enable confirmation of the wrong mapping.
	useEffect(() => {
		if (!review || review.links.some(link => !mapping[link.key])) { return; }
		let active = true;
		prepareComponent(review, page, target, mapping).then(next => {
			if (active) { propose(next); }
		}, error => { if (active) { issue(error.message); } });
		return () => { active = false; };
	}, [review, mapping, page, target]);

	const current = review?.current;
	const owner = current?.page ?? page;
	const stale = review && app !== review.app;
	return <Dialog title="导入组件包" close={close} confirm={current ? '更新主组件' : '插入主组件'}
		disabled={busy || !proposal || stale} onConfirm={() => {
			update(proposal!);
			locate(owner.meta.id, review!.component.id);
			close();
		}}>
		<label>团队组件包<Input type="file" accept=".json" disabled={busy} onChange={event => {
			const file = event.target.files?.[0];
			if (file) { void read(file); }
			event.target.value = '';
		}} /></label>
		{busy && <small role="status">正在核对版本和组件内容…</small>}
		{!review && !busy && <small>选中主组件，在右侧「导出组件包」即可分享。导入新版会先列出受影响的页面和实例。</small>}
		{review && <>
			<section className="component-review">
				<strong>{review.name} · {current && 'V' + review.previous + ' → '}V{review.version}</strong>
				{current ? <>
					<p>更新「{owner.meta.name}」的主组件，保留实例的局部修改和独立插槽。</p>
					<p>同步到 {review.affected.length} 个实例 {Array.from(new Set(review.affected.map(item => item.page.meta.name))).join('、')}</p>
					{review.changes.length > 0 && <details open>
						<summary>查看 {review.changes.length} 处图层变化</summary>
						{review.changes.map((change, index) => <div key={index}>{change}</div>)}
					</details>}
				</> : <p>插入「{page.meta.name}」的「{container.title}」中，随后可在其他页面搜索并插入实例。</p>}
			</section>
			{review.links.length > 0 && <small>请核对目标，数据表须有对应的字段标识。导入不会更改权限。</small>}
			{review.links.map(link => <label key={link.key}>{link.key}
				<NativeSelect value={mapping[link.key]} required onChange={event => {
					issue('');
					propose(undefined);
					map({ ...mapping, [link.key]: event.target.value });
				}}>
					<option value="">{link.options.length ? '选择当前工程的目标' : '请先在当前工程添加数据表'}</option>
					{link.options.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
				</NativeSelect>
			</label>)}
		</>}
		{(stale || error) && <p role="alert" className="issue">{stale ? '设计已改变，请重新选择组件包' : error}</p>}
	</Dialog>;
}

/** Import a new master at the palette's insertion point or upgrade the existing one in place. */
export function ImportComponent({ editing }: { editing: PageEditing }) {
	const [open, show] = useState(false);
	return <>
		{editing.scope.owner ? <Button variant="tool" size="tool" type="button" onClick={() => show(true)}>更新组件</Button> :
			<ActionButton icon="package" title="导入组件包" onClick={() => show(true)} />}
		{open && <ImportDialog editing={editing} close={() => show(false)} />}
	</>;
}
