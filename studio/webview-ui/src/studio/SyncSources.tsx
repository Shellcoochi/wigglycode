/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Button } from '../components/ui/button';
import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import { validateApplication, type Table } from '../../../src/application';
import { importFields, type SyncSource } from '../../../src/dataSync';
import { readSource } from '../../../src/syncFiles';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog, type Editor } from './controls';
import { fieldFor, tableFor } from './RecordFields';

/** Inspect an optional local sample to offer column names. Never attach its rows to the application. */
function SourceEditor({ table, source, save, close }: {
	table: Table; source?: SyncSource; save: (source: SyncSource) => void; close: () => void;
}) {
	const { fields, keys } = importFields(table);
	const [name, rename] = useState(source?.name ?? '');
	const [format, choose] = useState<SyncSource['format']>(source?.format ?? 'csv');
	const [key, match] = useState(source?.key ?? keys[0].id);
	const [columns, assign] = useState<Record<string, string>>(() => Object.fromEntries(source
		? source.mappings.map(pair => [pair.field, pair.column]) : fields.map(field => [field.id, field.label])));
	const [headers, suggest] = useState<string[]>([]);
	const [error, issue] = useState('');
	const [busy, pending] = useState(false);

	async function inspect(file: File) {
		issue('');
		suggest([]);
		pending(true);
		try {
			if (file.size > 1024 * 1024) { throw new Error('请选择不超过 1 MiB 的样例文件'); }
			const [row] = readSource(format, new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
			const labels = Object.keys(row);
			suggest(labels);
			assign(Object.fromEntries(fields.map(field => [
				field.id, [columns[field.id], field.label, field.id].find(value => labels.includes(value)) ?? ''
			])));
		} catch (error) { issue(error.message); }
		finally { pending(false); }
	}

	function confirm() {
		const mappings = fields.filter(field => columns[field.id]?.trim()).map(field => ({ field: field.id, column: columns[field.id].trim() }));
		save({ id: source?.id ?? crypto.randomUUID(), name, format, key, mappings });
	}

	return <Dialog title={source ? '编辑数据源' : '添加数据源'} confirm="保存映射" close={close} onConfirm={confirm} disabled={busy}>
		<label>来源名称<Input required value={name} placeholder="例如 门店名单" onChange={event => rename(event.target.value)} /></label>
		<label>文件格式<NativeSelect value={format} disabled={busy} onChange={event => {
			choose(event.target.value as SyncSource['format']);
			suggest([]);
			issue('');
		}}>
			<option value="csv">CSV · 首行为列名</option><option value="json">JSON · 对象数组</option>
		</NativeSelect></label>
		<label>匹配键<NativeSelect value={key} onChange={event => match(event.target.value)}>
			{keys.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
		</NativeSelect></label>
		<small>按唯一值匹配，匹配时更新映射字段，否则新增。选填字段留空则不同步。</small>
		<label>读取样例列名（选填）<Input type="file" key={format} disabled={busy} accept={'.' + format} onChange={event => {
			const file = event.target.files?.[0];
			if (file) { void inspect(file); }
			event.target.value = '';
		}} /></label>
		{error && <p className="issue" role="alert">{error}</p>}
		<h3>来源列 → {table.name}</h3>
		{fields.map(field => {
			const required = field.id === key || field.required;
			const value = columns[field.id] ?? '';
			const label = field.label + '的来源列';
			const change = (column: string) => assign({ ...columns, [field.id]: column });
			return <div className="row" key={field.id}>
				{headers.length ? <NativeSelect className="grow" aria-label={label} required={required}
					value={headers.includes(value) ? value : ''} onChange={event => change(event.target.value)}>
					<option value="">{required ? '请选择列' : '不同步'}</option>
					{headers.map(column => <option key={column} value={column}>{column}</option>)}
				</NativeSelect> : <Input className="grow" value={value} required={required} aria-label={label}
					placeholder="输入列名" onChange={event => change(event.target.value)} />}
				<span className="grow">→ {field.label}{required && ' *'}</span>
			</div>;
		})}
	</Dialog>;
}

/** Mapping edits are atomic design revisions and participate in the ordinary undo stack. */
export function SyncSources({ app, table, update }: Pick<Editor, 'app' | 'update'> & { table: Table }) {
	const [index, edit] = useState<number>();
	if (table.publication || table.workflow || table.catalog) { return null; }
	const sources = table.sources ?? [];
	const { keys } = importFields(table);
	const close = () => edit(undefined);
	function apply(nextSources: SyncSource[]) {
		const next = structuredClone(app);
		const target = tableFor(next, table.id);
		if (nextSources.length) { target.sources = nextSources; }
		else { delete target.sources; }
		update(validateApplication(next));
		close();
	}
	return <section>
		<div className="row">
			<h3 className="grow">数据同步</h3>
			<ActionButton icon="add" disabled={!keys.length || !app.access} onClick={() => edit(sources.length)}>添加数据源</ActionButton>
		</div>
		{!keys.length || !app.access ? <small>请开启角色权限，并设置一个唯一的文本或数字字段。</small> :
			<small>支持 CSV 和 JSON。成员需具备管理页、新增、编辑和映射字段读写权限。</small>}
		{sources.map((source, i) => <div key={source.id} className="row property">
			<Button variant="tool" size="tool" type="button" className="grow" onClick={() => edit(i)}>{source.name} · {source.format.toUpperCase()}
				<br /><small>按{fieldFor(table, source.key).label}匹配 · {source.mappings.length} 列</small>
			</Button>
			<ActionButton icon="trash" variant="ghost" title={'移除' + source.name} onClick={() => apply(sources.filter(item => item !== source))} />
		</div>)}
		{index !== undefined && <SourceEditor table={table} source={sources[index]} close={close} save={source => {
			const next = sources.slice();
			next[index] = source;
			apply(next);
		}} />}
	</section>;
}
