/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';

/** Render the same React component as the Webview without creating a browser, editor or server. */
test('部署面板按服务状态提供操作，隐藏损坏快照的回滚按钮，远端地址不可在本机打开', () => {
	using temp = mkdtempDisposableSync(join(tmpdir(), 'deployment-view-'));
	const outfile = join(temp.path, 'render.cjs');
	buildSync({
		stdin: {
			resolveDir: join(import.meta.dirname, '..'), loader: 'tsx',
			contents: `
				import { renderToStaticMarkup } from 'react-dom/server';
				import { Deployment } from './webview-ui/src/studio/Deployment';
				export const render = (view, report) => renderToStaticMarkup(<Deployment view={view} report={report} />);
			`
		},
		platform: 'node', bundle: true, jsx: 'automatic', outfile, loader: { '.css': 'empty' }
	});
	const { render } = createRequire(import.meta.url)(outfile);
	const target = { remote: false, location: '/应用', port: 3000 };
	const active = { id: 'a', data: '当前库', log: '运行日志', version: 'v1' };
	const previous = { ...active, id: 'b', data: '历史库' };
	const current = { ...target, status: { state: 'running', active, previous }, url: 'http://127.0.0.1:3000' };
	assert.doesNotMatch(render(null), /刷新状态|停止部署服务|恢复运行|回滚版本/);
	assert.match(render(target), /未查询状态/);
	assert.match(render({ ...target, status: { state: 'unpublished' } }), /尚未发布/);
	const running = render(current);
	assert.match(running, /运行中[\s\S]*当前库[\s\S]*历史库[\s\S]*停止部署服务[\s\S]*回滚版本/);
	assert.match(running, /open-preview/);
	assert.doesNotMatch(render({ ...current, remote: true }), /open-preview/);
	const stopped = render({ ...target, status: { state: 'stopped', active } });
	assert.match(stopped, /恢复运行/);
	assert.doesNotMatch(stopped, /(?:停止部署服务|回滚版本)<\/button>/);
	const problem = render({
		...target, status: { state: 'unhealthy', issue: '健康检查失败', active, previous: { ...previous, unavailable: true } }
	}, { kind: 'error', message: '需要手工迁移', details: '<script>无效字段</script>' });
	assert.match(problem, /健康检查失败[\s\S]*历史版本不可用[\s\S]*停止部署服务/);
	assert.doesNotMatch(problem, /回滚版本|恢复运行|<script>/);
	assert.match(problem, /部署预检报告[\s\S]*需要手工迁移[\s\S]*无效字段/);
	const history = [{
		id: 'switch', time: '2026-12-23T01:23:00Z', action: 'deploy', failure: 'migration', result: 'recovered',
		from: { ...active, modules: { validation: 'v', business: 'b' } },
		to: { ...previous, modules: { validation: 'v', business: 'n' } }
	}];
	const records = render({ ...target, status: { ...current.status, history } });
	assert.match(records, /发布与恢复记录[\s\S]*迁移数据失败[\s\S]*已自动恢复原服务[\s\S]*涉及变更 · 业务函数/);
	assert.doesNotMatch(records, /涉及变更 · 校验模块/);
});
