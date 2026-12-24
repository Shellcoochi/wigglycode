/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { NativeSelect } from '../components/ui/native-select';
import { useState } from 'react';
import type { TargetInput } from '../../../src/publish';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog } from './controls';

/** The main process validates the destination and attaches this project's identity. */
export function TargetDialog({ current, finish }: { current: TargetInput; finish: (input?: TargetInput) => void }) {
	const [remote, setRemote] = useState('alias' in current);
	const [port, setPort] = useState(String(current.port));
	const [alias, setAlias] = useState('alias' in current ? current.alias : '');
	const [directory, setDirectory] = useState('directory' in current ? current.directory : '');
	return <Dialog title="部署目标" confirm="保存目标" close={() => finish()} onConfirm={() => {
		if (remote) { finish({ alias: alias.trim(), port: Number(port) }); }
		else { finish({ directory, port: Number(port) }); }
	}}>
		<label>运行位置<NativeSelect value={remote ? 'ssh' : 'local'} onChange={e => setRemote(e.target.value === 'ssh')}>
			<option value="local">本机目录</option><option value="ssh">远程服务器（SSH）</option>
		</NativeSelect></label>
		{remote ? <label>SSH 主机别名<Input required value={alias} onChange={e => setAlias(e.target.value)} />
			<small>使用本机 SSH 配置中的别名，凭据由系统管理。</small></label>
			: <label>部署目录<div className="row"><Input required value={directory} onChange={e => setDirectory(e.target.value)} />
				<ActionButton icon="folder-opened" onClick={async () => {
					const path = await window.wiggly!.selectDirectory();
					if (path) { setDirectory(path); }
				}}>选择目录</ActionButton></div></label>}
		<label>服务端口<Input type="number" required min="1" max="65535" value={port} onChange={e => setPort(e.target.value)} /></label>
	</Dialog>;
}

export function ChoosePage({ pages, finish }: { pages: { id: string; name: string }[]; finish: (id?: string) => void }) {
	const [id, select] = useState(pages[0].id);
	return <Dialog title="复制独立页面到网站" confirm="复制" close={() => finish()} onConfirm={() => finish(id)}>
		<label>页面<NativeSelect value={id} onChange={e => select(e.target.value)}>
			{pages.map(page => <option key={page.id} value={page.id}>{page.name}</option>)}
		</NativeSelect></label>
	</Dialog>;
}
