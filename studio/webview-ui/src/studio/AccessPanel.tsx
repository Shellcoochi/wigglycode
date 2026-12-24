/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { pageUsage } from './pageUsage';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { NativeSelect } from '../components/ui/native-select';
import { useMemo, useState } from 'react';
import { projectSchema } from '../../../runtime/projection.mjs';
import { actionIssue, organizationPath, publicGrant, readableFields, requiredWorkflowFields, writableFields,
	type Access, type AccessAction, type Grant, type Organization, type Role } from '../../../src/access';
import { editableField, tablePageId, validateApplication, visitPage, type Application, type Table } from '../../../src/application';
import { autofillFields } from '../../../src/formEvents';
import { tableFor } from './RecordFields';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, Icon, type Editor } from './controls';
import './access.css';

const tabs = { roles: '角色权限', organizations: '组织管理', members: '成员令牌' } as const;
export const actionLabels = {
	view: '查看数据', open: '打开管理页', export: '导出', create: '新增', update: '编辑', disable: '停用', enable: '重新启用', order: '下单', manageOrders: '查看全部订单', fulfill: '收款与履约'
} as const;
export const scopeLabels = { all: '全部记录', own: '本人创建', organization: '本组织', subtree: '本组织及下级' } as const;
const actions = Object.keys(actionLabels) as AccessAction[];
const orderAction = (action: AccessAction) => action === 'order' || action === 'manageOrders' || action === 'fulfill';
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

/** Destructive changes require confirmation and keep any validation error in the dialog. */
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

/** Add or remove one explicit permission, retaining the order of the other choices. */
function checked<T>(values: T[], value: T, include: boolean): T[] {
	return include ? [...values, value] : values.filter(item => item !== value);
}

type GrantEditor = { app: Application; role: Role; save: (grants: Grant[]) => void };

/** Start with a snapshot of the currently usable fields. A new column must be granted separately.
 * References become available once the linked table has been authorized. */
