/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SelectSetter } from '../components/web-designer/setter/select-setter';
import { useState, type ComponentProps, type ReactNode } from 'react';
import type { Application, Table } from '../../../src/application';
import { Dialog as DialogRoot, DialogContent, DialogTitle } from '../components/ui/dialog';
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
	return <SelectSetter label="选择数据表" value={table.id} onChange={select}
		options={app.tables.map(item => ({ value: item.id, label: item.name + ' · ' + item.id }))} />;
}

/** Keep form submission and validation in the designer. Radix handles focus, Escape and background isolation. */
export function Dialog({ title, children, confirm, onConfirm, close, cancel = '取消', disabled, danger, expandable, extraAction }: {
	title: string;
	children: ReactNode;
	confirm: string;
	onConfirm: () => void;
	close: () => void;
	cancel?: string;
	disabled?: boolean;
	danger?: boolean;
	/** Reserve window expansion for editors with dense or scrollable content. */
	expandable?: boolean;
	extraAction?: ReactNode;
}) {
	const [error, setError] = useState('');
	const [maximized, maximize] = useState(false);
	const [invalid, setInvalid] = useState<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
	return <DialogRoot open onOpenChange={open => { if (!open) { close(); } }}>
		<DialogContent aria-label={title} className={maximized ? 'dialog-maximized' : undefined} aria-describedby={undefined} onInteractOutside={event => event.preventDefault()}
			onOpenAutoFocus={event => {
				const dialog = event.currentTarget as HTMLElement;
				// Preserve explicit autofocus and keep keyboard entry in the editor, ahead of window actions.
				if (dialog.contains(document.activeElement)) { return; }
				const field = dialog.querySelector<HTMLElement>('.modal-content :is(input:not([type=hidden]),textarea,select):enabled');
				if (field) { event.preventDefault(); field.focus(); }
			}}>
			<form noValidate onInput={() => {
				if (error) { setError(''); }
				if (invalid) { setInvalid(undefined); }
			}} onSubmit={event => {
				event.preventDefault();
				// Use native constraints but keep the first error inside the dialog, clear of the next control.
				const field = event.currentTarget.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input:invalid,select:invalid,textarea:invalid');
				setInvalid(field ?? undefined);
				if (field) {
					field.focus();
					field.scrollIntoView({ block: 'nearest' });
					return;
				}
				try {
					onConfirm();
				} catch (err) {
					setError(err.message);
				}
			}}>
				<header className="row"><DialogTitle>{title}</DialogTitle><span className="grow" />
					{expandable && <ActionButton icon={maximized ? 'restore-dialog' : 'expand-dialog'} variant="ghost"
						title={maximized ? '还原窗口' : '最大化窗口'} onClick={() => maximize(!maximized)} />}
					<ActionButton icon="close" title="关闭" variant="ghost" onClick={close} />
				</header>
				<div className="stack modal-content">{children}</div>
				{(invalid || error) && <p role="alert" className="issue dialog-error">
					<Icon name="issue-mark" />
					{invalid ? [invalid.getAttribute('aria-label') || invalid.labels?.[0]?.firstChild?.textContent, invalid.validity.valueMissing ? '请填写必填项' : invalid.validationMessage].filter(Boolean).join(' · ') : error}
				</p>}
				<footer className="row">
					<Button type="button" size="sm" variant="secondary" onClick={close}>{cancel}</Button>
					{extraAction}
					<Button type="submit" size="sm" variant={danger ? 'destructive' : 'default'} disabled={disabled}>{confirm}</Button>
				</footer>
			</form>
		</DialogContent>
	</DialogRoot>;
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
