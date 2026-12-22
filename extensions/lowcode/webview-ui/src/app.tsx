/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { openSession, type Client } from './applicationClient';
import { ApplicationView } from './ApplicationView';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import './app.css';

/** Hash routes keep deep links and browser history independent of server URL rewriting. */
function subscribe(notify: () => void) {
	window.addEventListener('hashchange', notify);
	return () => window.removeEventListener('hashchange', notify);
}

const route = () => window.location.hash.slice(2);
const selectPage = (pageId: string) => { window.location.hash = '/' + pageId; };

type State = { status: 'loading' } | { status: 'login' | 'error'; message?: string } | { status: 'ready'; client: Client };

function Application() {
	const pageId = useSyncExternalStore(subscribe, route);
	const [state, setState] = useState<State>({ status: 'loading' });
	const [publicAccess, setPublicAccess] = useState(false);
	const lifetime = useRef<AbortController>(null);

	function showLogin(message?: string) {
		lifetime.current?.abort();
		setState({ status: 'login', message });
	}

	// Re-read the default session on logout. The public role may have changed since sign-in.
	function logout() {
		history.replaceState(null, '', location.pathname + location.search);
		void connect();
	}

	async function connect(token = '') {
		lifetime.current?.abort();
		const controller = new AbortController();
		lifetime.current = controller;
		setState({ status: 'loading' });
		try {
			const client = await openSession(token, controller.signal, showLogin);
			if (controller.signal.aborted) { return; }
			if (!token) { setPublicAccess(!!client?.account && 'guest' in client.account); }
			setState(client ? { status: 'ready', client } : { status: 'login' });
		} catch (error) {
			if (!controller.signal.aborted) { setState({ status: token ? 'login' : 'error', message: error.message }); }
		}
	}

	useEffect(() => {
		void connect();
		return () => lifetime.current?.abort();
	}, []);
	useEffect(() => {
		if (state.status === 'ready') { document.title = state.client.app.name; }
	}, [state]);

	if (state.status === 'ready') {
		return <ApplicationView {...state.client} navigation={{ pageId, selectPage }} login={() => showLogin()} logout={logout} />;
	}
	if (state.status === 'loading') { return <main className="entry muted" role="status">正在加载…</main>; }
	const signingIn = state.status === 'login';
	return <main className="entry">
		<form method="post" onSubmit={event => {
			event.preventDefault();
			const token = signingIn ? String(new FormData(event.currentTarget).get('token')).trim() : '';
			void connect(token);
		}}>
			<h1>{signingIn ? '登录应用' : '暂时无法打开应用'}</h1>
			{signingIn && <label>访问令牌
				<Input name="token" type="password" autoComplete="off" placeholder="请输入管理员分配的访问令牌" required />
			</label>}
			{state.message && <p className="issue" role="alert">{state.message}</p>}
			<Button type="submit">{signingIn ? '登录' : '重试'}</Button>
			{signingIn && publicAccess && <Button type="button" variant="ghost" onClick={logout}>返回公开页面</Button>}
		</form>
	</main>;
}

createRoot(document.getElementById('root')!).render(<Application />);