function TableGrant({ app, role, table, save }: GrantEditor & { table: Table }) {
	const pageId = tablePageId(table.id);
	const grant = role.grants.find(item => item.pageId === pageId);
	const guest = role.id === app.access!.publicRoleId;
	const available = new Set(role.grants.map(item => item.pageId));
	const allowed = table.fields.filter(field => !field.reference || field.reference === table.id || available.has(tablePageId(field.reference)));
	const toggleTable = (enabled: boolean) => save(enabled
		? [...role.grants, { pageId, actions: ['view'], readFields: allowed.map(field => field.id) }]
		: role.grants.filter(item => item.pageId !== pageId));
	const heading = <label className="table-access">
		<Checkbox id={'grant-' + table.id} aria-label={table.name + ' · 查看数据'} checked={!!grant} onCheckedChange={isChecked => toggleTable(isChecked)} />
		<strong>{table.name}</strong>查看数据
	</label>;
	if (!grant) { return <section className="grant-table">{heading}</section>; }
	const change = (patch: Partial<Grant>) => save(role.grants.map(item => item === grant ? { ...grant, ...patch } : item));
	const read = readableFields(table, grant);
	const derived = autofillFields(table);
	const write = writableFields(table, grant, editableField).filter(id => !derived.has(id));
	const writing = grant.actions.includes('create') || grant.actions.includes('update');
	const scope = grant.scope ?? 'all';
	const operations = actions.filter(action => action !== 'view' && (!['enable', 'disable'].includes(action) || table.activeFieldId) &&
		(!orderAction(action) || table.catalog));
	const reasons = new Map(operations.map(action => [action, actionIssue(table, grant, action, editableField)]));
	const workflow = requiredWorkflowFields(table, grant, role.id);
	const hasEditor = app.pages.find(item => item.tableId === table.id)!.fields.some(id => write.includes(id));
	const scopeHelp = scope === 'all' ? '包括没有归属的历史记录。' : '按创建时的成员和组织判断。无归属的历史记录不可见。';

	/** Re-enabling a previously hidden field does not restore a discarded write permission. */
	const changeRead = (id: string, enabled: boolean) => {
		const readFields = checked(read, id, enabled);
		const patch: Partial<Grant> = { readFields };
		if (writing || grant.writeFields) { patch.writeFields = write.filter(value => readFields.includes(value)); }
		change(patch);
	};

	return <section className="grant-table stack">
		<div className="row">{heading}
			{!guest && <label className="scope-select">记录范围
				<SelectSetter label={table.name + ' · 记录范围'} value={scope} onChange={scope => change({ scope })}
					options={Object.entries(scopeLabels).map(([value, label]) => ({ value, label }))} />
			</label>}
		</div>
		{!guest && table.workflow?.transitions.some(step => step.assignment && step.roleId === role.id) && <label>
			<Checkbox aria-label={table.name + ' · 仅看待办'} checked={!!grant.pendingOnly}
				onCheckedChange={isChecked => change({ pendingOnly: isChecked })} />仅看待办（本组织待领取或本人已领取）</label>}
		{!table.workflow && !table.publication && !table.catalog && <label>
			<Checkbox aria-label={table.name + ' · 仅汇总'} checked={!!grant.summaryOnly}
				disabled={grant.actions.length > 1}
				onCheckedChange={isChecked => save(role.grants.map(item => {
					if (item !== grant) { return item; }
					const next = { ...grant, summaryOnly: isChecked };
					if (next.summaryOnly) { delete next.writeFields; }
					return next;
				}))} />仅汇总（先取消管理页及其他操作，禁止读取明细）</label>}
		{table.sources && !guest && <label><Checkbox aria-label={table.name + ' · 数据同步'}
			checked={grant.sync !== false} onCheckedChange={isChecked => change({ sync: isChecked })} />允许数据同步（仍需管理页、新增、编辑与映射字段权限）</label>}
		{guest ? <small>访客可查看全部记录中的已授权字段，不能进入管理页、写入或导出。</small> : <>
			<small>{scopeHelp}取消查看数据会移除本表的所有授权。</small>
			{grant.actions.includes('update') && !hasEditor && <small>表单中没有可写字段，页面不显示编辑按钮。请调整表单或字段权限。</small>}
			<div className="grant-options">
				{operations.map(action => <label key={action}>
					<Checkbox aria-label={table.name + ' · ' + actionLabels[action]} checked={grant.actions.includes(action)}
						disabled={grant.summaryOnly || !!reasons.get(action)} onCheckedChange={isChecked => {
							const next = checked(grant.actions, action, isChecked);
							change({ actions: action === 'manageOrders' && !isChecked ? next.filter(item => item !== 'fulfill') : next });
						}} />
					{actionLabels[action]}
				</label>)}
			</div>
			{[...new Set(reasons.values())].map(reason => reason && <small key={reason}>{reason}</small>)}
		</>}
		<details className="grant-fields" open={guest}>
			<summary>字段权限 · 可读 {read.length} / {table.fields.length}{writing && ' · 可写 ' + write.length}</summary>
			<small>编号和创建时间始终可读。{!guest && '字段可写权限用于新增、编辑和流程填值。'}</small>
			<div className="access-matrix">
				<table aria-label={table.name + '的字段权限'}>
					<thead><tr><th scope="col">字段</th><th scope="col">可读</th>{!guest && <th scope="col">可写</th>}</tr></thead>
					<tbody>{table.fields.map(field => {
						const id = field.id;
						const visible = read.includes(id);
						const missing = !allowed.includes(field);
						const mutable = editableField(table, id) && !derived.has(id);
						const required = mutable && field.required && grant.actions.includes('create');
						const flow = workflow.get(id);
						const disable = id === table.activeFieldId && (grant.actions.includes('disable') || grant.actions.includes('enable'));
						const order = table.catalog && grant.actions.some(orderAction) &&
							(id === table.activeFieldId || Object.values(table.catalog).includes(id));
						const note = missing ? '先授权查看' + tableFor(app, field.reference!).name
							: flow ? flow : order ? '订单操作须可见' : disable ? '停用操作须可见'
								: derived.has(id) ? '按表单规则回填' : !mutable ? '状态由专用操作修改' : table.workflow?.nodeOnly?.includes(id) ? '仅流程可填' : required ? '新增必填' : '';
						return <tr key={id}>
							<th scope="row">{field.label}{note && <small>{note}</small>}</th>
							<td><Checkbox aria-label={field.label + ' · 可读'} checked={visible} disabled={missing || required || !!flow || order || disable}
								onCheckedChange={isChecked => changeRead(id, isChecked)} /></td>
							{!guest && <td>{mutable ? <Checkbox aria-label={field.label + ' · 可写'}
								checked={write.includes(id)} disabled={!visible || required}
								onCheckedChange={isChecked => change({ writeFields: checked(write, id, isChecked) })} />
								: <span aria-label="由状态操作控制">—</span>}</td>}
						</tr>;
					})}</tbody>
				</table>
			</div>
		</details>
	</section>;
}

