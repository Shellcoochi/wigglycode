/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { z } from 'zod';

/** The release ID identifies a code and database pair. Two snapshots can share a build version. */
const release = z.object({
	id: z.string().uuid().or(z.string().regex(/^[0-9a-f]{32}$/)),
	version: z.string().min(1),
	data: z.string().min(1),
	log: z.string().min(1),
	unavailable: z.literal(true).optional()
});

export const deploymentStatusSchema = z.object({
	state: z.enum(['unpublished', 'running', 'stopped', 'unhealthy']),
	active: release.optional(),
	previous: release.optional(),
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
}

export function expectedRelease({ active, previous }: DeploymentStatus): ExpectedRelease {
	return { active: active?.id ?? null, previous: previous?.id ?? null };
}

/** Check both pointers under the deployment lock after a user has reviewed a target. */
export function assertRelease(state: { active?: string; previous?: string } | undefined, expected?: ExpectedRelease): void {
	if (expected && ((state?.active ?? null) !== expected.active || (state?.previous ?? null) !== expected.previous)) {
		throw new Error('部署版本已变化，请刷新状态后重试');
	}
}
