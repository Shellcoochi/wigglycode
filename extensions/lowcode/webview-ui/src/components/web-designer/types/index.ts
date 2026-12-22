/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { DesignerNode, PageOperation } from '../../../../../src/pageModel';
export type { Binding, BindingType, DataSource, DesignerNode, PageOperation, PageSchema, Variable } from '../../../../../src/pageModel';

/** Only the model's update operation can change node properties. */
export type NodePatch = Extract<PageOperation, { type: 'update' }>['patch'];
export type PropertyValue = NonNullable<DesignerNode['props']>[string] | undefined;

export type DropPosition = 'left' | 'right' | 'top' | 'bottom' | 'inside';

export interface DropResult {
	id: string;
	position: DropPosition;
}

/** Material templates omit node identity, which is assigned when inserted. */
export interface ComponentTemplate {
	id: string;
	title: string;
	schema: Pick<DesignerNode, 'componentName' | 'props' | 'style'>;
}

export type ViewMode = 'design' | 'preview' | 'code';
