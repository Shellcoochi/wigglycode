/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Table } from '../../src/application';
import { projectSource, readSource, sourceExample, type SyncRequest, type SyncRun } from '../../src/syncFiles';
import { useQuery, type Records } from './applicationRecords';
import { Button } from './components/ui/button';
import { ActionButton } from './studio/controls';
import { dateFormat, fieldFor } from './studio/RecordFields';
import './sync.css';

/** Read only on explicit selection. Changing source or input invalidates the reviewed request. */
export function SyncDialog({ table, records, refresh, close, demo }: {
	table: Table; records: Records; refresh: () => void; close: () => void; demo: boolean;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const sources = table.sources!;
	const [source, select] = useState(sources[0]);
	const [text, edit] = useState('');
	const [batch, review] = useState<SyncRequest>();
	const [retryOf, retry] = useState<number>();
	const [last, report] = useState<SyncRun>();
	const [busy, pending] = useState(false);
	const [error, issue] = useState('');
	const history = useQuery(useCallback(signal => records.syncRuns(table, signal), [records, table, last]));
	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	function change(value: string) {
		edit(value);
		review(undefined);
		issue('');
	}

	function switchSource(id: string, failed?: number) {
		select(sources.find(item => item.id === id)!);
		retry(failed);
		change('');
	}

	async function read(file: File) {
		pending(true);
		change('');
		try {
			if (file.size > 1024 * 1024) { throw new Error('请将文件拆分为每批不超过 1 MiB'); }
			change(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
		} catch (error) { issue('无法读取 UTF-8 文件 · ' + error.message); }
		finally { pending(false); }
	}

	/** Discard unbound columns before the user confirms the upload. */
	function prepare() {
		issue('');
		try {
			const rows = projectSource(table, source, readSource(source.format, text));
			const request = { sourceId: source.id, rows, requestId: crypto.randomUUID(), retryOf };
			if (new Blob([JSON.stringify(request)]).size > 1024 * 1024) { throw new Error('提交内容超过 1 MiB，请拆分成更小的批次'); }
			review(request);
		} catch (error) { issue(error.message); }
	}

	/** Keep the request ID on transport failure. Only a recorded rejection begins a new attempt. */
	async function run(input: SyncRequest) {
		pending(true);
		issue('');
		try {
			const result = await records.synchronize(table, input);
			report(result);
			review(undefined);
			if (result.failure) {
				retry(result.id);
				issue('第 ' + result.failure.row + ' 条 · ' + result.failure.message + '。本批未写入，请修正后重跑。');
			} else {
				retry(undefined);
				edit('');
				refresh();
			}
		} catch (error) { issue(error.message); }
		finally { pending(false); }
	}

	return <dialog className="sync-dialog" ref={dialog} aria-label="数据同步" onCancel={event => { event.preventDefault(); if (!busy) { close(); } }}>
		<header><h2>数据同步 · {table.name}</h2><ActionButton icon="close" title="关闭" disabled={busy} variant="ghost" onClick={close} /></header>
		<div className="dialog-body">
			<fieldset disabled={busy}>
				<label>数据源<select value={source.id} onChange={event => switchSource(event.target.value)}>
					{sources.map(item => <option key={item.id} value={item.id}>{item.name} · {item.format.toUpperCase()}</option>)}
				</select></label>
				<p>按「{fieldFor(table, source.key).label}」匹配，已有记录更新映射字段，未匹配时新增。任一条失败将撤销整批。</p>
				<div className="sync-mapping">{source.mappings.map(pair => <span key={pair.field}>
					{pair.column} → {fieldFor(table, pair.field).label}
				</span>)}</div>
				{retryOf && <strong>重跑批次 #{retryOf} · 请核对修正后的数据</strong>}
				<div className="sync-upload">
					<input type="file" aria-label="选择同步文件" accept={'.' + source.format} onChange={event => {
						const file = event.target.files?.[0];
						if (file) { void read(file); }
						event.target.value = '';
					}} />
					{demo && <Button size="sm" variant="secondary" onClick={() => change(sourceExample(table, source))}>填入示例</Button>}
				</div>
				<textarea aria-label="来源内容" rows={4} maxLength={1048576} placeholder={source.format === 'csv' ? '或粘贴含表头的 CSV 内容' : '或粘贴 JSON 对象数组'}
					value={text} onChange={event => change(event.target.value)} />
				<small className="muted">UTF-8 · 每批最多 1000 条，提交不超过 1 MiB。仅发送映射列，空值会清空选填字段。</small>
				{batch && <>
					<strong>已核对 {batch.rows.length} 条 · 预览前 {Math.min(batch.rows.length, 5)} 条</strong>
					<div className="table-wrap"><table><thead><tr>{source.mappings.map(pair =>
						<th key={pair.field}>{fieldFor(table, pair.field).label}</th>)}</tr></thead>
						<tbody>{batch.rows.slice(0, 5).map((row, index) => <tr key={index}>{source.mappings.map(pair =>
							<td key={pair.field}>{String(row[pair.column] ?? '—')}</td>)}</tr>)}</tbody></table></div>
				</>}
				{error && <p className="issue" role="alert">{error}</p>}
				{history.error && <p className="issue" role="alert">{history.error}</p>}
				{!error && last?.sourceId === source.id && !last.failure && !batch && !text && <p className="sync-ok" role="status">批次 #{last.id} 完成 · 新增 {last.inserted} · 更新 {last.updated} · 未变 {last.unchanged}</p>}
				{history.data?.length ? <details>
					<summary>我的同步记录 · 最近 {history.data.length} 批</summary>
					{history.data.map(item => <div className="sync-run" key={item.id}>
						<strong>#{item.id} · {sources.find(source => source.id === item.sourceId)!.name}
							{item.retryOf && ' · 重跑 #' + item.retryOf}</strong>
						<small>{dateFormat.format(new Date(item.createdAt))}</small>
						{item.failure ? <><span>第 {item.failure.row} 条 · {item.failure.message}</span>
							<Button variant="secondary" size="sm" onClick={() => switchSource(item.sourceId, item.id)}>重跑</Button></>
							: <span>新增 {item.inserted} · 更新 {item.updated} · 未变 {item.unchanged}</span>}
					</div>)}
				</details> : null}
			</fieldset>
			<footer><Button variant="secondary" disabled={busy} onClick={close}>关闭</Button>
				<Button disabled={busy || !text.trim()} onClick={() => batch ? void run(batch) : prepare()}>
					{busy ? '处理中…' : !batch ? '核对数据' : retryOf ? '确认重跑' : '确认同步'}
				</Button>
			</footer>
		</div>
	</dialog>;
}
