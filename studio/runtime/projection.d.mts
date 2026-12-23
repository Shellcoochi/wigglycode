/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Grant } from '../src/access';
import type { Application } from '../src/application';
import type { Forms } from '../src/forms';

/** A design-time role supplies policy only. No identity or credentials enter the canvas. */
export interface ProjectionSession {
	grants: Grant[];
	roleId: string;
	member?: boolean;
	guest?: boolean;
}

/** Filter routes, fields and actions just as the published client receives them. */
export function projectSchema(application: Application, session: ProjectionSession): Application;

/** Retain only the writable form controls available to the selected role. */
export function projectForms(forms: Forms, session: ProjectionSession, application: Application): Forms;

/** Return the first configured field constraint violated by a submitted value. */
export function fieldIssue(field: Application['tables'][number]['fields'][number], value: unknown): string | undefined;

export interface Shipping { recipient: string; phone: string; address: string }
export function shippingIssue(value: Shipping | undefined): string | undefined;
