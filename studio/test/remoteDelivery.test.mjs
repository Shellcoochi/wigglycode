/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { customerApp } from '../out/application.js';
import { materialize } from '../out/forms.js';
import { generate } from '../out/generation.js';
import { RemoteDelivery } from '../out/remoteDelivery.js';

const extension = join(import.meta.dirname, '..');
const read = path => readFileSync(path, 'utf8');

// The only ssh and docker binaries in the test PATH are these local stand-ins. The Python release
// manager, build, SQLite backup, migrations, child processes and HTTP requests all run for real.
const ssh = `#!/usr/bin/env python3
import os, sys
from pathlib import Path
assert sys.argv[-3:] == ["--", "demo-server", "python3 -"]
assert "BatchMode=yes" in sys.argv and "StrictHostKeyChecking=yes" in sys.argv
assert "ForwardAgent=no" in sys.argv
assert "TEST_SECRET" not in os.environ
Path.home().joinpath("ssh-called").touch()
os.execvp("python3", ["python3", "-"])
`;

const docker = `#!/usr/bin/env python3
import json, os, shutil, subprocess, sys, time
from pathlib import Path
args = sys.argv[1:]
assert args[:2] == ["--context", "default"]
args = args[2:]
home = Path.home()
def labels(project):
    return {"com.docker.compose.project": project, "com.docker.compose.volume":"data"}
if args[:2] == ["compose","version"] or args[0] == "info":
    sys.exit(0)
if args[:2] == ["volume","inspect"]:
    volume = args[2]
    assert (home/volume).is_dir()
    print(json.dumps([{"Labels":labels(volume[:-5])}]))
    sys.exit(0)

assert args[:4] == ["compose","--env-file","/dev/null","-p"]
project = args[4]
assert args[5:7] == ["-f","compose.yaml"]
args = args[7:]
volume = project + "_data"
data = home/volume
ready = data/"ready"
port = os.environ["PORT"]
env = dict(os.environ, DATA_DIR=str(data), HOST="127.0.0.1", WIGGLY_CONTROL_FILE=str(ready))
command = args[0]
if command == "config":
    binding = dict(host_ip="127.0.0.1",published=port,target=3000)
    mount = dict(type="volume",source="data",target="/app/data")
    app = dict(ports=[binding], volumes=[mount])
    print(json.dumps(dict(services=dict(app=app), volumes=dict(data=dict(name=volume)))))
elif command == "build":
    subprocess.run(["node","build.mjs"],check=True)
elif command == "run":
    data.mkdir(exist_ok=True)
    script = args[args.index("app")+1:]
    if "-v" in args:
        source, mount, mode = args[args.index("-v")+1].split(":")
        assert mount == "/snapshot" and mode == "ro"
        snapshot = str(home/source)
        if "-e" in args and args[args.index("-e")+1] == "DATA_DIR=/snapshot":
            env["DATA_DIR"] = snapshot
        else:
            script[-1] = script[-1].replace("/app/data",str(data)).replace("/snapshot",snapshot)
    subprocess.run(script,env=env,check=True)
elif command == "up":
    with open("service.log","a") as output:
        proc = subprocess.Popen(["node","server.mjs"],env=env,start_new_session=True,
                                stdin=subprocess.DEVNULL,stdout=output,stderr=output)
    for _ in range(100):
        if ready.exists():
            break
        if proc.poll() is not None:
            sys.exit("应用启动失败")
        time.sleep(0.05)
    assert ready.exists()
elif command == "ps":
    if ready.exists():
        print("container")
elif command == "stop":
    if ready.exists():
        ready.write_text("stop")
        for _ in range(100):
            if not ready.exists():
                break
            time.sleep(0.05)
        assert not ready.exists()
elif command == "down":
    assert not ready.exists() and "--volumes" in args
    if data.exists():
        shutil.rmtree(data)
else:
    raise RuntimeError(args)
`;

/** Never read the user's SSH config, inherit API keys or fall back to binaries in a real PATH. */
function sandbox(root) {
	const previous = { PATH: process.env.PATH, HOME: process.env.HOME, TEST_SECRET: process.env.TEST_SECRET };
	const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
	const bin = join(root, 'bin');
	mkdirSync(bin);
	symlinkSync(python, join(bin, 'python3'));
	symlinkSync(process.execPath, join(bin, 'node'));
	writeFileSync(join(bin, 'ssh'), ssh, { mode: 0o700 });
	writeFileSync(join(bin, 'docker'), docker, { mode: 0o700 });
	mkdirSync(join(root, '.ssh'));
	writeFileSync(join(root, '.ssh', 'config'), 'Host demo-server\n    HostName example.invalid\n');
	process.env.HOME = root;
	process.env.PATH = bin;
	process.env.TEST_SECRET = 'local-only';
	return {
		[Symbol.dispose]() {
			Object.assign(process.env, previous);
			if (previous.TEST_SECRET === undefined) { delete process.env.TEST_SECRET; }
		}
	};
}

