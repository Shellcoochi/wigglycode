/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildStandalone, standaloneHtml } from '../scripts/standalone.mjs';

function inspect(html) {
	const [, policy] = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
	const [, script] = html.match(/<script type="module">([\s\S]*?)<\/script>/);
	const [, studio] = html.match(/<link rel="stylesheet" href="data:text\/css;base64,([^"]+)">/);
	const [, application] = html.match(/<meta name="application-stylesheet" content="data:text\/css;base64,([^"]+)">/);
	const directives = policy.split('; ');
	const digest = createHash('sha256').update(script).digest('base64');
	assert.ok(directives.includes("script-src 'sha256-" + digest + "'"));
	assert.ok(directives.includes("default-src 'none'"));
	assert.ok(directives.includes("connect-src 'none'"));
	assert.ok(directives.includes("form-action 'none'"));
	assert.doesNotMatch(policy, /https?:|unsafe-eval/);
	assert.equal(html.match(/<\/?script\b/gi).length, 2);
	return { script, studio: Buffer.from(studio, 'base64'), application: Buffer.from(application, 'base64') };
}

test('独立 HTML 离线封装现有工作台和画布样式，脚本摘要与实际内容一致', t => {
	const directory = mkdtempDisposableSync(join(tmpdir(), 'studio-html-'));
	t.after(() => directory.remove());
	const output = join(directory.path, '工作台.html');
	buildStandalone(output);
	const html = readFileSync(output, 'utf8');
	assert.match(html, /<html lang="zh-CN" class="studio-theme">/);
	assert.match(html, /<div id="root"><\/div>/);
	const { script, studio, application } = inspect(html);
	const read = name => readFileSync(join(import.meta.dirname, '..', 'webview-dist', name));
	assert.deepEqual(studio, read('studio.css'));
	assert.deepEqual(application, read('app.css'));
	assert.equal(script.replaceAll('\\x3c', '<'), read('studio.js').toString().replaceAll('\\x3c', '<').replace(/\r\n?/g, '\n'));
});

test('脚本和样式中的 HTML 分隔符不改变单文件结构', () => {
	const css = '.label::after { content: "</style><script>未执行</script>" }';
	const script = 'const title = "</ScRiPt><script>文本</script><!--";\r\n';
	const output = inspect(standaloneHtml(script, css, css));
	assert.equal(output.script, 'const title = "\\x3c/ScRiPt>\\x3cscript>文本\\x3c/script>\\x3c!--";\n');
	assert.equal(output.studio.toString(), css);
	assert.equal(output.application.toString(), css);
});

test('内嵌设计中的模板结束符和实体不能改变脚本或页面结构', () => {
	const html = standaloneHtml('void 0', 'body{}', 'main{}', { value: '</template><script>alert(1)</script>&lt;' });
	inspect(html);
	assert.match(html, /&lt;\/template>&lt;script>alert\(1\)&lt;\/script>&amp;lt;/);
});
