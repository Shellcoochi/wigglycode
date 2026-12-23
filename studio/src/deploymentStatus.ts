/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';

const releaseId = z.string().uuid().or(z.string().regex(/^[0-9a-f]{32}$/));
export const fileDigest = z.string().regex(/^[0-9a-f]{64}$/);
const modules = z.object({ validation: fileDigest, business: fileDigest });
const identity = z.object({ id: releaseId, version: z.string().min(1) });

/** The release ID identifies a code and database pair. Two snapshots can share a build version. */
const release = identity.extend({
	modules: modules.optional(),
	data: z.string().min(1),
	log: z.string().min(1),
	unavailable: z.literal(true).optional()
});

/** Keep a bounded, newest-first journal. Never store source, SQL, credentials or service output. */
export const historyLimit = 50;
const snapshot = identity.extend({ digest: fileDigest, modules });
export const releaseHistory = z.array(z.object({
	id: releaseId,
	time: z.string().datetime(),
	action: z.enum(['deploy', 'rollback']),
	from: snapshot.optional(),
	to: snapshot,
	result: z.enum(['success', 'failed', 'recovered', 'recoveryFailed']),
	failure: z.enum(['stop', 'migration', 'start', 'commit']).optional()
})).max(historyLimit);
export type ReleaseChange = z.infer<typeof releaseHistory>[number];

export const deploymentStatusSchema = z.object({
	state: z.enum(['unpublished', 'running', 'stopped', 'unhealthy']),
	active: release.optional(),
	previous: release.optional(),
	history: releaseHistory.optional(),
	issue: z.string().optional()
});

export type DeploymentStatus = z.infer<typeof deploymentStatusSchema>;

/** No credentials or process control data cross the Webview boundary. */
export interface DeploymentView {
	location: string;
	remote: boolean;
	port: number;
	status?: DeploymentStatus;
	url?: string;
}

export interface ExpectedRelease {
	active: string | null;
	previous: string | null;
	change?: string;
}

/** Switching twice can restore both release IDs while writes have changed their databases. */
export function expectedRelease({ active, previous, history }: DeploymentStatus): ExpectedRelease {
	return { active: active?.id ?? null, previous: previous?.id ?? null, ...(history?.length && { change: history[0].id }) };
}

/** Check both pointers under the deployment lock after a user has reviewed a target. */
export function assertRelease(state: { active?: string; previous?: string; history?: ReleaseChange[] } | undefined, expected?: ExpectedRelease): void {
	if (expected && ((state?.active ?? null) !== expected.active || (state?.previous ?? null) !== expected.previous || state?.history?.[0]?.id !== expected.change)) {
		throw new Error('部署版本已变化，请刷新状态后重试');
	}
}

/** Compare only the two hand-authored files, independently of generated assets and build IDs. */
export function moduleChanges(before: z.infer<typeof modules>, after: z.infer<typeof modules>) {
	const changed: string[] = [];
	if (before.validation !== after.validation) { changed.push('校验模块'); }
	if (before.business !== after.business) { changed.push('业务函数'); }
	return changed;
}
