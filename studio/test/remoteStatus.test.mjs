/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

// The release script targets Linux and uses fcntl. Python's isolated mode ignores site customizations.
test('远端只读状态、版本保护、重复发布和恢复均使用离线模拟', { skip: process.platform === 'win32' }, () => {
	execFileSync('python3', ['-I', '-B', join(import.meta.dirname, 'remoteStatus.py')], { stdio: 'pipe' });
});