async function freePort() {
	await using server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	return server.address().port;
}

test('远端只接受已声明的 SSH 别名和属于当前工程的生成文件', { skip: process.platform === 'win32' }, async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'remote-guard-'));
	const root = directory.path;
	using isolated = sandbox(root);
	const target = { alias: 'demo-server', projectId: randomUUID(), port: 5999 };
	const remote = new RemoteDelivery(extension, () => { });
	for (const bad of [{ alias: '-oProxyCommand=x' }, { alias: 'unauthorized' }, { alias: 'demo-server;ls' }, { projectId: '../project' }, { port: 0 }]) {
		await assert.rejects(remote.stopDeployment({ ...target, ...bad }));
	}
	const source = await generate(extension, process.execPath, root, target.projectId, materialize(customerApp()), assert.fail);
	await assert.rejects(remote.deploy(source.directory, { ...target, projectId: randomUUID() }), /工程标识/);
	writeFileSync(join(source.directory, 'compose.yaml'), 'services: {}');
	await assert.rejects(remote.deploy(source.directory, target), /部署脚本已更改/);
	assert.equal(existsSync(join(root, 'ssh-called')), false);
});

test('隔离的 SSH 与 Compose 替身执行真实构建、升级、失败恢复、数据回滚和停机', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), 'remote-release-'));
	const root = directory.path;
	using isolated = sandbox(root);
	const target = { alias: 'demo-server', projectId: randomUUID(), port: await freePort() };
	const logs = [];
	const remote = new RemoteDelivery(extension, line => logs.push(line));
	const releases = join(root, '.wiggly', target.projectId);
	const state = () => JSON.parse(read(join(releases, '.wiggly-deploy.json')));
	const app = customerApp();
	const build = () => generate(extension, process.execPath, root, target.projectId, materialize(app), assert.fail);
	const first = await build();
	{
		await using occupied = createServer();
		occupied.listen(target.port, '127.0.0.1');
		await once(occupied, 'listening');
		await assert.rejects(remote.preflight(first.directory, target), /远端端口.*不可用/);
	}
	assert.equal((await remote.preflight(first.directory, target)).sql.length, 2);
	assert.deepEqual(readdirSync(releases), []);
	const deployed = await remote.deploy(first.directory, target);
	const api = async data => {
		const response = await fetch(deployed.url + '/api/customers', data && {
			method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' }
		});
		assert.equal(response.status, data ? 201 : 200);
		return await response.json();
	};
	try {
		assert.equal(deployed.version, first.version);
		const old = state().active;
		const customer = await api({ code: 'C001', name: '春风商贸' });
		await assert.rejects(remote.rollback(target), /尚无/);
		app.tables[0].fields.push({ id: 'source', label: '来源', type: 'text', required: false, unique: false });
		const next = await build();
		writeFileSync(join(next.directory, '.env'), 'API_KEY=private');
		const hook = join(next.directory, 'custom/validate.mjs');
		const original = read(hook);
		writeFileSync(hook, 'throw new Error("模拟失败")');
		assert.match((await remote.preflight(next.directory, target)).sql[0], /ALTER TABLE.*source/);
		await assert.rejects(remote.deploy(next.directory, target), /应用启动失败/);
		assert.ok(logs.some(log => log.includes('已恢复原应用和原数据库')));
		assert.equal(state().active, old);
		assert.deepEqual(await api(), [customer]);
		writeFileSync(hook, original);
		assert.equal((await remote.deploy(next.directory, target)).version, next.version);
		assert.equal(existsSync(join(releases, state().active, '.env')), false);
		assert.deepEqual(await api(), [{ ...customer, source: null }]);
		await api({ code: 'C002', name: '鹿鸣', source: '展会' });
		assert.equal((await remote.rollback(target)).version, first.version);
		assert.deepEqual(await api(), [customer]);
		assert.equal((await remote.rollback(target)).version, next.version);
		const previous = await generate(extension, process.execPath, join(root, 'older'), target.projectId, materialize(customerApp()), assert.fail);
		await assert.rejects(remote.deploy(previous.directory, target), /不能自动删除/);
		assert.equal((await api()).length, 2);
	} finally {
		await remote.stopDeployment(target);
	}
	const database = join(root, 'wiggly_' + state().active + '_data', 'app.sqlite');
	renameSync(database, database + '.bak');
	await assert.rejects(remote.preflight(first.directory, target), /数据库不匹配/);
	assert.equal(existsSync(database), false);
	await using probe = createServer();
	probe.listen(target.port, '127.0.0.1');
	await once(probe, 'listening');
});
