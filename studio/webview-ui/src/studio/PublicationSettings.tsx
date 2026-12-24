/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Checkbox } from '../components/ui/checkbox';
import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import { tablePageId, validateApplication, type Table } from '../../../src/application';
import { participants } from '../../../src/workflow';
import { ActionButton, Dialog, type Editor } from './controls';

/** Configure the editorial split without silently granting read access or widening a member's scope. */
export function PublicationSettings({ app, table, update, onAccess }: Pick<Editor, 'app' | 'update'> & {
	table: Table; onAccess: () => void;
}) {
	const [open, show] = useState(false);
	const pageId = tablePageId(table.id);
	const roles = participants(app, pageId).filter(role => role.grants.some(grant => grant.pageId === pageId && grant.actions.includes('open')));
	const name = (id: string) => roles.find(role => role.id === id)!.name;
	const [author, setAuthor] = useState(table.publication?.authorRoleId ?? '');
	const [first, setFirst] = useState(table.publication?.firstReviewerRoleId ?? '');
	const [reviewer, setReviewer] = useState(table.publication?.reviewerRoleId ?? '');
	const [remove, setRemove] = useState(false);
	const policy = table.publication;
	const start = () => {
		setAuthor(policy?.authorRoleId ?? '');
		setFirst(policy?.firstReviewerRoleId ?? '');
		setReviewer(policy?.reviewerRoleId ?? '');
		setRemove(false);
		show(true);
	};
	function save() {
		const next = structuredClone(app);
		const target = next.tables.find(item => item.id === table.id)!;
		if (remove) { delete target.publication; }
		else { target.publication = { authorRoleId: author, reviewerRoleId: reviewer, ...(first && { firstReviewerRoleId: first }) }; }
		update(validateApplication(next));
		show(false);
	}
	return <section className="publication-settings stack">
		<div className="row">
			<h3 className="grow">内容发布</h3>
			{roles.length >= 2 && <ActionButton icon="edit" onClick={start}>{policy ? '编辑发布规则' : '设置内容发布'}</ActionButton>}
		</div>
		{policy ? <>
			<div className="release-route">
				<div><small>草稿与修订</small><strong>{name(policy.authorRoleId)}</strong></div>
				{policy.firstReviewerRoleId && <><span>→</span><div><small>初审</small><strong>{name(policy.firstReviewerRoleId)}</strong></div></>}
				<span>→</span><div><small>审核与退回</small><strong>{name(policy.reviewerRoleId)}</strong></div>
				<span>→</span><div><small>读者可见</small><strong>即时或定时发布</strong></div>
			</div>
			<p>在「{app.pages.find(page => page.tableId === table.id)!.title}」打开「版本与发布」办理。修订期间读者继续查看已发布版本。</p>
			<ActionButton icon="shield" variant="ghost" onClick={onAccess}>管理角色权限</ActionButton>
		</> : <p>用于文章、公告等需要保留已发布版本的内容。请先为编辑和审核角色开放本表管理页。</p>}
		{open && <Dialog title="内容发布" close={() => show(false)} confirm={remove ? '移除发布规则' : '保存发布规则'}
			danger={remove} disabled={!remove && (!author || !reviewer)} onConfirm={save}>
			{!remove && <>
				<label>编辑角色<NativeSelect aria-label="编辑角色" value={author} onChange={event => setAuthor(event.target.value)}>
					<option value="">选择能新增和编辑本人记录的角色</option>
					{roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
				</NativeSelect></label>
				<label>初审角色<NativeSelect aria-label="初审角色" value={first} onChange={event => setFirst(event.target.value)}>
					<option value="">无需初审，直接送审</option>
					{roles.map(role => <option key={role.id} value={role.id} disabled={role.id === author || role.id === reviewer}>{role.name}</option>)}
				</NativeSelect></label>
				<label>审核角色<NativeSelect aria-label="审核角色" value={reviewer} onChange={event => setReviewer(event.target.value)}>
					<option value="">选择能查看他人记录的角色</option>
					{roles.map(role => <option key={role.id} value={role.id} disabled={role.id === author}>{role.name}</option>)}
				</NativeSelect></label>
				<p>两种角色都需能查看完整内容。只有编辑可新增和修改，数据范围须为本人。其他读者仅能看到审核生效的版本。</p>
			</>}
			{policy && <label><Checkbox checked={remove} onCheckedChange={isChecked => setRemove(isChecked)} />移除内容发布规则</label>}
			<small>已有数据时，启用或移除发布规则需要迁移稿件，系统会阻止直接覆盖。</small>
		</Dialog>}
	</section>;
}
