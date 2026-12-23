/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const assets = join(import.meta.dirname, '..', 'webview-dist');

/** The canvas reads its stylesheet URL from the same meta element as the desktop renderer. */
function stylesheet(css) {
	return 'data:text/css;base64,' + Buffer.from(css).toString('base64');
}

/**
 * Only the bundled Studio script is executable. Escape HTML raw-text delimiters and normalize
 * line endings first, so the CSP digest covers exactly the source seen by the HTML parser.
 * Data URLs isolate both stylesheets from HTML parsing, including user-facing CSS strings.
 */
export function standaloneHtml(script, studioCss, applicationCss, archive) {
	// Treat the initial design as inert text. Never concatenate document content into the script.
	const initial = archive === undefined ? '' : '<template id="initial-design">' +
		JSON.stringify(archive).replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</template>';
	const source = script.replace(/\r\n?/g, '\n').replace(/<(?=\/?script\b|!--)/gi, '\\x3c');
	const digest = createHash('sha256').update(source).digest('base64');
	const policy = [
		"default-src 'none'", "base-uri 'none'", "connect-src 'none'", "form-action 'none'",
		"script-src 'sha256-" + digest + "'", "style-src 'unsafe-inline' data:",
		'img-src data: blob:', 'font-src data:', 'frame-src about:'
	].join('; ');
	return `<!DOCTYPE html>
<html lang="zh-CN" class="studio-theme">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="${policy}">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<meta name="application-stylesheet" content="${stylesheet(applicationCss)}">
	<link rel="stylesheet" href="${stylesheet(studioCss)}">
	<title>WigglyCode 设计工作台</title>
</head>
<body>
	<div id="root"></div>${initial}
	<script type="module">${source}</script>
</body>
</html>
`;
}

/** Embed the existing renderer outputs without bundling a server or the live application client. */
export function buildStandalone(output, archive) {
	const read = name => readFileSync(join(assets, name), 'utf8');
	const html = standaloneHtml(read('studio.js'), read('studio.css'), read('app.css'), archive);
	writeFileSync(output, html);
}

if (import.meta.main) {
	const output = resolve(process.argv[2] ?? join(assets, 'studio.html'));
	buildStandalone(output);
	console.log(output);
}
