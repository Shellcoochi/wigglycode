/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import type { Application, Table } from '../../../src/application';
import { ActionButton, TablePicker, type Editor } from './controls';
import type { Row } from './RecordFields';

/** Mirror the shape seen by the synchronous write hook. Inserts have no generated ID or creation time yet. */
function example(app: Application, table: Table, operation: string, row: Row): string {
	if (operation.startsWith('transition:')) {
		const flow = table.workflow!;
		const transition = flow.transitions.find(step => step.id === operation.slice('transition:'.length))!;
		const role = app.access!.roles.find(item => item.id === transition.roleId)!;
		return JSON.stringify({
			tableId: table.id, operation: 'transition', transition,
			member: { name: '示例成员', role: role.name, organization: '示例组织' },
			previous: { ...row, [flow.fieldId]: transition.from },
			record: { ...row, [flow.fieldId]: transition.to }
		}, null, 2);
	}
	const previous = operation === 'create' ? undefined : row;
	const record = previous ? { ...row } : Object.fromEntries(table.fields.map(field => [field.id, row[field.id]]));
	if (table.activeFieldId && operation === 'disable') { record[table.activeFieldId] = false; }
	if (table.activeFieldId && operation === 'enable') {
		record[table.activeFieldId] = true;
		previous![table.activeFieldId] = false;
	}
	return JSON.stringify({ tableId: table.id, operation, record, previous }, null, 2);
}

/** Sample edits belong only to this editor session. They never enter the application, page drafts or generated code. */
export function Validation({ app, send, sample }: Pick<Editor, 'app' | 'send'> & { sample: (table: Table) => Row }) {
	const [selected, select] = useState(app.tables[0].id);
	const [operation, setOperation] = useState('create');
	const [examples, setExamples] = useState<Record<string, string>>({});
	const table = app.tables.find(item => item.id === selected)!;
	const key = table.id + '.' + operation;
	const input = examples[key] ?? example(app, table, operation, sample(table));
	let error: string | undefined;
	try {
		JSON.parse(input);
	} catch (err) {
		error = err.message;
	}

	return <>
		<h2>自定义校验</h2>
		<div className="box stack">
			<div className="row"><strong>业务函数与校验模块</strong><span className="grow" />
				<ActionButton icon="code" onClick={() => send('openCode')}>编辑模块</ActionButton>
			</div>
			<p>写入前先执行「业务函数」中的字段规则，再调用校验模块的 validate。同步返回错误文案可拒绝写入。重新生成保留两个模块。</p>
			<details>
				<summary>用样例测试校验模块</summary>
				<div className="stack">
					<div className="row">
						<TablePicker app={app} table={table} select={id => { select(id); setOperation('create'); }} />
						<select aria-label="写入操作" value={operation} onChange={e => setOperation(e.target.value)}>
							<option value="create">新增</option><option value="update">编辑</option>
							{table.activeFieldId && <><option value="disable">停用</option><option value="enable">重新启用</option></>}
							{table.workflow?.transitions.map(step =>
								<option key={step.id} value={'transition:' + step.id}>流程 · {step.name}</option>)}
						</select>
						<span className="grow" />
						<ActionButton icon="undo" variant="ghost" onClick={() => setExamples({ ...examples, [key]: example(app, table, operation, sample(table)) })}>重置样例</ActionButton>
					</div>
					<label>校验输入<textarea rows={10} spellCheck={false} aria-invalid={!!error} value={input}
						onChange={e => setExamples({ ...examples, [key]: e.target.value })} /></label>
					{error && <p role="alert" className="issue">{error}</p>}
					<small>使用虚构数据。仅执行已保存的本地模块，不启动应用服务。可在业务函数或 validate 内设置断点。</small>
					<div className="row">
						<ActionButton icon="play" variant="default" disabled={!!error} onClick={() => send('checkCode', { input })}>运行校验</ActionButton>
						<ActionButton icon="code" disabled={!!error} onClick={() => send('debugCode', { input })}>断点调试</ActionButton>
					</div>
				</div>
			</details>
		</div>
	</>;
}
