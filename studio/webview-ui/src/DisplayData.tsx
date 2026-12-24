/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './glyph.css';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { DataWorkspace, ShortcutPanel } from './WorkspaceData';
import { workspaces, readMetrics, readDisplay, type Display } from '../../src/displayData';

type Material = { 'data-renderer-id': string; style?: CSSProperties };
type Sheet = ReturnType<typeof readDisplay>[number];
const colors = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#0ea5e9', '#8b5cf6'];
const color = (index: number) => colors[index % colors.length];

/** Icons use the same offline masks as the workbench, with independent foreground and tile colors. */
export function Glyph({ name, style, 'data-renderer-id': id }: Material & { name: string }) {
	return <span data-renderer-id={id} style={style} className="page-glyph" aria-hidden="true"><i data-glyph={name} /></span>;
}

/** Keep each chart's measurements in its own view box. Labels and legends stay at CSS text size. */
function Plot({ kind, header, rows }: Sheet & { kind: Display }) {
	const values = rows.map(row => row.slice(1).map(Number));
	const peak = Math.max(...values.flat());
	const unit = peak ? 10 ** Math.floor(Math.log10(peak)) : 1;
	const step = [0.2, 0.5, 1, 2].find(factor => factor * unit * 5 >= peak)! * unit;
	const ceiling = step * 5;
	const ticks = Array.from({ length: 6 }, (_, i) => +(i * step).toPrecision(4));
	const legend = (names: string[]) => <div className="plot-key">{names.map((name, i) =>
		<span key={i}><i style={{ background: color(i) }} />{name}</span>)}</div>;
	if (kind === 'ring') {
		const total = values.reduce((sum, [value]) => sum + value, 0);
		let start = 0;
		return <><svg className="plot-ring" viewBox="0 0 100 100">
			{values.map(([value], i) => {
				const length = value / total * 100;
				const offset = start;
				start += length;
				return <circle key={i} cx="50" cy="50" r="42" pathLength="100" fill="none" strokeWidth="14"
					transform="rotate(-90 50 50)" stroke={color(i)} strokeDasharray={Math.max(0, length - .45) + ' 100'} strokeDashoffset={-offset}>
					<title>{rows[i][0] + ' · ' + value}</title></circle>;
			})}
		</svg>{legend(rows.map(row => row[0]))}</>;
	}
	if (kind === 'horizontal') {
		return <div className="plot-horizontal">{rows.map(([name, value], i) => <div key={i} title={name + ' · ' + value}>
			<span>{name}</span><div><i style={{ width: 100 * Number(value) / ceiling + '%', opacity: 1 - .75 * i / rows.length }} /></div>
		</div>)}<footer>{ticks.map(tick => <span key={tick}>{tick}</span>)}</footer></div>;
	}
	const count = rows.length;
	const x = (i: number) => count === 1 ? 50 : i * 100 / (count - 1);
	const y = (value: number) => 100 - value * 100 / ceiling;
	return <>
		<div className="plot-grid">
			<div className="plot-ticks">{ticks.reverse().map(tick => <span key={tick}>{tick}</span>)}</div>
			<svg viewBox="0 0 100 100" preserveAspectRatio="none">
				{header.slice(1).map((name, j) => {
					const points = values.map((row, i) => x(i) + ',' + y(row[j])).join(' ');
					const width = 80 / count / (header.length - 1);
					return <g key={j} fill={color(j)}>
						{kind === 'area' && <>
							<polygon points={'0,100 ' + points + ' 100,100'} opacity=".12" />
							<polyline points={points} fill="none" stroke={color(j)} strokeWidth="2" vectorEffect="non-scaling-stroke" />
						</>}
						{values.map((row, i) => <rect key={i} x={kind === 'area' ? x(i) - 2 : (i * 100 + 10) / count + j * width}
							y={kind === 'area' ? y(row[j]) - 2 : y(row[j])} width={kind === 'area' ? 4 : width * .92}
							height={kind === 'area' ? 4 : 100 - y(row[j])} rx=".7" opacity={kind === 'area' ? 0 : 1}>
							<title>{rows[i][0] + ' · ' + name + ' · ' + row[j]}</title></rect>)}
					</g>;
				})}
			</svg>
		</div>
		<div className="plot-axis">{rows.map(([name], i) => <span key={i}>{name}</span>)}</div>
		{legend(header.slice(1))}
	</>;
}

