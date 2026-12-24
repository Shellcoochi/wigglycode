/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { downloadCsv } from './download';

type Sheet = { header: string[]; rows: string[][] };
type Session = {
	inbox?: { source: string; index: number };
	openThread: (source: string, index: number) => void;
	shortcuts?: ReactNode;
	navigate: (id: string) => void;
	changes: Record<string, string[][]>;
	write: (id: string, rows: string[][]) => void;
};
const SessionContext = createContext<Session | null>(null);

/** Local display data belongs to a single preview, independent of authenticated business records. */
export function useWorkspaceData(navigate: Session['navigate']) {
	const [changes, update] = useState<Session['changes']>({});
	const write = (id: string, rows: string[][]) => update(previous => ({ ...previous, [id]: rows }));
	// Row indices remain stable because sorting and searching use a projection of the source rows.
	const [inbox, open] = useState<Session['inbox']>();
	const openThread = (source: string, index: number) => open({ source, index });
	return { changes, write, navigate, inbox, openThread, clear: () => { update({}); open(undefined); } };
}

export function WorkspaceData({ value, children }: { value: Session; children: ReactNode }) {
	return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Reuse the shell's visible quick entries without persisting a second set of route IDs. */
export function ShortcutPanel() {
	return useContext(SessionContext)?.shortcuts;
}

/** A clipboard dataset is edited in memory. External sends and account changes never run in this view. */
export function DataWorkspace({ viewOnly, switchView, hideAdd, facets, addLabel, sheet, kind, caption, source, target }: {
	viewOnly?: boolean; switchView?: boolean; hideAdd?: boolean; facets?: string; addLabel?: string; sheet: Sheet; kind: string; caption: string; source: string; target: string;
}) {
	const context = useContext(SessionContext);
	const locked = viewOnly && (kind === 'cards' || kind === 'records');
	const [local, setLocal] = useState(sheet.rows);
	const dragging = useRef<number | undefined>(undefined);
	const [grid, showGrid] = useState(kind === 'cards');
	const [filter, search] = useState('');
	const [filters, setFilters] = useState<Record<number, string>>({});
	const [selected, select] = useState<number>();
	const [saved, confirm] = useState(false);
	const [view, changeView] = useState<'Month' | 'Week' | 'List'>('Month');
	const [month, changeMonth] = useState(() => kind === 'calendar' && sheet.rows.length ? new Date(sheet.rows[0][0] + 'T12:00:00') : new Date());
	const { header } = sheet;
	const rows = context && Object.hasOwn(context.changes, source) ? context.changes[source] : local;
	// Retain lanes when the last card moves away, including after navigating back.
	const stages = kind === 'pipeline' ? [...new Set([...sheet.rows, ...rows].map(row => row[0]))] : [];
	function moveCard(index: number, stage: string) {
		write(rows.map((row, i) => i === index ? [stage, ...row.slice(1)] : row));
	}
	const [sort, order] = useState({ column: -1, direction: 1 });
	const [localThread, selectThread] = useState(0);
	const thread = context?.inbox?.source === source ? context.inbox.index : localThread;
	const write = (next: string[][]) => context ? context.write(source, next) : setLocal(next);
	const visible = rows.map((row, index) => ({ row, index })).filter(({ row }) => header.every((_, i) => !filters[i] || row[i] === filters[i]) && row.join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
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
			// Editing the last match must not leave an invisible active filter behind.
			setFilters({});
			search('');
			if (kind === 'calendar') { changeMonth(new Date(row[0] + 'T12:00:00')); }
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
	const week = view === 'Week';
	const start = week ? month.getDate() - month.getDay() : 1;
	const move = (delta: number) => changeMonth(week ? new Date(year, number, start + delta * 7, 12) : new Date(year, number + delta, 1, 12));
	const days = Array.from({ length: week ? 7 : new Date(year, number + 1, 0).getDate() }, (_, i) => new Date(year, number, start + i, 12));
	return <section className="sheet-work">
		<div className="sheet-line"><strong>{caption}</strong>
			{kind !== 'preferences' && kind !== 'entry' && <>
				<input type="search" aria-label="Search records" placeholder="Search…" value={filter} onChange={event => search(event.target.value)} />
				{header.map((label, i) => facets?.split('\t').includes(label) && <select key={i} aria-label={label} value={filters[i] || ''}
					onChange={event => setFilters({ ...filters, [i]: event.target.value })}>
					<option value="">All · {label}</option>
					{[...new Set(rows.map(row => row[i]))].filter(Boolean).map(value => <option key={value}>{value}</option>)}
				</select>)}
				{switchView && (kind === 'cards' || kind === 'records') && <>
					<button type="button" aria-pressed={grid} onClick={() => showGrid(true)}>Grid view</button>
					<button type="button" aria-pressed={!grid} onClick={() => showGrid(false)}>List view</button>
				</>}
				{(kind === 'records' || kind === 'cards') && <button type="button" className="sheet-export" onClick={() => downloadCsv(caption, [header, ...visible.map(item => item.row)])}>Export</button>}
				{!locked && kind !== 'matrix' && !hideAdd && <button type="button" onClick={() => edit(rows.length)}>＋ {addLabel || 'Add'}</button>}
			</>}
		</div>
		{saved && <p role="status">Saved in this preview</p>}
		{kind === 'preferences' ? form(0) : kind === 'entry' ? form(rows.length) : selected !== undefined ? form(selected) :
			kind === 'conversation' && !rows.length ? <p>暂无会话</p> : kind === 'conversation' ? <div className="sheet-conversation">
				<div>{visible.map(({ row, index }) => <button key={index} aria-pressed={thread === index} onClick={() => context ? context.openThread(source, index) : selectThread(index)}>{row[0]}</button>)}</div>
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
				<div className="sheet-line">
					<button onClick={() => move(-1)}>‹</button>
					<strong>{week ? days[0].toLocaleDateString('en-US') + ' – ' + days[6].toLocaleDateString('en-US') : month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</strong>
					<button onClick={() => move(1)}>›</button>
					<button onClick={() => changeMonth(new Date())}>Today</button>
					{(['Month', 'Week', 'List'] as const).map(mode => <button key={mode} aria-pressed={mode === view} onClick={() => changeView(mode)}>{mode}</button>)}
				</div>
				<div className={view === 'List' ? 'sheet-agenda' : 'sheet-month'}>
					{view !== 'List' && ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => <b key={day}>{day}</b>)}
					{days.map(date => {
						const key = date.toLocaleDateString('sv-SE');
						const events = visible.filter(({ row }) => row[0] === key);
						if (view === 'List' && !events.length) { return null; }
						return <div key={key} style={{ gridColumnStart: date.getDay() + 1 }}>{view === 'List' ? key : date.getDate()}
							{events.map(({ row, index }) => <button key={index} onClick={() => edit(index)}>{row.slice(1).join(' · ')}</button>)}</div>;
					})}
				</div>
			</> : kind === 'pipeline' ? <div className="sheet-pipeline">
				{stages.map(stage => {
					const cards = visible.filter(item => item.row[0] === stage);
					return <section key={stage} onDragOver={event => {
						if (dragging.current !== undefined) { event.preventDefault(); }
					}} onDrop={event => {
						if (dragging.current === undefined) { return; }
						event.preventDefault();
						moveCard(dragging.current, stage);
						dragging.current = undefined;
					}}>
						<strong>{stage} · {cards.length}</strong>
						{cards.map(({ row, index }) => <article key={index} draggable onDragStart={event => {
							dragging.current = index;
							event.dataTransfer.effectAllowed = 'move';
						}} onDragEnd={() => { dragging.current = undefined; }}>
							<button type="button" onClick={() => edit(index)}>{row[1]}</button>
							{row.slice(2).map((value, i) => <span key={i}>{value}</span>)}
							<select aria-label={header[0] + ' · ' + row[1]} value={stage} onChange={event => moveCard(index, event.target.value)}>
								{stages.map(item => <option key={item}>{item}</option>)}
							</select>
						</article>)}
					</section>;
				})}
			</div> : grid ? <div className="sheet-cards">{visible.map(({ row, index }) =>
				<div key={index}><strong>{row[0]}</strong>{row.slice(1).map((value, i) => <p key={i}>{header[i + 1]} · {value}</p>)}
					{!locked && <button onClick={() => edit(index)}>Edit</button>}</div>)}</div> :
			<div className="display-scroll"><table><thead><tr>{header.map((label, i) => <th key={i}><button type="button" onClick={() => order({ column: i, direction: sort.column === i ? -sort.direction : 1 })}>
					{label}{sort.column === i && (sort.direction > 0 ? ' ↑' : ' ↓')}
				</button></th>)}
				{!locked && kind !== 'matrix' && <th />}</tr></thead>
				<tbody>{visible.map(({ row, index }) => <tr key={index}>{row.map((cell, i) => <td key={i}>
					{kind === 'matrix' && i > 0 ? <input type="checkbox" aria-label={row[0] + ' · ' + header[i]} checked={cell === '1'} onChange={event => {
						const next = rows.slice();
						next[index] = row.slice();
						next[index][i] = event.target.checked ? '1' : '0';
						write(next);
					}} /> : cell}
				</td>)}
					{!locked && kind !== 'matrix' && <td className="sheet-actions"><button onClick={() => edit(index)}>Edit</button></td>}</tr>)}</tbody></table></div>}
		{!visible.length && (filter || Object.values(filters).some(Boolean)) && <p>No matches</p>}
	</section>;
}
