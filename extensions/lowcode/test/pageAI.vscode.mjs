/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The extension host supplies these names at runtime. Tests provide each model and UI interaction explicitly. */
export const window = {};
export const lm = {};
export const l10n = { t: (message, ...args) => message.replace(/\{(\d+)\}/g, (_, index) => args[index]) };
export const ProgressLocation = { Notification: 15 };
export const LanguageModelChatMessage = { User: content => ({ role: 'user', content }) };
export class LanguageModelError extends Error { }
export class CancellationError extends Error { }
