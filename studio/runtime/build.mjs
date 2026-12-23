/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { schemaSql } from './database.mjs';

/** The release contains a bundled client. Offline builds do not need a package registry. */
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
// Node 24 --check can accept malformed .mts files. Parse TypeScript in strip-only mode,
// then check the resulting ES module without executing a single project statement.
const business = stripTypeScriptTypes(read('custom/business.mts'), { mode: 'strip', sourceUrl: 'custom/business.mts' });
execFileSync(process.execPath, ['--input-type=module', '--check'], { input: business });
execFileSync(process.execPath, ['--check', 'custom/validate.mjs'], { cwd: import.meta.dirname });
if (process.argv[2] === '--check-modules') { process.exit(0); }

const app = JSON.parse(read('application.json'));
const forms = JSON.parse(read('public/forms.json'));
if (!app.pages.length && !app.site?.pages.length) {
	throw new Error('应用必须包含至少一个页面');
}
if (!app.tables.every(table => Object.hasOwn(forms, table.id))) {
	throw new Error('每张数据表都需要对应的表单布局');
}
for (const file of ['server.mjs', 'database.mjs', 'access.mjs', 'projection.mjs', 'publication.mjs', 'sync.mjs', 'public/app.js']) {
	execFileSync(process.execPath, ['--check', file], { cwd: import.meta.dirname });
}
for (const file of ['public/index.html', 'public/app.css']) {
	if (!read(file).trim()) {
		throw new Error('缺少前端资源 · ' + file);
	}
}
writeFileSync(new URL('schema.sql', import.meta.url), schemaSql(app));
