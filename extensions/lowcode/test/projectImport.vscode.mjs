/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


export class TreeItem {}
export const EndOfLine = { LF: 1, CRLF: 2 };
export class WorkspaceEdit {
	entries = [];
	get size() { return this.entries.length; }
	replace(uri, range, text) { this.entries.push([uri.path, text]); }
	createFile(uri, options) { this.entries.push([uri.path, new TextDecoder().decode(options.contents)]); }
}
export class Range {}
export const Uri = { joinPath: (base, ...paths) => ({ path: [base.path, ...paths].join('/') }) };
export const workspace = { asRelativePath: uri => uri.path };
export const window = {};
export class CancellationError extends Error {}
