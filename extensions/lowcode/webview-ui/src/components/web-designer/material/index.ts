/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ComponentTemplate } from '../types';
import { Button } from './button';
import { Container } from './container';
import { Text } from './text';
import { Image } from './image';
import { Switch } from './switch';
import { TextInput } from './text-input';

/** The palette and canvas run in separate Webviews, so their drag payload contains only a template ID. */
export const nativeComponentDragMimeType = 'application/vnd.wigglycode.snippet';

interface MaterialGroup {
	title: string;
	type: string;
	children: (typeof Button | typeof Container | typeof Text | typeof Image | typeof Switch | typeof TextInput)[];
}

const groups: MaterialGroup[] = [
	{ title: '推荐组件', type: 'RECOMMENDED', children: [Button, Container, Text, Image] },
	{ title: '表单组件', type: 'FORM', children: [TextInput, Switch] },
];

const categories = [{ title: '基础组件', type: 'BASIC', children: groups }];
const components = groups.flatMap(group => group.children);
const assets = components.map(component => component.asset);
const snippets = components.flatMap<ComponentTemplate>(component => component.snippet.snippets);

export default { assets, snippets, categories };
