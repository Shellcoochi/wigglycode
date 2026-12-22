/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import type { Access, AccessAction, Grant, Organization, Role } from '../../../src/access';
import { tablePageId, type Application } from '../../../src/application';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, type Editor } from './controls';
import './access.css';

const tabs = { roles: '角色权限', organizations: '组织管理', members: '成员令牌' } as const;
const labels = { view: '查看', create: '新增', update: '编辑', disable: '停用', order: '下单', manageOrders: '查看全部订单' } as const;
const actions = Object.keys(labels) as AccessAction[];
const orderAction = (action: AccessAction) => action === 'order' || action === 'manageOrders';
type Entity = 'roles' | 'organizations';
type Change = { kind: 'disable' } | { kind: 'add'; entity: Entity } | { kind: 'rename' | 'remove'; entity: Entity; item: Role | Organization };

/** Never reuse deleted role or organization IDs. A deployment may still contain members bound to them. */
function initialAccess(): Access {
	const id = crypto.randomUUID();
	return {
		roles: [{ id, name: '访客', grants: [] }],
		organizations: [{ id: crypto.randomUUID(), name: '默认组织', roleIds: [id] }]
	};
}

function ChangeDialog({ change, close, confirm }: { change: Change; close: () => void; confirm: (name: string) => void }) {
	const [name, setName] = useState(change.kind === 'rename' ? change.item.name : '');
	if (change.kind === 'disable') {
		return <Dialog title="关闭访问控制？" confirm="关闭并移除配置" danger close={close} onConfirm={() => confirm('')}>
			<p>将移除当前设计中的角色及组织。发布后，能连接到应用的用户无需令牌即可访问所有页面与业务接口。</p>
		</Dialog>;
	}
	const label = change.entity === 'roles' ? '角色' : '组织';
	if (change.kind === 'remove') {
		return <Dialog title={'删除' + label + '「' + change.item.name + '」？'} confirm="删除" danger close={close} onConfirm={() => confirm('')}>
			<p>{change.entity === 'roles' && '所有组织将移除此角色。'}发布后，已分配该{label}的成员需要重新分配令牌。</p>
		</Dialog>;
	}
	return <Dialog title={(change.kind === 'add' ? '新增' : '重命名') + label} confirm="确定" close={close}
		disabled={!name.trim()} onConfirm={() => confirm(name.trim())}>
		<label>{label}名称<Input autoFocus required value={name} onChange={event => setName(event.target.value)} /></label>
	</Dialog>;
}

/** Read permissions are explicit prerequisites. Removing read also removes writes to the same page. */
function Grants({ app, role, save }: { app: Application; role: Role; save: (grants: Grant[]) => void }) {
	const hasCatalog = app.tables.some(table => table.catalog);
	const columns = hasCatalog ? actions : actions.filter(action => !orderAction(action));
	const pages = [
		...(app.site?.pages.map(page => ({ id: page.meta.id, title: page.meta.name, table: undefined })) ?? []),
		...app.pages.map(page => ({
			id: tablePageId(page.tableId), title: page.title, table: app.tables.find(table => table.id === page.tableId)
		}))
	];
	if (!pages.length) { return <p>先在页面设计中添加页面，再分配操作权限。</p>; }

	function toggle(pageId: string, enabled: AccessAction[], action: AccessAction, checked: boolean) {
		const rest = role.grants.filter(grant => grant.pageId !== pageId);
		if (action === 'view' && !checked) { save(rest); return; }
		save([...rest, { pageId, actions: checked ? [...enabled, action] : enabled.filter(value => value !== action) }]);
	}
	const grantAllViews = () => save(pages.map(page =>
		role.grants.find(grant => grant.pageId === page.id) ?? { pageId: page.id, actions: ['view'] }
	));
	return <>
		<div className="row">
			<small className="grow">{role.id === app.access!.publicRoleId
				? '未登录访客正在使用此角色。若要分配写入权限，请先为访客选择其他角色或要求登录。'
				: '先授权查看，才能分配写入权限。取消查看会同时移除该页的写入权限。'}</small>
			<ActionButton variant="ghost" icon="check-all" disabled={role.grants.length === pages.length} onClick={grantAllViews}>允许查看全部</ActionButton>
		</div>
		<div className="access-matrix">
			<table aria-label={role.name + '的页面权限'}>
				<thead><tr><th scope="col">页面</th>{columns.map(action => <th scope="col" key={action}>{labels[action]}</th>)}</tr></thead>
				<tbody>{pages.map(page => {
					const enabled = role.grants.find(grant => grant.pageId === page.id)?.actions ?? [];
					return <tr key={page.id}>
						<th scope="row"><span>{page.title}</span><small>{page.table?.catalog ? '商品表' : page.table ? '业务页' : '网页'}</small></th>
						{columns.map(action => {
							const supported = action === 'view' || page.table && (action !== 'disable' || page.table.activeFieldId)
								&& (!orderAction(action) || page.table.catalog);
							const disabled = action !== 'view' && !enabled.includes('view');
							return <td key={action}>{supported
								? <input type="checkbox" aria-label={page.title + ' · ' + labels[action]} disabled={disabled}
									checked={enabled.includes(action)} onChange={event => toggle(page.id, enabled, action, event.target.checked)} />
								: <span aria-label="不适用">—</span>}</td>;
						})}
					</tr>;
				})}</tbody>
			</table>
		</div>
		{hasCatalog && <small>下单和查看全部订单是两项独立权限。管理商品需另行授予新增、编辑或停用权限。</small>}
	</>;
}

