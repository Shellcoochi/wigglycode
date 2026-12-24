/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useLayoutEffect, useRef } from 'react';
import type { TerminalCommand } from '../../../src/protocol';
import '@xterm/xterm/css/xterm.css';

/** A hidden terminal stays connected. Fit only when the viewport has real dimensions. */
export function TerminalPane({ id, active }: { id: number; active: boolean }) {
	const viewport = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const element = viewport.current!;
		const bridge = window.wiggly!;
		let disposed = false;
		let release: (() => void) | undefined;
		async function start() {
			const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
			if (disposed) { return; }
			const term = new Terminal({ fontSize: 13, fontFamily: 'Menlo, Consolas, monospace', cursorBlink: true,
				theme: { background: '#16191f', foreground: '#e5e8ed', cursor: '#62dfc3' } });
			const fit = new FitAddon();
			term.loadAddon(fit);
			term.open(element);
			fit.fit();
			let live = false;
			const report = (error: Error) => { if (!disposed) { term.writeln('\r\n' + error.message); } };
			const send = (command: TerminalCommand) => bridge.terminal(command).catch(report);
			const unsubscribe = bridge.onTerminal(event => {
				if (event.id !== id) { return; }
				if ('data' in event) { term.write(event.data); }
				else { live = false; term.writeln('\r\n进程已退出 · ' + event.exitCode); }
			});
			const observer = new ResizeObserver(() => {
				if (element.clientWidth && element.clientHeight) { fit.fit(); }
			});
			observer.observe(element);
			term.onData(data => { if (live) { void send({ id, action: 'input', data }); } });
			term.onResize(({ cols, rows }) => { if (live) { void send({ id, action: 'resize', cols, rows }); } });
			release = () => {
				observer.disconnect();
				unsubscribe();
				term.dispose();
				if (live) { void send({ id, action: 'close' }); }
			};
			try {
				await bridge.terminal({ id, action: 'open', cols: term.cols, rows: term.rows });
				if (disposed) { await send({ id, action: 'close' }); return; }
				live = true;
				if (element.clientWidth) { term.focus(); }
			} catch (error) { report(error); }
		}
		void start();
		return () => { disposed = true; release?.(); };
	}, [id]);
	useLayoutEffect(() => {
		if (active) { viewport.current!.querySelector('textarea')?.focus(); }
	}, [active]);
	return <div className="shell-viewport" hidden={!active} ref={viewport} />;
}
