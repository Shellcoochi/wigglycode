/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from 'react';
import type { ModelCommand, ModelResult } from '../../../src/modelSettings';
import { Input } from '../components/ui/input';
import { ActionButton, Dialog } from './controls';
import './ModelSettings.css';

/** Credentials are write-only here. Testing always targets the saved connection in the main process. */
export function ModelSettings({ onClose }: { onClose: () => void }) {
	const [saved, setSaved] = useState<ModelResult>();
	const [endpoint, setEndpoint] = useState('');
	const [model, setModel] = useState('');
	const [apiKey, setApiKey] = useState('');
	const [pending, setPending] = useState<ModelCommand['action']>();
	const [remove, setRemove] = useState(false);
	const [notice, setNotice] = useState('');
	const [error, setError] = useState('');

	async function configure(command: ModelCommand) {
		setPending(command.action);
		setNotice('');
		setError('');
		try {
			const result = await window.wiggly!.configureModel(command);
			if (result.error) {
				setError(result.error);
				return;
			}
			setSaved(result);
			setEndpoint(result.endpoint);
			setModel(result.model);
			setApiKey('');
			setNotice(result.message ?? '');
			setRemove(false);
		} catch {
			setError('无法连接工作台，请重新打开模型配置。');
		} finally {
			setPending(undefined);
		}
	}

	useEffect(() => { void configure({ action: 'get' }); }, []);

	function close() {
		if (remove) { setRemove(false); return; }
		if (pending === 'test') { void window.wiggly!.configureModel({ action: 'cancel' }); }
		onClose();
	}

	if (remove) {
		return <Dialog title="删除模型配置" danger confirm="确认删除" disabled={!!pending}
			close={close} onConfirm={() => void configure({ action: 'delete' })}>
			<p>删除本机保存的 {saved!.model} 连接和 API 密钥？所有工程都需要重新配置模型。</p>
			{error && <p className="error" role="alert">{error}</p>}
		</Dialog>;
	}

	const configured = !!saved?.endpoint;
	const changed = endpoint !== saved?.endpoint || model !== saved.model || !!apiKey;
	const ready = !!(endpoint.trim() && model.trim() && apiKey);
	return <Dialog title="配置 AI 模型" confirm={pending === 'save' ? '保存中…' : '保存配置'}
		cancel={pending === 'test' ? '取消测试并关闭' : '关闭'} close={close} disabled={!!pending || !ready}
		onConfirm={() => void configure({ action: 'save', endpoint, model, apiKey })}
		extraAction={configured && <ActionButton icon="play" disabled={!!pending || changed}
			onClick={() => void configure({ action: 'test' })}>{pending === 'test' ? '测试中…' : '测试连接'}</ActionButton>}>
		<fieldset className="stack model-settings" disabled={!!pending} onChange={() => { setNotice(''); setError(''); }}>
			<label>Chat Completions 接口地址
				<Input type="url" value={endpoint} required autoComplete="off" spellCheck={false}
					placeholder="https://api.openai.com/v1/chat/completions"
					onChange={event => { setEndpoint(event.target.value); setApiKey(''); }} />
				<small>填写完整的 HTTPS 地址。本机回环地址也可使用 HTTP。</small>
			</label>
			<label>模型 ID
				<Input value={model} required autoComplete="off" spellCheck={false}
					placeholder="填写服务提供方给出的模型 ID" onChange={event => setModel(event.target.value)} />
			</label>
			<label>API 密钥
				<Input type="password" value={apiKey} required autoComplete="new-password"
					placeholder={configured ? '已保存，输入新密钥即可替换' : '输入 API 密钥'} onChange={event => setApiKey(event.target.value)} />
				<small>密钥通过系统密钥库加密保存在本机。更改接口或模型时需重新输入密钥。</small>
			</label>
			<div className="row">
				<small>保存后可测试连接，测试只发送固定文本。</small>
				{configured && <ActionButton icon="trash" variant="ghost" onClick={() => { setError(''); setRemove(true); }}>删除配置</ActionButton>}
			</div>
		</fieldset>
		{notice && <p role="status">{notice}</p>}
		{error && <p className="error" role="alert">{error}</p>}
	</Dialog>;
}
