/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useCallback, useState } from 'react';
import type { Application, Field, Table } from '../../src/application';
import { aggregations, type AggregateBucket, type AggregateQuery } from '../../src/dashboard';
import { previewSummary, useQuery, type Records, type RecordTask } from './applicationRecords';
import { caption, captionFields, dateFormat, fieldFor, type Row, type Value } from './studio/RecordFields';
import './dashboard.css';

interface ChartProps {
	app: Application;
	table: Table;
	records: Records;
	open: (task: RecordTask) => void;
	sample?: Row[];
	revision: number;
	group: string;
	drill?: string;
	field?: string;
	op: AggregateQuery['op'];
	bars: boolean;
}

const format = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 12 });
const pageSize = 30;

/** A reference key is already masked on the server. Rendering it must not download the related table. */
function name(field: Field, key: Value): string {
	if (key === null) { return '未分组'; }
	if (key === '') { return '空文本'; }
	if (field.type === 'datetime') { return dateFormat.format(new Date(String(key))); }
	if (field.type === 'boolean') { return key ? '是' : '否'; }
	if (field.type === 'reference') { return field.label + ' #' + key; }
	return String(key);
}

/** Cursor pages are independent of the number of groups. Keep only the current page in memory. */
function DrillRows({ chart, filters }: { chart: ChartProps; filters: string }) {
	const { app, table, records, field, revision, open } = chart;
	const [cursors, setCursors] = useState<number[]>([]);
	const [retry, setRetry] = useState(0);
	const { data, error } = useQuery(useCallback(signal => {
		const params = new URLSearchParams(filters);
		params.set('$limit', String(pageSize + 1));
		if (cursors.length) { params.set('$before', String(cursors.at(-1))); }
		const fields = new Set(captionFields(app, table));
		if (field) { fields.add(field); }
		return records.list(table, String(params), signal, [...fields]);
	}, [app, table, records, field, filters, cursors, revision, retry]));
	if (error) { return <p role="alert" className="issue">{error} <button type="button" onClick={() => setRetry(retry + 1)}>重试</button></p>; }
	if (!data) { return <p role="status">正在加载明细…</p>; }
	const rows = data.slice(0, pageSize);
	return <>
		{!rows.length && <p className="muted">暂无匹配记录</p>}
		{rows.map(row => <button className="chart-entry" type="button" key={row.id} aria-haspopup="dialog"
			onClick={() => open({ action: 'detail', table, id: row.id })}>
			<span>{caption(app, table, row)}</span>
			<strong>{field ? row[field] === null ? '—' : format.format(Number(row[field])) : '#' + row.id}</strong>
		</button>)}
		{(cursors.length > 0 || data.length > pageSize) && <div className="chart-controls">
			{cursors.length > 0 && <button type="button" onClick={() => setCursors(cursors.slice(0, -1))}>上一页</button>}
			<span>第 {cursors.length + 1} 页</span>
			{data.length > pageSize && <button type="button" onClick={() => setCursors([...cursors, rows[pageSize - 1].id])}>下一页</button>}
		</div>}
	</>;
}

/** Grouped totals and details are different requests. Only the selected branch can fetch records. */
function Groups({ chart, group, filters, choose }: {
	chart: ChartProps; group: Field; filters: string; choose?: (key: Value) => void;
}) {
	const { table, op, field, sample, records, revision, bars } = chart;
	const [retry, setRetry] = useState(0);
	// A rejected sample must not tear down the design canvas or trigger a live request.
	let snapshot: AggregateBucket[] | undefined;
	let sampleError: string | undefined;
	if (sample) {
		try { snapshot = previewSummary(sample, { group: group.id, filters, op, field }); }
		catch (issue) { sampleError = issue.message; snapshot = []; }
	}
	const { data, error } = useQuery(useCallback(signal =>
		records.aggregate(table, { group: group.id, filters, op, field }, signal),
	[records, table, group.id, filters, op, field, revision, retry]), snapshot);
	if (sampleError) { return <p role="alert" className="issue">{sampleError}</p>; }
	if (error) { return <p role="alert" className="issue">{error} <button type="button" onClick={() => setRetry(retry + 1)}>重试</button></p>; }
	if (!data) { return <p role="status">正在汇总…</p>; }
	if (!data.length) { return <p className="muted">暂无{table.name}</p>; }
	const size = Math.max(...data.map(item => Math.abs(item.value ?? 0)));
	const signed = data.some(item => item.value !== null && item.value < 0);
	const unit = signed ? 50 : 100;
	return <div className="chart-groups" data-bars={bars}>
		{data.map(item => {
			const value = item.value ?? 0;
			const width = size ? Math.abs(value) / size * unit : 0;
			return <button key={JSON.stringify(item.key)} type="button" className="chart-entry" disabled={!choose} onClick={() => choose?.(item.key)}>
				<span>{name(group, item.key)}</span>
				{bars && <span aria-hidden="true" className="chart-track" data-signed={signed}>
					<span style={{ width: width + '%', left: ((signed ? 50 : 0) - (value < 0 ? width : 0)) + '%' }} />
				</span>}
				<strong>{item.value === null ? '—' : format.format(item.value)}</strong>
				{op !== 'count' && <small>{item.count} 条</small>}
			</button>;
		})}
	</div>;
}

/** Retain typed keys, including null, independently of formatted labels and URL encoding. */
export function DashboardChart(chart: ChartProps) {
	const { table, field, op, group, drill } = chart;
	const [path, setPath] = useState<Value[]>([]);
	const dimensions = [fieldFor(table, group), ...(drill ? [fieldFor(table, drill)] : [])];
	const dimension = dimensions[path.length];
	const filters = new URLSearchParams();
	path.forEach((value, index) => {
		const id = dimensions[index].id;
		if (value === null) { filters.append('$null', id); }
		else { filters.set(id, String(value)); }
	});
	const terminal = 'summaryOnly' in table && table.summaryOnly && !dimensions[path.length + 1];
	const action = dimensions[path.length + 1] ? '按' + dimensions[path.length + 1].label + '下钻' : '查看明细';
	return <section className="site-chart" aria-label={table.name + '汇总'}>
		<div className="chart-controls">
			<h3>{dimension ? '按' + dimension.label + '分组' : table.name + '明细'}</h3>
			<span>{field ? fieldFor(table, field).label + (dimension ? ' · ' + aggregations[op] : '') : dimension ? '记录数' : 'ID'}</span>
		</div>
		{path.length > 0 && <div className="chart-controls">
			{path.map((key, index) => <span key={index}>{dimensions[index].label} · {name(dimensions[index], key)}</span>)}
			{path.length > 1 && <button type="button" onClick={() => setPath(path.slice(0, -1))}>返回上一级</button>}
			<button type="button" onClick={() => setPath([])}>清除筛选</button>
		</div>}
		{dimension ? <>
			<Groups chart={chart} group={dimension} filters={String(filters)} choose={terminal ? undefined : key => setPath([...path, key])} />
			{terminal ? <small>仅汇总</small> : <small>选择分组{action}</small>}
		</> : <DrillRows chart={chart} filters={String(filters)} />}
	</section>;
}
