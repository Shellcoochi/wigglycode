/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { requestOperations, type Connection, type Prompt } from './modelRequest';

type Encryption = Pick<typeof import('electron').safeStorage,
	'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync' | 'getSelectedStorageBackend'>;

export type ModelCommand = { action: 'get' | 'delete' | 'test' | 'cancel' } | ({ action: 'save' } & Connection);

/** Only public fields cross back to the renderer, including after key rotation. */
export interface ModelResult {
	endpoint: string;
	model: string;
	message?: string;
	error?: string;
}

const blank = { endpoint: '', model: '' };
const testPrompt: Prompt = { system: '仅返回 JSON，不要添加说明。', user: '连接测试。只返回 {"operations":[]}。' };
const connectionSchema = z.object({
	endpoint: z.string().trim().superRefine((value, context) => {
		if (!URL.canParse(value)) {
			context.addIssue({ code: 'custom', message: '请输入完整的 Chat Completions 接口地址。' });
			return;
		}
		const url = new URL(value);
		if (url.username || url.password || url.hash) {
			context.addIssue({ code: 'custom', message: '接口地址不能包含用户名、密码或片段。请在密钥输入框填写凭据。' });
		}
		const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
		if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
			context.addIssue({ code: 'custom', message: '请使用 HTTPS 接口。本机回环地址可使用 HTTP。' });
		}
	}),
	model: z.string().trim().min(1, '请输入模型 ID。'),
	apiKey: z.string().regex(/^[!-~]+$/, '请输入不含空格的 API 密钥。')
}).strict();

/** Own one encrypted connection outside the project. Every repair uses the original endpoint and key. */
export class ModelSettings {
	private readonly path: string;
	private probe?: AbortController;

	constructor(directory: string, private readonly encryption: Encryption) {
		this.path = join(directory, 'model.enc');
	}

	/** A missing or unlocked plaintext key store must never result in an unprotected API key on disk. */
	private async requireEncryption() {
		if (!await this.encryption.isAsyncEncryptionAvailable()
			|| (process.platform === 'linux' && ['basic_text', 'unknown'].includes(this.encryption.getSelectedStorageBackend()))) {
			throw new Error('系统密钥库不可用，请启用并解锁后重试。');
		}
	}

	private async connection(): Promise<Connection | undefined> {
		const data = await readFile(this.path).catch(error => {
			if (error.code === 'ENOENT') { return undefined; }
			throw new Error('无法读取本机模型配置。');
		});
		if (!data) { return undefined; }
		await this.requireEncryption();
		try {
			const { result } = await this.encryption.decryptStringAsync(data);
			return connectionSchema.parse(JSON.parse(result));
		} catch {
			throw new Error('无法解密或读取模型配置，请检查系统密钥库或重新配置。');
		}
	}

	/** Publish endpoint and key together. A failed save leaves the previous connection intact. */
	private async save(connection: Connection): Promise<void> {
		await this.requireEncryption();
		const pending = this.path + '.' + randomUUID();
		try {
			const encrypted = await this.encryption.encryptStringAsync(JSON.stringify(connection));
			await writeFile(pending, encrypted, { flag: 'wx', mode: 0o600 });
			await rename(pending, this.path);
		} catch {
			await rm(pending, { force: true });
			throw new Error('无法保存模型配置，请检查系统密钥库和用户目录权限。');
		}
	}

	/** A connection test uses only a fixed empty-operation prompt. Never send the current project. */
	async configure(command: ModelCommand): Promise<ModelResult> {
		try {
			switch (command.action) {
				case 'get': {
					const current = await this.connection();
					return current ? { endpoint: current.endpoint, model: current.model } : blank;
				}
				case 'save': {
					const { endpoint, model, apiKey } = command;
					const next = connectionSchema.safeParse({ endpoint, model, apiKey });
					if (!next.success) { return { ...blank, error: next.error.issues[0].message }; }
					await this.save(next.data);
					return { endpoint: next.data.endpoint, model: next.data.model, message: '模型配置已保存。' };
				}
				case 'delete':
					await rm(this.path, { force: true });
					return { ...blank, message: '已删除模型配置和密钥。' };
				case 'test': {
					if (this.probe) { throw new Error('连接测试正在进行中。'); }
					this.probe = new AbortController();
					try {
						const current = await this.connection();
						if (!current) { throw new Error('请先保存模型配置。'); }
						const operations = await requestOperations(current, testPrompt, this.probe.signal);
						if (operations.length) { throw new Error('模型已连接，但未按测试要求返回空操作列表。'); }
						return { endpoint: current.endpoint, model: current.model, message: '模型连接测试成功。' };
					} finally {
						this.probe = undefined;
					}
				}
				case 'cancel':
					this.probe?.abort();
					return { ...blank, message: '已取消连接测试。' };
				default: throw new Error('不支持的模型配置操作。');
			}
		} catch (error) {
			return { ...blank, error: error.name === 'AbortError' ? '已取消连接测试。' : error.message };
		}
	}

	/** Re-read on every attempt so a deleted key or changed server cannot receive a previous proposal. */
	createSession(signal: AbortSignal): (prompt: Prompt) => Promise<unknown[]> {
		let selected: Connection | undefined;
		return async prompt => {
			signal.throwIfAborted();
			const current = await this.connection();
			if (!current) { throw new Error('请先配置 AI 模型。'); }
			if (selected && JSON.stringify(selected) !== JSON.stringify(current)) {
				throw new Error('模型配置已更改，请重新发起请求。');
			}
			selected = current;
			return requestOperations(current, prompt, signal);
		};
	}
}
