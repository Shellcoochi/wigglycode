/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useState, type ReactNode } from 'react';

type Sheet = { header: string[]; rows: string[][] };
type Session = { navigate: (id: string) => void; changes: Record<string, string[][]>; write: (id: string, rows: string[][]) => void };
const SessionContext = createContext<Session | null>(null);

/** Local display data belongs to a single preview, independent of authenticated business records. */
export function useWorkspaceData(navigate: Session['navigate']) {
	const [changes, update] = useState<Session['changes']>({});
	const write = (id: string, rows: string[][]) => update(previous => ({ ...previous, [id]: rows }));
	return { changes, write, navigate, clear: () => update({}) };
}

export function WorkspaceData({ value, children }: { value: Session; children: ReactNode }) {
	return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** A clipboard dataset is edited in memory. External sends and account changes never run in this view. */
export function DataWorkspace({ sheet, kind, caption, source, target }: {
	sheet: Sheet; kind: string; caption: string; source: string; target: string;
}) {
	const context = useContext(SessionContext);
	const [local, setLocal] = useState(sheet.rows);
	const [filter, search] = useState('');
	const [selected, select] = useState<number>();
	const [saved, confirm] = useState(false);
	const [month, changeMonth] = useState(() => kind === 'calendar' && sheet.rows.length ? new Date(sheet.rows[0][0] + 'T12:00:00') : new Date());
	const { header } = sheet;
	const rows = context && Object.hasOwn(context.changes, source) ? context.changes[source] : local;
	const [sort, order] = useState({ column: -1, direction: 1 });
	const [thread, selectThread] = useState(0);
	const write = (next: string[][]) => context ? context.write(source, next) : setLocal(next);
	const visible = rows.map((row, index) => ({ row, index })).filter(({ row }) => row.join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
	if (sort.column >= 0) {
		visible.sort((a, b) => sort.direction * a.row[sort.column].localeCompare(b.row[sort.column], undefined, { numeric: true }));
	}
	const edit = (index: number) => { select(index); confirm(false); };
	function form(index: number) {
		return <form className="sheet-edit" key={index} onSubmit={event => {
			event.preventDefault();
			const values = new FormData(event.currentTarget);
			const row = header.map((_, column) => String(values.get(String(column)) ?? ''));
			const next = rows.slice();
			next[index] = row;
			write(next);
			select(undefined);
			confirm(true);
			if (target && context) { context.navigate(target); }
		}}>
			{header.map((label, column) => <label key={column}>{label}
				<input type={kind === 'calendar' && column === 0 ? 'date' : 'text'} name={String(column)} required={column === 0 || label.endsWith('*')} defaultValue={rows[index]?.[column]} />
			</label>)}
			<div><button type="submit">Save</button> {selected !== undefined && <button type="button" onClick={() => select(undefined)}>Cancel</button>}</div>
		</form>;
	}
	const year = month.getFullYear();
	const number = month.getMonth();
	return <section className="sheet-work">
		<div className="sheet-line"><strong>{caption}</strong>
			{kind !== 'preferences' && kind !== 'entry' && <>
				<input type="search" aria-label="Search records" placeholder="Search…" value={filter} onChange={event => search(event.target.value)} />
				<button onClick={() => edit(rows.length)}>＋ Add</button>
			</>}
		</div>
		{saved && <p role="status">Saved in this preview</p>}
		{kind === 'preferences' ? form(0) : kind === 'entry' ? form(rows.length) : selected !== undefined ? form(selected) :
			kind === 'conversation' && !rows.length ? <p>暂无会话</p> : kind === 'conversation' ? <div className="sheet-conversation">
				<div>{visible.map(({ row, index }) => <button key={index} aria-pressed={thread === index} onClick={() => selectThread(index)}>{row[0]}</button>)}</div>
				<div><strong>{rows[thread][0]}</strong><p>{rows[thread][1]}</p>
					{rows[thread][2]?.split('\n').map((line, i) => <p key={i} className="sheet-reply">{line}</p>)}
					<form key={thread} onSubmit={event => {
						event.preventDefault();
						const message = String(new FormData(event.currentTarget).get('reply')).trim();
						if (!message) { return; }
						write(rows.map((row, index) => index !== thread ? row : [row[0], row[1], [row[2], message].filter(Boolean).join('\n')]));
						event.currentTarget.reset();
					}}><input name="reply" aria-label="Reply" placeholder="Write a reply…" required /><button>Reply</button></form>
				</div></div> : kind === 'calendar' ? <>
				<div className="sheet-line"><button onClick={() => changeMonth(new Date(year, number - 1, 1))}>‹</button>
					<strong>{month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</strong>
					<button onClick={() => changeMonth(new Date(year, number + 1, 1))}>›</button>
					<button onClick={() => changeMonth(new Date())}>Today</button></div>
				<div className="sheet-month">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => <b key={day}>{day}</b>)}
					{Array.from({ length: new Date(year, number + 1, 0).getDate() }, (_, i) => {
						const date = new Date(year, number, i + 1, 12);
						return <div key={i} style={{ gridColumnStart: date.getDay() + 1 }}>{i + 1}
							{visible.filter(({ row }) => row[0] === date.toLocaleDateString('sv-SE')).map(({ row, index }) =>
								<button key={index} onClick={() => edit(index)}>{row[1]}</button>)}</div>;
					})}</div>
			</> : kind === 'pipeline' ? <div className="sheet-cards">
				{[...new Set(rows.map(row => row[0]))].map(stage => <div key={stage}><strong>{stage}</strong>
					{visible.filter(item => item.row[0] === stage).map(({ row, index }) => <button key={index} onClick={() => edit(index)}>{row.slice(1).join(' · ')}</button>)}</div>)}
			</div> : kind === 'cards' ? <div className="sheet-cards">{visible.map(({ row, index }) =>
				<div key={index}><strong>{row[0]}</strong>{row.slice(1).map((value, i) => <p key={i}>{header[i + 1]} · {value}</p>)}
					<button onClick={() => edit(index)}>Edit</button></div>)}</div> :
			<div className="display-scroll"><table><thead><tr>{header.map((label, i) => <th key={i}><button type="button" onClick={() => order({ column: i, direction: sort.column === i ? -sort.direction : 1 })}>
					{label}{sort.column === i && (sort.direction > 0 ? ' ↑' : ' ↓')}
				</button></th>)}<th /></tr></thead>
				<tbody>{visible.map(({ row, index }) => <tr key={index}>{row.map((cell, i) => <td key={i}>{cell}</td>)}
					<td><button onClick={() => edit(index)}>Edit</button></td></tr>)}</tbody></table></div>}
		{!visible.length && filter && <p>No matches</p>}
	</section>;
}
