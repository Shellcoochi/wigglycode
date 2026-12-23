/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { moduleChanges, type DeploymentStatus, type DeploymentView, type ReleaseChange } from '../../../src/deploymentStatus';
import { ActionButton, Icon, type Editor, type Status } from './controls';
import { dateFormat } from './RecordFields';
import './deployment.css';

const states: Record<DeploymentStatus['state'], string> = {
	unpublished: '尚未发布', running: '运行中', stopped: '已停止', unhealthy: '服务异常'
};

type Release = NonNullable<DeploymentStatus['active']>;

const outcomes = { success: '成功', failed: '切换失败', recovered: '已自动恢复原服务', recoveryFailed: '原服务恢复失败' };
const failures = { stop: '停止服务', migration: '迁移数据', start: '启动服务', commit: '写入发布记录' };

/** Each entry identifies both code/database pairs, even if the two builds have the same version. */
function History({ changes }: { changes: ReleaseChange[] }) {
	return <details className="deployment-history">
		<summary>发布与恢复记录 · 最近 {changes.length} 次</summary>
		<ol>{changes.map(({ id, time, action, from, to, failure, result }) => {
			const changed = from && moduleChanges(from.modules, to.modules);
			return <li key={id}>
				<div className="row">
					<strong>{action === 'rollback' ? '回滚' : from ? '升级' : '首次发布'}</strong>
					<span className={result === 'failed' || result === 'recoveryFailed' ? 'error' : undefined}>
						{failure && failures[failure] + '失败 · '}{outcomes[result]}
					</span>
					<time dateTime={time} title={time}>{dateFormat.format(new Date(time))}</time>
				</div>
				{from && <p>原版本 <code>{from.version} · {from.id}</code></p>}
				<p>目标版本 <code>{to.version} · {to.id}</code></p>
				{changed && <small>{changed.length ? '涉及变更 · ' + changed.join('、') : '手写代码一致'}</small>}
			</li>;
		})}</ol>
	</details>;
}

/** Identical builds can point at distinct database snapshots. Include both release identities. */
function ReleaseInfo({ release, title }: { release: Release; title: string }) {
	return <section>
		<h3>{title}<code>{release.version}</code></h3>
		<dl>
			<div><dt>发布标识</dt><dd><code>{release.id}</code></dd></div>
			<div><dt>数据位置</dt><dd><code>{release.data}</code></dd></div>
			<div><dt>日志位置</dt><dd><code>{release.log}</code></dd></div>
		</dl>
	</section>;
}

function Destination({ view, send }: Pick<Editor, 'send'> & { view: DeploymentView }) {
	const { remote, port, location, status, url } = view;
	return <>
		<div className="row destination">
			<span>{remote ? 'Linux 主机' : '本机目录'}</span><code>{location}</code>
			<span>端口 <code>{port}</code></span>
			{url && status?.state === 'running' && (remote
				? <code>{url}</code>
				: <ActionButton icon="open-preview" variant="ghost" onClick={() => send('openUrl', { url })}>{url}</ActionButton>)}
		</div>
		{!status && <p>{remote ? '点击「刷新状态」通过 SSH 查询远端服务和发布版本。' : '点击「刷新状态」查看当前服务和发布版本。'}</p>}
		{status?.state === 'unpublished' && <p>此目标还没有发布版本。可以先预检运行环境和数据库迁移。</p>}
		{status?.issue && <p role="alert" className="error">{status.issue}</p>}
		{remote && status?.state === 'running' && <small>服务监听远端回环地址，请通过 SSH 隧道或已配置的网关访问。</small>}
		{(status?.active || status?.previous) && <div className="release-info">
			{status.active && <ReleaseInfo title="当前版本" release={status.active} />}
			{status.previous && <ReleaseInfo title={status.previous.unavailable ? '历史版本不可用' : '可回滚版本'} release={status.previous} />}
		</div>}
		{status?.active && !status.previous && <small>暂无可回滚版本。</small>}
		{!!status?.history?.length && <History changes={status.history} />}
	</>;
}

/** Render only snapshots received from the host. Opening the panel must not initiate an SSH connection. */
export function Deployment({ view, report, send, empty }: Pick<Editor, 'send'> & {
	view: DeploymentView | null;
	report?: Status;
	empty: boolean;
}) {
	const status = view?.status;
	const canRollback = status?.previous && !status.previous.unavailable;
	const stoppable = status?.active && (status.state === 'running' || status.state === 'unhealthy');
	return <section className="box stack deployment" aria-label="部署环境">
		<header className="row">
			<h3><Icon name="rocket" />部署环境</h3>
			<span role="status" className="service-state" data-state={status?.state}>
				{status ? states[status.state] : view ? '未查询状态' : '未配置目标'}
			</span>
			<span className="grow" />
			<ActionButton icon="settings-gear" variant="ghost" onClick={() => send('configureTarget')}>配置目标</ActionButton>
			{view && <ActionButton icon="refresh" onClick={() => send('inspectDeployment')}>刷新状态</ActionButton>}
		</header>
		{view ? <Destination view={view} send={send} /> :
			<p>选择工程外的本机目录，或已配置 SSH 和 Docker Compose 的 Linux 主机。发布版本使用独立数据库。</p>}
		<div className="row">
			<ActionButton icon="cloud-upload" variant="default" disabled={empty} onClick={() => send('deploy')}>一键部署</ActionButton>
			<ActionButton icon="check" disabled={empty} onClick={() => send('preflight')}>部署预检</ActionButton>
			<span className="grow" />
			{status?.active && status.state === 'stopped' &&
				<ActionButton icon="play" onClick={() => send('resumeDeployment')}>恢复运行</ActionButton>}
			{stoppable && <ActionButton icon="debug-stop" onClick={() => send('stopDeployment')}>停止部署服务</ActionButton>}
			{canRollback && <ActionButton icon="history" onClick={() => send('rollback')}>回滚版本</ActionButton>}
		</div>
		{canRollback && <small>回滚会同时恢复上一版本和对应的数据库快照，之后写入的数据不会自动合并。</small>}
		{report && <details open className="deployment-report">
			<summary>部署预检报告{report.version && <code>{report.version}</code>}</summary>
			<p className={report.kind}>{report.message}</p>
			{report.details && <pre>{report.details}</pre>}
		</details>}
	</section>;
}
