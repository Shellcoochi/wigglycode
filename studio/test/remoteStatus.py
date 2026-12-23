# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

"""Exercise the remote control flow with an isolated directory and in-memory command responses."""

import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("remote", Path(__file__).parents[1] / "runtime" / "remote.py")
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)


class RemoteStatus(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.home = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.root = self.home / ".wiggly" / "example"
        self.manifest = self.root / ".wiggly-deploy.json"
        self.ids = dict(active="a" * 32, previous="b" * 32)
        self.files = {"project-id.txt": "example\n", "compose.yaml": "services: {}\n",
                      "version.txt": "0123456789abcdef\n", "custom/validate.mjs": "export function validate() {}\n",
                      "custom/business.mts": "export {}\n"}
        self.version = self.files["version.txt"].strip()
        self.running = False
        self.plan = dict(sql=[], blocked=[])
        self.commands = []
        self.request = dict(projectId="example", port=4040)

        # No real target, sockets, SSH or Docker. A new path bypassing the mocks must fail closed.
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        stack.enter_context(patch.object(remote.os, "umask"))
        stack.enter_context(patch.object(remote, "log"))
        stack.enter_context(patch.object(remote.subprocess, "run", side_effect=AssertionError("unexpected process")))
        stack.enter_context(patch.object(remote.socket, "socket", side_effect=AssertionError("unexpected socket")))
        self.probe = stack.enter_context(patch.object(remote, "probe"))
        self.http = stack.enter_context(patch.object(remote.http.client, "HTTPConnection"))
        response = self.http.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps(dict(ok=True, version=self.version)).encode()
        self.docker = stack.enter_context(patch.object(remote, "docker", side_effect=self.daemon))
        stack.enter_context(patch.object(remote.Release, "compose", autospec=True, side_effect=self.compose))

    def publish_fixture(self):
        for release_id in self.ids.values():
            directory = self.root / release_id
            (directory / "custom").mkdir(parents=True)
            for name, contents in self.files.items():
                (directory / name).write_text(contents)
            (directory / ".compose.sha256").write_text(hashlib.sha256(self.files["compose.yaml"].encode()).hexdigest())
        self.manifest.write_text(json.dumps(dict(self.request, **self.ids)))

    def daemon(self, directory, *args):
        if args in (("compose", "version"), ("info", "--format", "{{.ServerVersion}}")):
            return ""
        project = "wiggly_" + directory.name
        self.assertEqual(args, ("volume", "inspect", project + "_data"))
        return json.dumps([{"Labels": {"com.docker.compose.project": project, "com.docker.compose.volume": "data"}}])

    def compose(self, release, *args):
        self.commands.append(args)
        if args[0] == "config":
            mount = dict(type="volume", source="data", target="/app/data")
            published = dict(host_ip="127.0.0.1", published=str(release.port), target=3000)
            app = dict(ports=[published], volumes=[mount])
            return json.dumps(dict(services=dict(app=app), volumes=dict(data=dict(name=release.volume))))
        if args[0] == "ps":
            return "container" if self.running else ""
        if args[0] == "images":
            return "existing-image"
        if args[0] == "run":
            self.assertEqual(args[-1], "--plan")
            return json.dumps(self.plan)
        if args[0] == "up":
            self.assertIn("--no-build", args)
            self.assertIn("--no-recreate", args)
            self.assertEqual(args[args.index("--pull") + 1], "never")
            self.running = True
            return ""
        if args[0] == "stop":
            self.running = False
            return ""
        self.fail("unexpected compose operation: " + str(args))

    def call(self, action, **options):
        return remote.deliver(self.root, dict(self.request, action=action, deploymentFiles=list(self.files), **options))

    def test_rollback_journal_binds_volume_and_code(self):
        self.publish_fixture()
        self.running = True
        self.call("rollback", expected=self.ids)
        first = self.call("inspect")
        change = first["history"][0]
        self.assertEqual(change["action"], "rollback")
        self.assertEqual(change["result"], "success")
        self.assertEqual(change["from"]["id"], self.ids["active"])
        self.assertEqual(change["to"]["id"], self.ids["previous"])
        self.assertEqual(first["active"]["modules"], change["to"]["modules"])
        expected = dict(active=self.ids["previous"], previous=self.ids["active"], change=change["id"])
        self.call("rollback", expected=expected)
        with self.assertRaisesRegex(ValueError, "部署版本已变化"):
            self.call("rollback", expected=self.ids)
        old = self.root / self.ids["previous"] / "custom/business.mts"
        old.write_text("changed")
        self.assertTrue(self.call("inspect")["previous"]["unavailable"])
        with self.assertRaisesRegex(ValueError, "手写模块"):
            self.call("rollback")
        self.assertTrue(self.running)
        self.assertEqual(len(self.call("inspect")["history"]), 2)

    def test_recovery_records_outcome_without_sensitive_output(self):
        self.publish_fixture()
        self.running = True
        with patch.object(remote.Release, "start", side_effect=[RuntimeError("private message"), {}]):
            with self.assertRaisesRegex(RuntimeError, "private message"):
                self.call("rollback")
        state = json.loads(self.manifest.read_text())
        self.assertEqual(state["active"], self.ids["active"])
        self.assertEqual(state["history"][0]["failure"], "start")
        self.assertEqual(state["history"][0]["result"], "recovered")
        self.assertNotIn("private message", self.manifest.read_text())
        self.running = True
        with patch.object(remote.Release, "start", side_effect=RuntimeError("private message")):
            with self.assertRaisesRegex(RuntimeError, "原版本恢复失败"):
                self.call("rollback")
        self.assertEqual(self.call("inspect")["history"][0]["result"], "recoveryFailed")

    def test_upgrade_reads_previous_snapshot_only(self):
        previous = remote.Release(self.root, 4040, self.ids["previous"])
        candidate = remote.Release(self.root, 4040, self.ids["active"])
        with patch.object(candidate, "compose") as compose:
            candidate.migrate(previous)
        args = compose.call_args.args
        self.assertEqual(args[args.index("-v") + 1], previous.volume + ":/snapshot:ro")
        self.assertEqual(args[-4:], ("node", "server.mjs", "--upgrade-from", "/snapshot/app.sqlite"))

    def test_unpublished(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            remote.main(dict(self.request, action="inspect"))
        self.assertEqual(json.loads(output.getvalue()), dict(state="unpublished"))
        self.assertFalse(self.root.parent.exists())
        self.docker.assert_not_called()
        self.probe.assert_not_called()
        self.http.assert_not_called()

    def test_read_only(self):
        self.publish_fixture()
        before = self.manifest.read_bytes()
        result = self.call("inspect")
        self.assertEqual(result["state"], "stopped")
        for key, release_id in self.ids.items():
            self.assertEqual(result[key]["id"], release_id)
            self.assertEqual(result[key]["version"], self.version)
            self.assertEqual(result[key]["data"], "wiggly_" + release_id + "_data")
            self.assertIn("logs app", result[key]["log"])
        self.http.assert_not_called()
        self.running = True
        self.assertEqual(self.call("inspect")["state"], "running")
        self.http.return_value.getresponse.return_value.read.return_value = b'{"ok":true,"version":"different"}'
        problem = self.call("inspect")
        self.assertEqual(problem["state"], "unhealthy")
        self.assertIn("版本", problem["issue"])
        self.assertTrue(all(command[0] in ("config", "ps") for command in self.commands))
        self.probe.assert_not_called()
        self.assertEqual(self.manifest.read_bytes(), before)

    def test_changed_pointers(self):
        self.publish_fixture()
        for action in ["deploy", "resume", "stop", "rollback"]:
            for key in self.ids:
                stale = {**self.ids, key: None}
                with self.assertRaisesRegex(ValueError, "部署版本已变化"):
                    self.call(action, expected=stale)
        self.docker.assert_not_called()
        self.assertEqual(self.commands, [])

    def test_missing_previous_still_allows_stop(self):
        self.publish_fixture()
        self.running = True
        (self.root / self.ids["previous"]).rename(self.home / "archived")
        result = self.call("inspect")
        self.assertEqual(result["state"], "running")
        self.assertEqual(result["previous"]["version"], "无法读取")
        self.assertIn("上一版本", result["issue"])
        self.assertTrue(result["previous"]["unavailable"])
        expected = {key: result[key]["id"] for key in self.ids}
        self.assertEqual(expected, self.ids)
        self.assertEqual(self.call("stop", expected=expected), dict(stopped=True))
        self.assertFalse(self.running)

    def test_reuse(self):
        self.publish_fixture()
        before = self.manifest.read_bytes()
        self.running = True
        self.assertTrue(self.call("resume", expected=self.ids)["reused"])
        self.assertTrue(self.call("deploy", expected=self.ids, files=self.files)["reused"])
        self.assertTrue(all(command[0] in ("config", "ps") for command in self.commands))
        self.probe.assert_not_called()
        self.assertEqual(self.manifest.read_bytes(), before)
        # The version text still matches, but a manually edited file no longer does.
        (self.root / self.ids["active"] / "custom/validate.mjs").write_text("changed")
        with patch.object(remote.Release, "write", side_effect=RuntimeError("new release")):
            with self.assertRaisesRegex(RuntimeError, "new release"):
                self.call("deploy", expected=self.ids, files=self.files)

    def test_resume(self):
        self.publish_fixture()
        before = self.manifest.read_bytes()
        self.plan["sql"] = ["CREATE TABLE unexpected"]
        with self.assertRaisesRegex(ValueError, "数据库不匹配"):
            self.call("resume", expected=self.ids)
        self.assertFalse(self.running)
        self.plan["sql"] = []
        result = self.call("resume", expected=self.ids)
        self.assertEqual(result["version"], self.version)
        self.assertTrue(self.running)
        self.assertEqual(sum(command[0] == "up" for command in self.commands), 1)
        self.assertEqual(self.manifest.read_bytes(), before)

    def test_unhealthy_does_not_replace_service(self):
        self.publish_fixture()
        before = self.manifest.read_bytes()
        self.http.return_value.getresponse.return_value.status = 503
        for running in [True, False]:
            self.running = running
            with self.assertRaisesRegex(RuntimeError, "健康检查"):
                self.call("resume", expected=self.ids)
            self.assertEqual(self.running, running)
        self.assertEqual(self.manifest.read_bytes(), before)

    def test_ownership(self):
        self.publish_fixture()
        self.docker.side_effect = None
        self.docker.return_value = json.dumps([{"Labels": {
            "com.docker.compose.project": "unrelated", "com.docker.compose.volume": "data"
        }}])
        result = self.call("inspect")
        self.assertEqual(result["state"], "unhealthy")
        self.assertIn("数据卷归属", result["issue"])
        with self.assertRaisesRegex(ValueError, "数据卷归属"):
            self.call("resume")
        self.assertFalse(self.running)
        self.probe.assert_not_called()
        self.http.assert_not_called()


if __name__ == "__main__":
    unittest.main()