/** Local search never reads records outside the pasted, public design content. */
function SearchTable({ header, rows, hint, title, subtitle }: Sheet & { hint: string; title: string; subtitle: boolean }) {
	const [query, search] = useState('');
	const visible = rows.filter(row => row.some(value => value.toLowerCase().includes(query.trim().toLowerCase())));
	const secondary = subtitle && header.length > 2;
	return <>
		<Controls title={title}><input type="search" aria-label={hint} placeholder={hint} value={query} onChange={event => search(event.target.value)} /></Controls>
		<div className="display-scroll"><table><thead><tr>{header.map((name, i) => secondary && i === 1 ? null : <th key={i}>{name}</th>)}</tr></thead>
			<tbody>{visible.map((row, i) => <tr key={i}>{row.map((value, column) => {
				if (secondary && column === 1) { return null; }
				const percent = /^(\d+(?:\.\d+)?)%$/.exec(value);
				return <td key={column}>{percent && <progress max={100} value={Number(percent[1])} />}{value}{secondary && column === 0 && <small>{row[1]}</small>}</td>;
			})}</tr>)}</tbody>
		</table>{!visible.length && <p role="status">没有匹配的记录</p>}</div>
	</>;
}

/** The first column supplies the filter choices and their stable colors. */
function Feed({ rows, header, title }: Sheet & { title: string }) {
	const [selected, select] = useState<number>(-1);
	const categories = [...new Set(rows.map(row => row[0]))];
	return <>
		<Controls title={title}><div className="feed-filter">{[header[0], ...categories].map((name, i) =>
			<button key={i} aria-pressed={selected === i - 1} onClick={() => select(i - 1)}>{name}</button>)}</div></Controls>
		<div className="feed-items">{rows.map(([category, title, body, time], i) => {
			const index = categories.indexOf(category);
			if (selected !== -1 && index !== selected) { return null; }
			return <article key={i}><b style={{ color: color(index), backgroundColor: color(index) + '18' }}>{category.slice(0, 1)}</b>
				<div><strong>{title}</strong><p>{body}</p></div><small>{time}</small></article>;
		})}</div>
	</>;
}

/** Wrap controls below long titles when space runs out instead of overlaying neighboring layers. */
function Controls({ title, children }: { title: string; children: ReactNode }) {
	if (!title && !children) { return null; }
	return <div className="display-controls">{title && <strong>{title}</strong>}{children}</div>;
}

/** Each instance owns its search, filter and series selection. Editing the source resets stale selections. */
export function DisplayData({ viewOnly, shortcuts, switchView, hideAdd, metrics = '', description, facets, addLabel, kind, dataset, destination, text, hint, caption, subtitle, style, 'data-renderer-id': id }: Material & { viewOnly?: boolean; shortcuts?: boolean; switchView?: boolean; hideAdd?: boolean; metrics?: string; description?: string; facets?: string; addLabel?: string; dataset?: string; destination?: string; kind: Display; text: string; hint: string; caption: string; subtitle: boolean }) {
	const sheets = readDisplay(kind, text);
	const [index, select] = useState(0);
	const current = Math.min(index, sheets.length - 1);
	return <div data-renderer-id={id} className={'page-display display-' + kind} style={style}>
		{description && <div className="sheet-description">{description}</div>}
		{shortcuts && <ShortcutPanel />}
		{metrics && <MetricTiles text={metrics} />}
		{Object.hasOwn(workspaces, kind) ? <DataWorkspace viewOnly={viewOnly} switchView={switchView} hideAdd={hideAdd} facets={facets} addLabel={addLabel} key={kind + ':' + text} sheet={sheets[0]} kind={kind} caption={caption} source={dataset || id} target={destination || ''} />
			: kind === 'table' ? <SearchTable key={text} {...sheets[0]} hint={hint} title={caption} subtitle={subtitle} /> : kind === 'feed' ? <Feed title={caption} key={text} {...sheets[0]} /> : <>
			<Controls title={caption}>{sheets.length > 1 && <select aria-label="切换数据组" value={current} onChange={event => select(Number(event.target.value))}>
				{sheets.map(({ header }, i) => <option key={i} value={i}>{header[0]}</option>)}
			</select>}</Controls>
			<Plot {...sheets[current]} kind={kind} />
		</>}
	</div>;
}

/** The editor and runtime share the tile layout and the same offline color palette. */
export function MetricTiles({ text }: { text: string }) {
	return <div className="sheet-tiles">{readMetrics(text).map(([title, value, note], i) =>
		<div key={i}><span><i style={{ background: color(i) }} />{title}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>)}</div>;
}
