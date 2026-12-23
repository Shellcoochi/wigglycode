/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { dateFormat } from './studio/RecordFields';
import { liveVersion, publicationStates, type Decision, type Edition, type Versions } from './publication';
import './publication.css';

/** The effective edition may differ from both the latest draft and the next scheduled release. */
function status(item: Edition, live?: Edition) {
	if (item.status !== 'approved') { return publicationStates[item.status]; }
	if (live === item) { return '已发布'; }
	if (live && live.version > item.version) { return '历史版本'; }
	return '定时发布';
}

/** The detail and the action target use the same snapshot revision. Historical editions are read-only. */
export function PublicationPanel({ data, select, decide }: {
	data: Versions; select: (version?: number) => void; decide: (input: Decision) => void;
}) {
	const [mode, setMode] = useState<'schedule' | 'reject' | 'unpublish'>();
	const [when, schedule] = useState('');
	const [reason, explain] = useState('');
	const { entries, role, version } = data;
	const current = entries.find(entry => entry.version === version)!;
	const live = liveVersion(entries);
	const author = role === 'author' || role === 'preview';
	const first = current.firstReviewer === null;
	const reviewer = role === 'preview' || role === (first ? 'firstReviewer' : 'reviewer');
	const latest = entries[0] === current;
	return <section className="publication-panel" aria-label="内容发布">
		<header>
			<strong>V{version} · {status(current, live)}</strong>
			<span>{live ? '读者可见 V' + live.version : '读者暂不可见'}</span>
			<select aria-label="查看版本" value={version} onChange={event => select(Number(event.target.value))}>
				{entries.map(item => <option key={item.version} value={item.version}>
					V{item.version} · {status(item, live)} · {dateFormat.format(new Date(item.createdAt))}
				</option>)}
			</select>
		</header>
		<small>{current.firstReviewer && current.firstReviewer + ' 初审通过 · '}{current.firstReviewer === null && current.status === 'pending' && '待初审 · '}{current.author} 保存{current.reviewer && ' · ' + current.reviewer + ' 审核'}
			{current.publishAt ? ' · 发布时间 ' + dateFormat.format(new Date(current.publishAt)) : ''}
			{current.withdrawnBy && ' · ' + current.withdrawnBy + ' 下线'}</small>
		{current.reason && <p>退回原因　{current.reason}</p>}
		{!latest ? <Button size="sm" variant="outline" onClick={() => select()}>返回最新版本</Button> : mode ? <form onSubmit={event => {
			event.preventDefault();
			if (mode === 'schedule') { decide({ version, action: 'approve', publishAt: new Date(when).getTime() }); }
			if (mode === 'reject') { decide({ version, action: 'reject', reason }); }
			if (mode === 'unpublish') { decide({ version, action: 'unpublish' }); }
		}}>
			{mode === 'schedule' && <label>本地发布时间<Input type="datetime-local" required value={when} onChange={event => schedule(event.target.value)} /></label>}
			{mode === 'reject' && <label>退回原因<Input required value={reason} onChange={event => explain(event.target.value)} /></label>}
			{mode === 'unpublish' && <p>将撤下所有公开版本，并取消尚未生效的发布计划。历史稿件会保留。</p>}
			<div><Button size="sm" type="submit">{mode === 'schedule' ? '确认定时发布' : mode === 'reject' ? '确认退回' : '确认下线'}</Button>
				<Button size="sm" type="button" variant="ghost" onClick={() => setMode(undefined)}>取消</Button></div>
		</form> : <div>
			{author && current.status === 'draft' && <Button size="sm" onClick={() => decide({ action: 'submit', version })}>提交审核</Button>}
			{author && current.status === 'pending' && <Button size="sm" variant="outline" onClick={() => decide({ action: 'cancel', version })}>撤回审核</Button>}
			{reviewer && current.status === 'pending' && <>
				<Button size="sm" onClick={() => decide({ action: 'approve', version })}>{first ? '初审通过' : '通过并发布'}</Button>
				{!first && <Button size="sm" variant="outline" onClick={() => setMode('schedule')}>定时发布</Button>}
				<Button size="sm" variant="outline" onClick={() => setMode('reject')}>退回修改</Button>
			</>}
			{(role === 'reviewer' || role === 'preview') && entries.some(item => item.status === 'approved') &&
				<Button size="sm" variant="ghost" onClick={() => setMode('unpublish')}>下线内容</Button>}
		</div>}
	</section>;
}
