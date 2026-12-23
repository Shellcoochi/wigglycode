/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { Application, Table } from '../../../src/application';
import { Button } from '../components/ui/button';

export type Action = 'save' | 'run' | 'stop' | 'plan' | 'generate' | 'exportSource' | 'exportDesign'
	| 'preflight' | 'deploy' | 'rollback' | 'configureTarget' | 'inspectDeployment' | 'resumeDeployment' | 'stopDeployment'
	| 'openCode' | 'checkCode' | 'debugCode' | 'configureAI' | 'ai' | 'importDesign'
	| 'undo' | 'redo' | 'openSource' | 'cancel' | 'editPage' | 'openUrl' | 'showCode' | 'showHome' | 'importPage';

export type { Status } from '../../../src/protocol';

export interface Editor {
	app: Application;
	update: (app: Application) => void;
	send: (action: Action, data?: Record<string, string>) => void;
}

export interface Selection {
	table: Table;
	select: (tableId: string) => void;
}

/** The start page and the open project's title use the same application mark. */
export function StudioMark() {
	return <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
		<defs><linearGradient id="brand"><stop stopColor="#29bffc"/><stop offset="1" stopColor="#9762ff"/></linearGradient></defs>
		<path fill="none" stroke="url(#brand)" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" d="M3 11l5 11L19 7m-5 13 2 4L29 7M8 16l5-8"/>
	</svg>;
}

export function Icon({ name }: { name: string }) {
	return <span className={'material-icon ' + name} aria-hidden="true" />;
}

export function ActionButton({ icon, children, variant = 'outline', ...props }: ComponentProps<typeof Button> & { icon: string }) {
	return <Button type="button" size={children ? 'sm' : 'icon-sm'} variant={variant} aria-label={children ? undefined : props.title} {...props}>
		<Icon name={icon} />{children}
	</Button>;
}

export function TablePicker({ app, table, select }: Pick<Editor, 'app'> & Selection) {
	return <select aria-label="选择数据表" value={table.id} onChange={event => select(event.target.value)}>
		{app.tables.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
	</select>;
}

/** A native dialog blocks all background edits while a draft or AI proposal awaits confirmation. */
export function Dialog({ title, children, confirm, onConfirm, close, cancel = '取消', disabled, danger, extraAction }: {
	title: string;
	children: ReactNode;
	confirm: string;
	onConfirm: () => void;
	close: () => void;
	cancel?: string;
	disabled?: boolean;
	danger?: boolean;
	extraAction?: ReactNode;
}) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [error, setError] = useState('');
	useLayoutEffect(() => {
		const element = dialog.current!;
		element.showModal();
		return () => element.close();
	}, []);

	return <dialog ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); close(); }}>
		<form onSubmit={event => {
			event.preventDefault();
			try {
				onConfirm();
			} catch (err) {
				setError(err.message);
			}
		}}>
			<header className="row"><h2>{title}</h2><span className="grow" /><ActionButton icon="close" title="关闭" variant="ghost" onClick={close} /></header>
			<div className="stack modal-content">{children}</div>
			{error && <p role="alert" className="issue">{error}</p>}
			<footer className="row">
				<Button type="button" size="sm" variant="secondary" onClick={close}>{cancel}</Button>
				{extraAction}
				<Button type="submit" size="sm" variant={danger ? 'destructive' : 'default'} disabled={disabled}>{confirm}</Button>
			</footer>
		</form>
	</dialog>;
}

/** Stable ASCII identifiers keep the initial flow usable without entering an API name. */
export function nextId(prefix: string, items: { id: string }[]) {
	const taken = new Set(items.map(item => item.id.toLowerCase()));
	let index = 1;
	while (taken.has(prefix.toLowerCase() + index)) {
		index++;
	}
	return prefix + index;
}
