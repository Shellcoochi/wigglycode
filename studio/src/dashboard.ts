/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The chart, field inspector and generated API use the same stable operation identifiers. */
export const aggregations = { count: '记录数', sum: '合计', avg: '平均值', min: '最小值', max: '最大值' } as const;

export interface AggregateQuery {
	group: string;
	op: keyof typeof aggregations;
	field?: string;
	filters: string;
}

export interface AggregateBucket {
	key: string | number | boolean | null;
	count: number;
	value: number | null;
}
