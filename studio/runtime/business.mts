/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** 表单、数据同步和库存变更均传入写库前的完整候选记录。 */
export type Value = string | number | boolean | null;
type Row = Readonly<Record<string, Value>>;
export type Change = Readonly<{ tableId: string; record: Row } & (
	| { operation: 'create'; previous: undefined }
	| { operation: 'update' | 'disable' | 'enable'; previous: Row }
	| {
		operation: 'transition'; previous: Row;
		transition: Readonly<{ id: string; name: string; from: string; to: string; roleId: string }>;
		member: Readonly<{ name: string; organization: string; role: string }>;
	}
)>;

/** 同步返回错误文案以拒绝写入。不要访问外部服务或在错误中暴露内部字段。 */
export type Check = (value: Value, change: Change) => string | undefined;
export interface Rule {
	tableId: string;
	fieldId: string;
	check: Check;
}

/** 非空检查可以复用到多张表。数字 0 和布尔值 false 都是有效输入。 */
export function required(message: string): Check {
	return value => value === null || (typeof value === 'string' && !value.trim()) ? message : undefined;
}

/** 按注册顺序执行当前表的规则，首个错误会中止本次写入。 */
export const rules: Rule[] = [];
