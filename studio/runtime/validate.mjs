/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/**
 * Called synchronously inside the SQLite transaction before each write.
 * Return a message to reject the write. Keep external I/O outside the transaction.
 *
 * @param {{ tableId: string, operation: 'create' | 'update' | 'disable' | 'enable',
 *   record: Readonly<Record<string, unknown>>, previous?: Readonly<Record<string, unknown>> }} change
 * @returns {string | undefined}
 */
export function validate(change) {
	// Example: if (change.tableId === 'followups' && !change.record.content.trim()) { return '请填写跟进内容'; }
	return undefined;
}
