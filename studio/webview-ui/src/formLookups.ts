/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Table } from '../../src/application';
import type { FormLookup } from '../../src/formEvents';
import { fieldFor, type Value } from './studio/RecordFields';

type Values = Record<string, Value>;

/** Only a changed source or comparator can recompute an existing record's derived fields. */
export function dependsOn(rule: FormLookup, field: string) {
	return rule.field === field || rule.checks.some(check => check.field === field);
}

/** Treat an unset optional key as an explicit clear. The server repeats this step at commit. */
export function assignedValues(rule: FormLookup, source?: Values): Values {
	return Object.fromEntries(rule.assign.map(({ target, source: key }) => [target, source ? source[key] : null]));
}

/** Keep preview writes and inline feedback on the same comparison rules. */
export function lookupProblem(table: Table, rule: FormLookup, values: Values, source?: Values) {
	if (values[rule.field] == null) { return; }
	if (!source) { return { field: rule.field, message: fieldFor(table, rule.field).label + '没有匹配的可用记录' }; }
	for (const check of rule.checks) {
		const entered = values[check.field];
		if (entered == null) { continue; }
		const expected = source[check.source];
		const valid = expected !== null && (check.operator === 'eq' ? entered === expected :
			check.operator === 'lte' ? entered <= expected : entered >= expected);
		if (!valid) { return { field: check.field, message: check.message }; }
	}
	return undefined;
}
