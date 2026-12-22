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
