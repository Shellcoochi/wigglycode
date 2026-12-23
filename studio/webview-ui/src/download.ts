/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/** Release the object URL after the browser has accepted the download. */
export function downloadJson(name: string, data: unknown) {
	const link = document.createElement('a');
	link.download = name;
	link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
	try {
		link.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	}
}
