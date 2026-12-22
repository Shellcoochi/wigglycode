# Copyright (c) Microsoft Corporation. All rights reserved.
# Licensed under the MIT License. See License.txt in the project root for license information.

"""One SSH invocation owns one locked change to a single Linux Compose target."""

import base64
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import socket
import subprocess
import sys
import uuid


def log(message):
    print(message, file=sys.stderr, flush=True)


def docker(directory, *args, port=None):
    """Run commands on the local Linux daemon without a shell or an inherited Compose project."""
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()))
    if port is not None:
        env["PORT"] = str(port)
    result = subprocess.run(
        ["docker", "--context", "default", *args], cwd=directory, env=env,
        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=600,
    )
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip()[-2000:] or "Docker 执行失败")
    return result.stdout.strip()


def probe(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as error:
            raise RuntimeError(f"远端端口 {port} 不可用 · {error}") from error


class Release:
    """Each release has a separate Compose project, image and SQLite volume."""

    def __init__(self, root, port, release_id):
        if not re.fullmatch("[0-9a-f]{32}", release_id):
            raise ValueError("无效的远端版本目录")
        self.directory = root / release_id
        self.version = None
        self.port = port
        self.project = "wiggly_" + release_id
        self.volume = self.project + "_data"
        self.url = f"http://127.0.0.1:{port}"

    def compose(self, *args):
        return docker(
            self.directory, "compose", "--env-file", "/dev/null", "-p", self.project,
            "-f", "compose.yaml", *args, port=self.port,
        )

    def source_path(self, name):
        path = self.directory / name
        if Path(name).is_absolute() or ".." in Path(name).parts or path.is_symlink() or path.parent.is_symlink():
            raise ValueError("无效的发布路径")
        return path

    def write(self, files):
        self.directory.mkdir()
        for name, contents in files.items():
            path = self.source_path(name)
            path.parent.mkdir(exist_ok=True)
            # The parent release directory remains private. Inside the image USER node reads these files.
            if path.parent != self.directory:
                path.parent.chmod(0o755)
            with path.open("x", encoding="utf8") as handle:
                handle.write(contents)
            path.chmod(0o644)
        digest = hashlib.sha256((self.directory / "compose.yaml").read_bytes()).hexdigest()
        (self.directory / ".compose.sha256").write_text(digest)
        self.check()

    def matches(self, files):
        """A build identifier alone does not prove that the deployed files are unchanged."""
        if files["version.txt"].strip() != self.version:
            return False
        for name, contents in files.items():
            path = self.source_path(name)
            if not path.is_file() or path.read_bytes() != contents.encode("utf8"):
                return False
        return True

    def details(self):
        """Retain the manifest ID for confirmation even if a release directory has gone missing."""
        config = shlex.quote(str(self.directory / "compose.yaml"))
        return dict(id=self.directory.name, version=self.version or "无法读取", data=self.volume,
                    log=f"docker compose -p {self.project} -f {config} logs app")

    def check(self):
        if self.directory.is_symlink() or not self.directory.is_dir():
            raise ValueError("版本目录无效")
        for name in ["version.txt", "project-id.txt", ".compose.sha256", "compose.yaml"]:
            file = self.directory / name
            if file.is_symlink() or not file.is_file():
                raise ValueError("缺少发布文件 · " + name)
        if (self.directory / "project-id.txt").read_text().strip() != self.directory.parent.name:
            raise ValueError("远端版本属于其他工程")
        self.version = (self.directory / "version.txt").read_text().strip()
        if not self.version:
            raise ValueError("发布版本为空")
        digest = hashlib.sha256((self.directory / "compose.yaml").read_bytes()).hexdigest()
        if digest != (self.directory / ".compose.sha256").read_text():
            raise ValueError("远端 Compose 配置已被修改")
        config = json.loads(self.compose("config", "--format", "json"))
        app = config["services"]["app"]
        binding = app["ports"][0]
        if binding["host_ip"] != "127.0.0.1" or int(binding["published"]) != self.port or binding["target"] != 3000:
            raise ValueError("Compose 端口与目标不符")
        mount = app["volumes"][0]
        if (mount["type"] != "volume" or mount["source"] != "data" or mount["target"] != "/app/data"
                or config["volumes"]["data"]["name"] != self.volume):
            raise ValueError("Compose 数据卷配置与发布记录不符")

    def check_volume(self):
        info = json.loads(docker(self.directory, "volume", "inspect", self.volume))[0]
        labels = info["Labels"]
        if labels["com.docker.compose.project"] != self.project or labels["com.docker.compose.volume"] != "data":
            raise ValueError("数据卷归属与发布记录不符")

    def check_snapshot(self):
        """A missing SQLite file must not be treated as an empty first-time installation."""
        self.check_volume()
        plan = self.plan()
        if plan["sql"] or plan["blocked"]:
            raise ValueError("部署版本与其数据库不匹配，请检查远端数据卷")

    def run(self, *args, previous=None):
        options = ["run", "--rm", "--no-deps", "--pull", "never", "-T"]
        if previous:
            options += ["-v", previous.volume + ":/snapshot:ro"]
        return self.compose(*options, "app", "node", *args)

    def plan(self, previous=None):
        """Run the candidate against a read-only mount of the previous database."""
        if previous:
            output = self.compose("run", "--rm", "--no-deps", "--pull", "never", "-T", "-v", previous.volume + ":/snapshot:ro",
                                  "-e", "DATA_DIR=/snapshot", "app", "node", "server.mjs", "--plan")
        else:
            output = self.run("server.mjs", "--plan")
        return json.loads(output)

    def migrate(self, previous):
        if previous:
            log("正在复制历史数据库 · " + previous.volume)
            self.run("--input-type=module", "-e", """
                import { DatabaseSync, backup } from 'node:sqlite';
                import { existsSync } from 'node:fs';
                const file = '/app/data/app.sqlite';
                if (existsSync(file)) throw new Error('新版本数据卷已存在数据库');
                using db = new DatabaseSync('/snapshot/app.sqlite', { readOnly: true });
                await backup(db, file);
            """, previous=previous)
        log("正在迁移 · " + self.volume)
        self.run("server.mjs", "--migrate")

    def running(self):
        return bool(self.compose("ps", "-q", "--status", "running", "app"))

    def stop(self):
        self.compose("stop", "--timeout", "30", "app")
        if self.running():
            raise RuntimeError("服务仍在运行，已取消切换")

    def health(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", "/health")
            response = conn.getresponse()
            data = json.loads(response.read())
            if response.status != 200 or data.get("ok") is not True or data.get("version") != self.version:
                raise RuntimeError("服务健康检查或版本校验失败")
        finally:
            conn.close()
        return dict(url=self.url, port=self.port, version=self.version)

    def start(self):
        log("启动容器并检查版本 · " + self.version)
        self.compose("up", "-d", "--no-build", "--no-recreate", "--pull", "never", "--wait", "--wait-timeout", "75", "app")
        self.check_volume()
        return self.health()

    def resume(self):
        """A stopped deployment must already have an image and a compatible SQLite snapshot."""
        if not self.compose("images", "-q", "app"):
            raise ValueError("当前版本的容器镜像不存在，请重新发布")
        self.check_snapshot()
        probe(self.port)
        try:
            return self.start()
        except Exception:
            self.stop()
            raise


def inspect_deployment(root, port, state):
    """Inspect ownership, volumes, process state and HTTP health without running a helper container."""
    if not state.get("active"):
        return dict(state="unpublished")
    result = {}
    issues = []
    for key, label in [("active", "当前版本"), ("previous", "上一版本")]:
        if not state.get(key):
            continue
        release = Release(root, port, state[key])
        try:
            release.check()
            release.check_volume()
            if key == "active":
                if release.running():
                    release.health()
                    result["state"] = "running"
                else:
                    result["state"] = "stopped"
        except Exception as error:
            result[key] = dict(release.details(), unavailable=True)
            if key == "active":
                result["state"] = "unhealthy"
            issues.append(f"{label} · {error}")
        else:
            result[key] = release.details()
    if issues:
        result["issue"] = "\n".join(issues)
    return result


def save(path, state):
    pending = path.with_suffix("." + uuid.uuid4().hex)
    with pending.open("x") as handle:
        json.dump(state, handle)
    pending.replace(path)


def activate(path, state, current, candidate, running, rollback):
    """Commit the new pointer last. Never migrate, truncate or delete a previous release's volume."""
    if running:
        current.stop()
    starting = False
    try:
        if not rollback:
            candidate.migrate(current)
        starting = True
        result = candidate.start()
        save(path, dict(state, active=candidate.directory.name, previous=state.get("active")))
        return result
    except Exception as failure:
        log("版本切换失败 · " + str(failure))
        try:
            if starting:
                candidate.stop()
            if running:
                current.start()
                log("已恢复原应用和原数据库 · " + current.version)
        except Exception as recovery:
            raise RuntimeError(f"{failure}，原版本恢复失败 · {recovery}") from recovery
        raise


def check_expected(request, state):
    """Compare both release IDs: different snapshots can have identical build versions."""
    if "expected" in request and request["expected"] != {k: state.get(k) for k in ("active", "previous")}:
        raise ValueError("部署版本已变化，请刷新状态后重试")


def deliver(root, request):
    action, port = request["action"], request["port"]
    path = root / ".wiggly-deploy.json"
    if path.is_symlink():
        raise ValueError("部署记录不能是链接")
    if path.exists():
        state = json.loads(path.read_text())
        if state["projectId"] != root.name or state["port"] != port:
            raise ValueError("远端工程或端口与当前目标不符")
        if state.get("previous") and (not state.get("active") or state["previous"] == state["active"]):
            raise ValueError("部署记录中的当前版本与历史版本不匹配")
    else:
        if any(root.iterdir()):
            raise ValueError("远端目录包含其他文件，拒绝发布")
        state = dict(projectId=root.name, port=port)

    check_expected(request, state)
    if action == "inspect":
        return inspect_deployment(root, port, state)
    if action in ("resume", "stop") and not state.get("active"):
        raise ValueError("远端尚未发布")

    log(f"正在检查 Docker Compose 和端口 {port}")
    docker(root, "compose", "version")
    docker(root, "info", "--format", "{{.ServerVersion}}")
    current = None
    if state.get("active"):
        current = Release(root, port, state["active"])
        current.check()
    if action == "stop":
        current.stop()
        return dict(stopped=True)
    running = current and current.running()
    if action == "resume" and not running:
        return current.resume()
    if running and (action == "resume" or action == "deploy" and current.matches(request["files"])):
        current.check_volume()
        return dict(current.health(), reused=True)
    if current:
        current.check_snapshot()
    if running:
        current.health()
    else:
        probe(port)

    if action == "rollback":
        if not state.get("previous"):
            raise ValueError("尚无可恢复的历史版本")
        previous = Release(root, port, state["previous"])
        previous.check()
        previous.check_snapshot()
        return activate(path, state, current, previous, running, True)

    if action == "deploy" and not path.exists():
        save(path, state)
    candidate = Release(root, port, uuid.uuid4().hex)
    prepared = False
    try:
        candidate.write(request["files"])
        prepared = True
        log("正在构建独立版本 · " + candidate.version)
        candidate.compose("build", "app")
        plan = candidate.plan(current)
        if action == "preflight":
            return plan
        if plan["blocked"]:
            raise ValueError("\n".join(plan["blocked"]))
        log("远端日志 · " + candidate.details()["log"])
        return activate(path, state, current, candidate, running, False)
    finally:
        # Only throwaway preflight projects can be removed. They have never accepted writes.
        if action == "preflight":
            try:
                if prepared:
                    candidate.compose("down", "--volumes", "--rmi", "local")
            finally:
                shutil.rmtree(candidate.directory)


def main(request):
    try:
        os.umask(0o077)
        project = request["projectId"]
        if not re.fullmatch("[A-Za-z0-9_-]+", project) or not 1 <= request["port"] <= 65535:
            raise ValueError("无效的远端目标")
        if request["action"] not in ("inspect", "preflight", "deploy", "rollback", "resume", "stop"):
            raise ValueError("无效的远端操作")
        root = Path.home() / ".wiggly" / project
        if root.parent.is_symlink() or root.is_symlink():
            raise ValueError("拒绝发布到符号链接")
        if not root.exists():
            check_expected(request, {})
            if request["action"] == "inspect":
                print(json.dumps(dict(state="unpublished")))
                return
            if request["action"] not in ("preflight", "deploy"):
                raise ValueError("远端尚未发布")
            root.mkdir(parents=True, exist_ok=True)
        lock = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = deliver(root, request)
        finally:
            os.close(lock)
        print(json.dumps(result))
    except Exception as error:
        log(str(error))
        sys.exit(1)