/** Access to a site page conveys no data rights, even if a block on the page uses a table. */
function Grants({ app, role, save }: GrantEditor) {
	const pages = app.site?.pages ?? [];
	const [query, setQuery] = useState('');
	const [bound, setBound] = useState(false);
	const [grantedOnly, setGrantedOnly] = useState(false);
	const granted = new Set(role.grants.map(grant => grant.pageId));
	// Compare the actual preview projection with the design. Intentionally hidden actions are not authorization errors.
	const usage = useMemo(() => {
		const guest = role.id === app.access!.publicRoleId;
		const projected = projectSchema(app, { roleId: role.id, grants: role.grants, guest, member: !guest });
		const visible = new Map(projected.site?.pages.map(page => {
			const ids = new Set<string>();
			for (const root of page.components) { visitPage(root, node => ids.add(node.id)); }
			return [page.meta.id, ids] as const;
		}));
		return pageUsage(app).map(page => {
			const ids = visible.get(page.meta.id);
			const hidden = ids ? page.bindings.filter(binding => !ids.has(binding.nodeId)) : [];
			return { ...page, hidden };
		});
	}, [app, role]);
	const entries = usage.filter(({ meta, tables }) => (!bound || tables.length) && (!grantedOnly || granted.has(meta.id)) &&
		[meta.menuGroup, meta.name, ...tables.flatMap(table => [table.name, table.id])].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
	const affected = usage.filter(page => page.hidden.length);
	if (!pages.length && !app.tables.length) { return <p>请先添加网站页面或数据表，再分配权限。</p>; }
	return <>
		{pages.length > 0 && <>
			<div className="row"><h4>网站页面</h4><small>已授权 {pages.filter(page => granted.has(page.meta.id)).length} / {pages.length}</small></div>
			{affected.length > 0 && <details className="hidden-bindings">
				<summary>有 {affected.length} 个已授权页面包含不可见的数据区块或新增入口</summary>
				<p>以下内容在该角色预览中隐藏。若符合预期，无需调整权限。</p>
				{affected.map(({ meta, hidden }) => <div key={meta.id}>
					<strong>{meta.name}</strong>
					{hidden.map(binding => <ActionButton key={binding.nodeId} variant="ghost" icon="database"
						title={'检查数据权限 · ' + tableFor(app, binding.tableId).name}
						onClick={() => document.getElementById('grant-' + binding.tableId)!.focus()}>
						{tableFor(app, binding.tableId).name} · {binding.label}<Icon name="chevron-right" />
					</ActionButton>)}
				</div>)}
			</details>}
			{pages.length > 1 && <div className="row grant-filters">
				<Input type="search" aria-label="搜索授权页面" placeholder="页面、分组或数据表" value={query} onChange={event => setQuery(event.target.value)} />
				<label><Checkbox checked={bound} onCheckedChange={isChecked => setBound(isChecked)} />只看业务页面</label>
				<label><Checkbox checked={grantedOnly} onCheckedChange={setGrantedOnly} />只看已授权</label>
			</div>}
			<div className="grant-options grant-pages">
				{!entries.length && <small role="status">没有符合条件的页面</small>}
				{entries.map(({ meta, tables }) => <label key={meta.id}>
					<Checkbox aria-label={meta.name + ' · 查看页面'} checked={granted.has(meta.id)}
						onCheckedChange={isChecked => save(isChecked ? [...role.grants, { pageId: meta.id, actions: ['view'] }]
							: role.grants.filter(item => item.pageId !== meta.id))} />
					<span>{meta.menuGroup && <small>{meta.menuGroup} / </small>}{meta.name}
						{!!tables.length && <small className="grant-source">{tables.map(table => table.name).join('、')}</small>}</span>
				</label>)}
			</div>
		</>}
		{app.tables.length > 0 && <>
			<h4>数据表</h4>
			<small>网站中的数据区块需要「查看数据」。要进入该表的管理列表，还需勾选「打开管理页」。新增字段需另行授权。</small>
			{app.tables.map(table => <TableGrant key={table.id} app={app} table={table} role={role} save={save} />)}
		</>}
	</>;
}

/** Anonymous visitors use the public role directly. Only a member token needs a role assignment. */
function RoleOrganizations({ access, role, assign, add }: {
	access: Access; role: Role; assign: (organization: Organization, enabled: boolean) => void; add: () => void;
}) {
	const guest = role.id === access.publicRoleId;
	const count = access.organizations.filter(item => item.roleIds.includes(role.id)).length;
	return <section className="role-organizations">
		<div className="row">
			<h4>可分配此角色的组织</h4>
			<small role="status">{count ? '已分配 ' + count + ' 个组织' : guest ? '可选' : '未分配组织，无法签发成员令牌'}</small>
		</div>
		{guest && <small>未登录访客无需加入组织。这里的设置仅影响使用此角色的成员。</small>}
		{access.organizations.length ? <div className="grant-options">
			{access.organizations.map(item => <label key={item.id}>
				<Checkbox aria-label={item.name + ' · 分配角色'} checked={item.roleIds.includes(role.id)}
					onCheckedChange={isChecked => assign(item, isChecked)} />{item.name}
			</label>)}
		</div> : <ActionButton icon="add" variant="ghost" onClick={add}>新增组织</ActionButton>}
	</section>;
}

/** A parent controls the subtree scope. Role assignment remains local to each organization. */
function ParentOrganization({ organizations, item, change }: {
	organizations: Organization[]; item: Organization; change: (organization: Organization) => void;
}) {
	const byId = new Map(organizations.map(org => [org.id, org]));
	const candidates = organizations.filter(org => !organizationPath(byId, org).has(item.id));
	return <label>上级组织<NativeSelect aria-label="上级组织" value={item.parentId ?? ''} onChange={event => {
		const next = { ...item };
		if (event.target.value) { next.parentId = event.target.value; }
		else { delete next.parentId; }
		change(next);
	}}>
		<option value="">无上级</option>
		{candidates.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
	</NativeSelect></label>;
}

/** Copy only deployment commands. The resulting member token never enters the designer. */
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
			<label>所属组织<NativeSelect value={organization?.id ?? ''} onChange={event => select('organizations', event.target.value)}>
				{access.organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</NativeSelect></label>
			<label>分配角色<NativeSelect disabled={!allowed.length} value={assigned?.id ?? ''} onChange={event => select('roles', event.target.value)}>
				<option value="" disabled>请选择角色</option>
				{allowed.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
			</NativeSelect></label>
		</div>
		{member && !valid && <p className="error" role="alert">成员名只能包含文字、数字、短横线和下划线。</p>}
		{!allowed.length && <small>请在「组织管理」中为组织添加可分配的角色。</small>}
		{assigned && !assigned.grants.length && <small>所选角色尚无可查看的页面。</small>}
		{issue && <Command key={issue} label="创建或替换成员令牌" command={issue} />}
		{valid && <Command key={revoke} label="撤销该成员的令牌" command={revoke} />}
	</section>;
}

/** Edit role policy, organization membership and token commands without changing the active application session. */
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
			<p>当前应用允许匿名读写和导出。启用后，可为每个角色配置页面、表操作、记录范围和字段权限，再给组织分配角色。也可以指定一个只读角色，开放部分页面给未登录访客。</p>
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
	/** Validate before the workbench consumes errors so failed dependency edits stay visible here. */
	function commit(next: Access) {
		try {
			update(validateApplication({ ...app, access: next }));
			setError('');
		} catch (err) {
			setError(err.message);
		}
	}
	/** Both views edit the same assignment. Keep the selected organization for the member command. */
	const assignRole = (item: Organization, memberRole: Role, enabled: boolean) => {
		const roleIds = checked(item.roleIds, memberRole.id, enabled);
		commit({ ...access, organizations: organizations.map(org => org === item ? { ...org, roleIds } : org) });
		if (enabled) { setOrg(item.id); }
	};
	/** Apply a role or organization change as a single undo step across all assignments. */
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
				if (policy.organizations.some(value => value.parentId === action.item.id)) {
					throw new Error('请先为下级组织更换上级，或将其设为无上级。');
				}
				policy.organizations = policy.organizations.filter(value => value.id !== action.item.id);
			}
		}
		update(validateApplication(next));
		setError('');
		setChange(undefined);
	}
	return <section className="access-panel stack">
		<div className="row">
			<h2 className="grow">访问控制</h2>
			<ActionButton icon="unlock" variant="ghost" onClick={() => setChange({ kind: 'disable' })}>关闭访问控制</ActionButton>
		</div>
		<div className="row access-tabs">
			{(Object.keys(tabs) as (keyof typeof tabs)[]).map(id => <Button variant="tool" size="tool" type="button" key={id} aria-pressed={tab === id}
				onClick={() => { setTab(id); setError(''); }}>{tabs[id]}</Button>)}
		</div>
		{tab === 'roles' && <div className="row access-guest">
			<label>未登录访客<SelectSetter label="未登录访客" value={access.publicRoleId ?? ''} onChange={value => {
				const next = { ...access };
				if (value) { next.publicRoleId = value; }
				else { delete next.publicRoleId; }
				commit(next);
			}} options={[{ value: '', label: '要求登录' }, ...roles.map(item => ({
				value: item.id, label: item.name, disabled: !item.grants.every(publicGrant)
			}))]} /></label>
			<small className="grow">只能选择只读、记录范围为全部的角色。开放页面后，请单独核对该角色的可读字段。</small>
		</div>}
		{tab === 'members' ? <Members access={access} organization={organization} role={role} select={select} /> :
			<div className="access-layout">
				<div className="access-list">
					{access[tab].map(item => <Button variant="tool" size="tool" type="button" key={item.id} aria-pressed={current === item} onClick={() => select(tab, item.id)}>
						<Icon name={tab === 'roles' ? 'person' : 'organization'} />{item.name}
					</Button>)}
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
						{tab === 'roles' ? <>
							<RoleOrganizations access={access} role={role} assign={(item, enabled) => assignRole(item, role, enabled)}
								add={() => setChange({ kind: 'add', entity: 'organizations' })} />
							<Grants key={role.id} app={app} role={role} save={grants => commit({ ...access, roles: roles.map(item => item === role ? { ...item, grants } : item) })} />
						</> : <>
							<ParentOrganization organizations={organizations} item={organization} change={next => commit({
								...access, organizations: organizations.map(item => item === organization ? next : item)
							})} />
							<p>上级组织的成员仅在授权「本组织及下级」时可访问下级记录。每个组织分别分配角色。</p>
							{!roles.length && <small>请先在「角色权限」中新增角色。</small>}
							{roles.map(item => <label key={item.id}>
								<Checkbox checked={organization.roleIds.includes(item.id)}
									onCheckedChange={isChecked => assignRole(organization, item, isChecked)} />{item.name}
							</label>)}
						</>}
					</> : <p>请先新增{label}。</p>}
				</div>
			</div>}
		{change && <ChangeDialog change={change} close={() => setChange(undefined)} confirm={name => confirm(change, name)} />}
	</section>;
}
