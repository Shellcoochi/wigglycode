/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from '../webview-ui/src/components/web-designer/material/button/button.tsx';
import { TextInput } from '../webview-ui/src/components/web-designer/material/text-input/text-input.tsx';

/** 用设计器的真实物料输出原生表单，提交和查询均由浏览器完成，无需扩展宿主。 */
export function renderCustomers(customers) {
	return renderToStaticMarkup(
		createElement('main', null,
			createElement('form', { method: 'post', action: '/customers' },
				createElement('label', null, '客户编号', createElement(TextInput, { name: 'code', required: true })),
				createElement('label', null, '客户名称', createElement(TextInput, { name: 'name', required: true })),
				createElement(Button, { type: 'submit' }, '新增客户')
			),
			createElement('ul', null, customers.map(customer =>
				createElement('li', { key: customer.code }, `${customer.code} · ${customer.name}`)
			))
		)
	);
}
