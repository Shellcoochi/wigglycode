/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Application } from './application';
import type { DesignScope } from './designScope';
import type { DeploymentView } from './deploymentStatus';
import type { Forms } from './forms';
import type { ModelCommand, ModelResult } from './modelSettings';
import type { PageOperation, PageSchema } from './pageModel';
import type { TargetInput } from './publish';
import type { CodeCommand, CodeResult } from './sourceEditor';

export interface DocumentState { app: Application; version: number }
export interface Draft { app: Application; base: Application }
export interface Status {
	kind: 'busy' | 'ok' | 'error';
	message: string;
	operation?: 'preflight';
	details?: string;
	url?: string;
	version?: string;
}
export interface Proposal extends DocumentState {
	scope: DesignScope;
	proposalId: string;
	summary: string[];
	checks: string[];
}

export type HostMessage =
	| { command: 'document'; payload: DocumentState & { storageKey?: string; accepted?: boolean; draft?: Draft; opened?: boolean } }
	| { command: 'layouts'; payload: { forms: Forms; version: number } }
	| { command: 'importPage'; payload: PageSchema }
	| { command: 'status'; payload: Status }
	| { command: 'deployment'; payload: DeploymentView | null }
	| { command: 'proposal'; payload: Proposal }
	| { command: 'reviewedDraft'; payload: DocumentState }
	| { command: 'editPage'; payload: PageSchema }
	| { command: 'target'; payload: TargetInput }
	| { command: 'choosePage'; payload: { id: string; name: string }[] }
	| { command: 'debug'; payload: { message: string; details: string } | null };

export type StudioCommand = 'ready' | 'draft' | 'openProject' | 'createProject' | 'showHome' | 'closeHome'
	| 'save' | 'run' | 'stop' | 'plan' | 'generate' | 'exportSource' | 'exportDesign'
	| 'preflight' | 'deploy' | 'rollback' | 'configureTarget' | 'inspectDeployment' | 'resumeDeployment' | 'stopDeployment'
	| 'checkCode' | 'debugCode' | 'ai' | 'applyProposal' | 'cancelProposal' | 'importDesign'
	| 'undo' | 'redo' | 'cancel' | 'editPage' | 'openUrl' | 'importPage';

export interface CommandPayload {
	app?: Application | null;
	base?: Application;
	version?: number;
	instruction?: string;
	scope?: DesignScope;
	input?: string;
	proposalId?: string;
	run?: boolean;
	tableId?: string;
	pageId?: string;
	url?: string;
}

export interface StudioMessage {
	command: StudioCommand | 'new';
	payload?: CommandPayload;
}

export type TerminalCommand =
	| { id: number; action: 'open' | 'resize'; cols: number; rows: number }
	| { id: number; action: 'input'; data: string }
	| { id: number; action: 'close' };
export type TerminalEvent = { id: number; data: string } | { id: number; exitCode: number };

/** The renderer receives task-specific methods, never Electron, a general IPC channel or filesystem access. */
export interface DesktopBridge {
	postMessage(message: StudioMessage): void;
	listen(receive: (event: HostMessage) => void): () => void;
	configureModel(command: ModelCommand): Promise<ModelResult>;
	proposePage(page: PageSchema, instruction: string): Promise<PageOperation[]>;
	cancelPageProposal(): void;
	savePage(page: PageSchema, version: number): Promise<void>;
	setEditorDirty(dirty: boolean): void;
	code(command: CodeCommand): Promise<CodeResult>;
	revealProject(): Promise<void>;
	openTerminal(): Promise<void>;
	terminal(command: TerminalCommand): Promise<void>;
	onTerminal(receive: (event: TerminalEvent) => void): () => void;
	selectDirectory(): Promise<string | undefined>;
	respondTarget(target?: TargetInput): void;
}
