/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


/** Release the object URL after the browser has accepted the download. */
export function downloadJson(name: string, data: unknown) {
	downloadBlob(name, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
}

/** Quote embedded delimiters and prevent text cells from running as spreadsheet formulas. */
export function downloadCsv(title: string, rows: string[][]) {
	const csv = rows.map(row => row.map(cell => {
		const value = /^\s*[=+@-]/.test(cell) ? "'" + cell : cell;
		return '"' + value.replaceAll('"', '""') + '"';
	}).join(',')).join('\r\n');
	downloadBlob(title + '.csv', new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
}

function downloadBlob(name: string, blob: Blob) {
	const link = document.createElement('a');
	link.download = name;
	link.href = URL.createObjectURL(blob);
	try {
		link.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(link.href), 1000);
	}
}
