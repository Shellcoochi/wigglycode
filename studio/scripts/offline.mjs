/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawnSync } from 'node:child_process';

/**
 * Opt in by suite. Integration tests that bind TCP ports, start applications or invoke
 * transport processes remain separate even when new test files are added to the tree.
 */
const suites = [
	'access', 'accessPanel', 'application', 'applicationAI', 'checkApplication', 'applicationView', 'blankJourneys', 'cardDelivery', 'dashboard', 'dataSync', 'dataProjection', 'debugSample', 'desktop', 'deploymentStatus', 'deploymentView',
	'designArchive', 'designScope', 'editHistory', 'embeddedRecords', 'flowDesigner', 'flowView', 'formBuilder', 'formEditor', 'formEvents', 'fulfillment', 'layoutSettings', 'openApi', 'pageAI', 'pageDocument', 'pageMove', 'pageWorkspace', 'parkAcceptance', 'projectImport', 'publication', 'recordLayout', 'recordScope', 'recordWorkspace',
	'releaseUpgrade', 'remoteStatus', 'responsive', 'sharedComponents', 'shop', 'site', 'siteAI', 'sourceEditor', 'spaceWorkspace', 'standalone',
	'starters', 'storefrontView', 'studioDeployment', 'tableView', 'validation', 'validationRunner', 'venueFlow', 'workflow'
];
const groups = [
	suites.map(name => 'test/' + name + '.test.mjs'),
	['--test-name-pattern=^(生成前检查|重复生成|单独导出|拒绝覆盖)', 'test/generation.test.mjs'],
	['--test-name-pattern=^接口清单区分新增', 'test/delivery.test.mjs'],
	['--test-name-pattern=^预览只读', 'test/server.test.mjs']
];
for (const group of groups) {
	const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...group], { stdio: 'inherit' });
	if (result.error) { throw result.error; }
	if (result.status !== 0) { process.exit(result.status ?? 1); }
}
