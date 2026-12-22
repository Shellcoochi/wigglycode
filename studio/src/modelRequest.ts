/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/** The transport accepts a fixed instruction and a serialized design, never a tool invocation. */
export interface Prompt {
	system: string;
	user: string;
}

/** Only malformed operation envelopes are repairable. Transport and authentication errors must stop the session. */
export class InvalidModelResponse extends Error { }

/** A connection belongs to the main process. Never include it in a design or a renderer response. */
export interface Connection {
	endpoint: string;
	model: string;
	apiKey: string;
}

/** Keep provider bodies, response headers and transport diagnostics out of error messages. */
async function requestText(connection: Connection, prompt: Prompt, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const response = await fetch(connection.endpoint, {
		method: 'POST',
		redirect: 'error',
		credentials: 'omit',
		signal,
		headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + connection.apiKey },
		body: JSON.stringify({
			model: connection.model,
			messages: [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }]
		})
	}).catch(() => {
		signal.throwIfAborted();
		throw new Error('无法连接模型。请核对接口地址、网络和服务是否允许访问。');
	});
	signal.throwIfAborted();
	if (!response.ok) {
		switch (response.status) {
			case 401:
			case 403:
				throw new Error('模型拒绝访问，请核对 API 密钥和模型权限。');
			case 429:
				throw new Error('模型请求受限，请检查配额或稍后重试。');
			default:
				throw new Error('模型请求失败（HTTP ' + response.status + '），请核对接口地址和模型 ID。');
		}
	}
	const body = await response.json().catch(() => {
		signal.throwIfAborted();
		throw new Error('接口未返回有效的 JSON，请核对 Chat Completions 接口地址。');
	}) as { choices?: { message?: { content?: string }; finish_reason?: string }[] };
	signal.throwIfAborted();
	const choice = body?.choices?.[0];
	if (choice?.finish_reason === 'length') {
		throw new Error('模型输出被截断，请拆分修改需求。');
	}
	if (typeof choice?.message?.content !== 'string') {
		throw new Error('模型未返回 Chat Completions 文本。');
	}
	return choice.message.content;
}

/** Decode only the shared operation envelope. The page or application schema validates each operation. */
export async function requestOperations(connection: Connection, prompt: Prompt, signal: AbortSignal): Promise<unknown[]> {
	const content = await requestText(connection, prompt, signal);
	let result: { operations?: unknown[] };
	try {
		result = JSON.parse(content);
	} catch {
		throw new InvalidModelResponse('模型没有返回有效的操作 JSON。');
	}
	if (!Array.isArray(result?.operations) || Object.keys(result).length !== 1) {
		throw new InvalidModelResponse('模型应只返回包含 operations 数组的对象。');
	}
	// A provider may echo the Authorization header. Stop before previewing or attempting a repair.
	if (JSON.stringify(result.operations).includes(connection.apiKey)) {
		throw new Error('模型返回了连接密钥，已丢弃本次结果。');
	}
	return result.operations;
}
