/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Application } from '../../src/application';
import type { PageSchema } from '../../src/pageModel';
import { readDisplay, type Display } from '../../src/displayData';
import { WorkspaceData, useWorkspaceData } from './WorkspaceData';
import './siteShell.css';

type Meta = PageSchema['meta'];
type Site = NonNullable<Application['site']>;
const words = {
	English: ['Quick add', 'Search anything…', 'Lock screen', 'Sign out'],
	Español: ['Crear', 'Buscar…', 'Bloquear', 'Salir'],
	Français: ['Ajouter', 'Rechercher…', 'Verrouiller', 'Déconnexion'],
	Deutsch: ['Anlegen', 'Suchen…', 'Sperren', 'Abmelden']
};

/** A page owns its entry. Renaming, reordering or removing it cannot leave an orphan in a second navigation tree. */
export function SiteShell({ site, active, navigate, controls, children, identity, designing }: {
	site: Site; active: Meta; navigate: (id: string) => void; controls: ReactNode; children: ReactNode; identity?: string; designing: boolean;
}) {
	const [expanded, expand] = useState(active.menuGroup);
	const [collapsed, collapse] = useState(false);
	const [popup, open] = useState('');
	const [query, search] = useState('');
	const [dark, theme] = useState(false);
	const [compact, density] = useState(false);
	const [locale, language] = useState<keyof typeof words>('English');
	const [screen, lock] = useState('');
	const session = useWorkspaceData(navigate);
	const [accent, paint] = useState(site.accent);
	const [focus, maximize] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const input = useRef<HTMLInputElement>(null);
	const header = site.header!;
	const name = identity || header.userLabel || header.brand;
	const pages = site.pages.map(page => page.meta).filter(meta => !meta.hideNavigation);
	const menu = pages.filter(meta => !['quick', 'account'].includes(meta.menuSlot ?? 'main'));
	const groups = [...new Set(menu.map(meta => meta.menuGroup || meta))];
	const [quick, placeholder, lockLabel, signOut] = words[locale];
	const nav = (meta: Meta) => {
		navigate(meta.id);
		open('');
		search('');
		if (root.current!.clientWidth <= 960) { collapse(false); }
	};
	useEffect(() => {
		expand(active.menuGroup);
		open('');
	}, [active.id, active.menuGroup]);
	useEffect(() => {
		const doc = root.current!.ownerDocument;
		function keys(event: KeyboardEvent) {
			if (event.key === 'Escape') { open(''); maximize(false); if (root.current!.clientWidth <= 960) { collapse(false); } }
			if (!designing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
				event.preventDefault();
				input.current?.focus();
				open('search');
			}
		}
		function dismiss(event: MouseEvent) {
			if (root.current!.clientWidth <= 960 && !(event.target as Element).closest('.shell-side, [aria-label="Menu"]')) { collapse(false); }
			if (!(event.target as Element).closest('.shell-tools')) { open(''); }
		}
		doc.addEventListener('keydown', keys);
		doc.addEventListener('click', dismiss);
		return () => { doc.removeEventListener('keydown', keys); doc.removeEventListener('click', dismiss); };
	}, [designing]);
	function button(meta: Meta) {
		return <button key={meta.id} data-route={meta.id} aria-current={active.id === meta.id ? 'page' : undefined}
			onClick={() => nav(meta)}>{!meta.menuGroup && meta.menuIcon && glyph(meta.menuIcon)}{meta.menuLabel || meta.name}</button>;
	}
	const slot = (key: Meta['menuSlot']) => pages.filter(meta => meta.menuSlot === key);
	const glyph = (icon: string) => <span className="page-glyph"><i data-glyph={icon} /></span>;
	const quickPages = slot('quick');
	const shortcuts = quickPages.length > 0 && <div className="sheet-shortcuts">{quickPages.map(meta =>
		<button key={meta.id} type="button" disabled={designing} onClick={() => nav(meta)}>
			{glyph(meta.menuIcon || 'plus')}<span>{meta.menuLabel || meta.name}<small>{meta.quickNote}</small></span>
		</button>)}</div>;
	function tool(label: string, icon: string, action?: () => void) {
		return <button aria-label={label} title={label} onClick={action ?? (() => open(popup === label ? '' : label))}>{glyph(icon)}</button>;
	}
	// Summaries and the destination share the same rows. No independent unread counter can drift.
	function summaries(entry: 'alerts' | 'inbox') {
		return slot(entry).map(meta => {
			const panel = site.pages.find(page => page.meta === meta)!.components[0].children?.find(node =>
				node.componentName === 'DisplayData' && node.props?.kind === (entry === 'alerts' ? 'cards' : 'conversation'));
			if (!panel) { return button(meta); }
			const props = panel.props!;
			const key = String(props.dataset || panel.id);
			const rows = Object.hasOwn(session.changes, key) ? session.changes[key] : readDisplay(props.kind as Display, String(props.text))[0].rows;
			return <div key={meta.id}>
				{entry === 'alerts' && rows.every(row => row.length === 3) && <button disabled={rows.every(row => row[2] === 'Read')}
					onClick={() => session.write(key, rows.map(([event, details]) => [event, details, 'Read']))}>Mark all as read</button>}
				{rows.slice(0, 3).map(([title, body, status], i) => <button className="shell-summary" key={i} onClick={() => {
					if (entry === 'inbox') { session.openThread(key, i); }
					nav(meta);
				}}>
					<strong>{title}</strong><small>{body}</small>{entry === 'alerts' && <small>{status}</small>}</button>)}
				{button(meta)}
			</div>;
		});
	}
	const matches = pages.filter(meta => [meta.menuGroup, meta.menuLabel, meta.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
	// A preview has no authenticated session. Never collect credentials or replace real session controls.
	return <div ref={root} className="site-shell" data-dark={dark} data-focus={focus} data-compact={compact} data-toggle={collapsed}
		style={{ '--shell-color': accent } as React.CSSProperties}>
		<div className="shell-side" inert={!!screen} style={{ background: header.background, color: header.foreground }}>
			<button className="shell-brand" onClick={() => nav(site.pages[0].meta)}>{glyph('building-2')}{header.brand}</button>
			<small>MAIN</small>
			{groups.map(group => typeof group !== 'string' ? button(group) : <div key={group}>
				<button aria-expanded={expanded === group} onClick={() => expand(expanded === group ? undefined : group)}>
					{glyph(menu.find(meta => meta.menuGroup === group)!.menuIcon || 'folder-open')}{group}<span>{expanded === group ? '−' : '+'}</span>
				</button>
				{expanded === group && <div className="shell-sub">{menu.filter(meta => meta.menuGroup === group).map(button)}</div>}
			</div>)}
		</div>
		<div className="shell-main" inert={!!screen}>
			<div className="shell-tools">
				{tool('Menu', 'menu', () => collapse(!collapsed))}
				<input type="search" ref={input} placeholder={placeholder} value={query} onFocus={() => open('search')}
					onChange={event => { search(event.target.value); open('search'); }} onKeyDown={event => {
						if (event.key === 'Enter' && matches.length) { nav(matches[0]); }
					}} />
				{quickPages.length > 0 && <button className="shell-quick" onClick={() => open(popup === 'quick' ? '' : 'quick')}>＋ <span>{quick}</span></button>}
				{tool('Language', 'globe')}
				{tool('Theme', 'moon', () => theme(!dark))}
				{tool('Fullscreen', 'maximize', () => {
					const doc = root.current!.ownerDocument;
					if (doc.fullscreenElement) { void doc.exitFullscreen(); }
					else if (doc.fullscreenEnabled) { void root.current!.requestFullscreen().catch(() => maximize(true)); }
					else { maximize(!focus); }
				})}
				{!!slot('alerts').length && tool('Notifications', 'bell')}
				{!!slot('inbox').length && tool('Messages', 'message-square-text')}
				{tool('Customize', 'palette')}
				<button className="shell-user" aria-label="Account" onClick={() => open(popup === 'account' ? '' : 'account')}>
					<b>{name?.split(' ').map(part => part[0]).join('').slice(0, 2)}</b>
					<span>{name}<small>{header.userRole}</small></span>
				</button>
				{popup && <div className="shell-pop" data-panel={popup}>
					{popup === 'quick' && quickPages.map(button)}
					{popup === 'search' && (matches.length ? matches.map(button) : <small>No matches</small>)}
					{popup === 'Language' && (Object.keys(words) as (keyof typeof words)[]).map(key => <button key={key} aria-pressed={key === locale}
						onClick={() => { language(key); open(''); }}>{key}</button>)}
					{popup === 'Notifications' && summaries('alerts')}
					{popup === 'Messages' && summaries('inbox')}
					{popup === 'Customize' && <>
						<label>Accent <input type="color" value={accent} onChange={event => paint(event.target.value)} /></label>
						<button aria-pressed={compact} onClick={() => density(!compact)}>Compact navigation</button>
						<button onClick={() => { paint(site.accent); density(false); theme(false); }}>Reset appearance</button>
						{slot('appearance').map(button)}
					</>}
					{popup === 'account' && <>
						{slot('account').map(button)}
						{controls || !designing && <>
							<button onClick={() => lock(lockLabel)}>{lockLabel}</button>
							<button onClick={() => { session.clear(); lock(signOut); }}>{signOut}</button>
						</>}
					</>}
				</div>}
			</div>
			<WorkspaceData value={{ ...session, shortcuts }}>{!screen && children}</WorkspaceData>
		</div>
		{screen && <div className="shell-screen"><h2>{screen}</h2><p>{name} · Local preview</p>
			<button onClick={() => { lock(''); open(''); if (screen === signOut) { nav(site.pages[0].meta); } }}>
				{screen === signOut ? 'Start new preview' : 'Resume preview'}
			</button></div>}
	</div>;
}