function Command({ label, command }: { label: string; command: string }) {
	const [result, setResult] = useState('');
	return <div className="access-command">
		<div className="row"><strong className="grow">{label}</strong>
			<ActionButton variant="ghost" icon="copy" onClick={async () => {
				try {
					await navigator.clipboard.writeText(command);
					setResult('已复制');
				} catch {
					setResult('无法写入剪贴板，请选中命令复制');
				}
			}}>复制命令</ActionButton>
		</div>
		<code>{command}</code>
		{result && <small role="status">{result}</small>}
	</div>;
}

/** Commands stay in the editor. Credentials are issued and revoked by the target runtime only. */
function Members({ access, organization, role, select }: {
	access: Access;
	organization?: Organization;
	role?: Role;
	select: (entity: Entity, id: string) => void;
}) {
	const [member, setMember] = useState('');
	const allowed = access.roles.filter(item => organization?.roleIds.includes(item.id));
	const assigned = allowed.find(item => item.id === role?.id);
	const valid = /^[\p{L}\p{N}_-]+$/u.test(member);
	const cli = 'node --env-file-if-exists=.env server.mjs ';
	const issue = assigned && organization && valid ? cli + '--member ' + member + ' ' + organization.id + ' ' + assigned.id : '';
	const revoke = cli + '--revoke ' + member;
	return <section className="box stack">
		<h3>生成成员管理命令</h3>
		<p>先发布当前权限配置。在目标应用目录中执行命令，确保 DATA_DIR 指向对应的部署数据库。请妥善保管终端返回的令牌。</p>
		<div className="access-fields">
			<label>成员名<Input value={member} placeholder="输入成员名" onChange={event => setMember(event.target.value)} /></label>
			<label>所属组织<select value={organization?.id ?? ''} onChange={event => select('organizations', event.target.value)}>
				{access.organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</select></label>
			<label>分配角色<select disabled={!allowed.length} value={assigned?.id ?? ''} onChange={event => select('roles', event.target.value)}>
				<option value="" disabled>请选择角色</option>
				{allowed.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</select></label>
		</div>
		{member && !valid && <p className="error" role="alert">成员名只能包含文字、数字、短横线和下划线。</p>}
		{!allowed.length && <small>请在「组织管理」中为组织添加可分配的角色。</small>}
		{assigned && !assigned.grants.length && <small>所选角色尚无可查看的页面。</small>}
		{issue && <Command key={issue} label="创建或替换成员令牌" command={issue} />}
		{valid && <Command key={revoke} label="撤销该成员的令牌" command={revoke} />}
	</section>;
}

export function AccessPanel({ app, update }: Pick<Editor, 'app' | 'update'>) {
	const [tab, setTab] = useState<keyof typeof tabs>('roles');
	const [roleId, setRole] = useState<string>();
	const [orgId, setOrg] = useState<string>();
	const [change, setChange] = useState<Change>();
	const [error, setError] = useState('');
	const access = app.access;
	if (!access) {
		return <section className="access-panel access-start stack">
			<Icon name="shield" />
			<h2>谁可以访问这个应用？</h2>
			<p>当前应用可公开访问。启用后，可为每个角色分配页面和操作权限，并在组织中选择可分配的角色。也可以指定一个只读角色，开放部分页面给未登录访客。</p>
			<ActionButton icon="lock" variant="default" onClick={() => update({ ...app, access: initialAccess() })}>启用访问控制</ActionButton>
			<small>初始角色没有页面权限。保存并发布后，设置才会应用到部署环境。</small>
		</section>;
	}
	const { roles, organizations } = access;
	const role = roles.find(item => item.id === roleId) ?? roles[0];
	const organization = organizations.find(item => item.id === orgId) ?? organizations[0];
	const current = tab === 'roles' ? role : organization;
	const label = tab === 'roles' ? '角色' : '组织';
	const select = (entity: Entity, id: string) => {
		setError('');
		if (entity === 'roles') { setRole(id); } else { setOrg(id); }
	};
	// Validation errors from a dependent page belong next to the matrix, not in the status bar.
	function commit(next: Access) {
		try {
			update({ ...app, access: next });
			setError('');
		} catch (err) {
			setError(err.message);
		}
	}
	function confirm(action: Change, name: string) {
		const next = structuredClone(app);
		const policy = next.access!;
		if (action.kind === 'disable') {
			delete next.access;
		} else {
			const { entity } = action;
			if (action.kind === 'add') {
				const id = crypto.randomUUID();
				if (entity === 'roles') { policy.roles.push({ id, name, grants: [] }); }
				else { policy.organizations.push({ id, name, roleIds: [] }); }
				select(entity, id);
			} else if (action.kind === 'rename') {
				policy[entity].find(value => value.id === action.item.id)!.name = name;
			} else if (entity === 'roles') {
				policy.roles = policy.roles.filter(value => value.id !== action.item.id);
				if (policy.publicRoleId === action.item.id) { delete policy.publicRoleId; }
				for (const org of policy.organizations) { org.roleIds = org.roleIds.filter(id => id !== action.item.id); }
			} else {
				policy.organizations = policy.organizations.filter(value => value.id !== action.item.id);
			}
		}
		update(next);
		setError('');
		setChange(undefined);
	}
	return <section className="access-panel stack">
		<div className="row">
			<h2 className="grow">访问控制</h2>
			<ActionButton icon="unlock" variant="ghost" onClick={() => setChange({ kind: 'disable' })}>关闭访问控制</ActionButton>
		</div>
		<div className="row access-tabs">
			{(Object.keys(tabs) as (keyof typeof tabs)[]).map(id => <button key={id} aria-pressed={tab === id}
				onClick={() => { setTab(id); setError(''); }}>{tabs[id]}</button>)}
		</div>
		{tab === 'roles' && <div className="row access-guest">
			<label>未登录访客<select value={access.publicRoleId ?? ''} onChange={event => {
				const next = { ...access };
				if (event.target.value) { next.publicRoleId = event.target.value; }
				else { delete next.publicRoleId; }
				commit(next);
			}}>
				<option value="">要求登录</option>
				{roles.map(item => <option key={item.id} value={item.id}
					disabled={item.grants.some(grant => grant.actions.some(action => action !== 'view'))}>{item.name}</option>)}
			</select></label>
			<small className="grow">只能选择只读角色。授权查看业务页会公开整张表及详情中的所有字段。</small>
		</div>}
		{tab === 'members' ? <Members access={access} organization={organization} role={role} select={select} /> :
			<div className="access-layout">
				<div className="access-list">
					{access[tab].map(item => <button key={item.id} aria-pressed={current === item} onClick={() => select(tab, item.id)}>
						<Icon name={tab === 'roles' ? 'person' : 'organization'} />{item.name}
					</button>)}
					<ActionButton icon="add" variant="ghost" onClick={() => setChange({ kind: 'add', entity: tab })}>新增{label}</ActionButton>
				</div>
				<div className="stack access-detail">
					{current ? <>
						<div className="row">
							<h3 className="grow">{current.name}</h3>
							<ActionButton icon="edit" variant="ghost" title={'重命名' + label} onClick={() => setChange({ kind: 'rename', entity: tab, item: current })} />
							<ActionButton icon="trash" variant="ghost" title={'删除' + label} onClick={() => setChange({ kind: 'remove', entity: tab, item: current })} />
						</div>
						{error && <p className="error" role="alert">{error}</p>}
						{tab === 'roles'
							? <Grants app={app} role={role} save={grants => commit({ ...access, roles: roles.map(item => item === role ? { ...item, grants } : item) })} />
							: <>
								<p>勾选此组织可分配的角色。每个成员使用一个角色。组织之间共享业务数据。</p>
								{!roles.length && <small>请先在「角色权限」中新增角色。</small>}
								{roles.map(item => <label key={item.id}>
									<input type="checkbox" checked={organization.roleIds.includes(item.id)} onChange={event => {
										const roleIds = event.target.checked ? [...organization.roleIds, item.id] : organization.roleIds.filter(id => id !== item.id);
										commit({ ...access, organizations: organizations.map(org => org === organization ? { ...org, roleIds } : org) });
									}} />{item.name}
								</label>)}
							</>}
					</> : <p>请先新增{label}。</p>}
				</div>
			</div>}
		{change && <ChangeDialog change={change} close={() => setChange(undefined)} confirm={name => confirm(change, name)} />}
	</section>;
}
