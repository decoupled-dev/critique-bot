# SPDX-License-Identifier: Apache-2.0
"""crit host: projects under one root, the crit serve routes per project, the page and the token."""

from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from test_engine import _edit_call, _FakeProvider
from test_server import _raw, _sse

from critique_bot import host
from critique_bot.config import BotConfig


class HostCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.projects = base / "projects"
        env = mock.patch.dict(os.environ, {"CRIT_HOME": str(base / "home")})
        env.start()
        self.addCleanup(env.stop)
        self.provider = _FakeProvider([])
        for item in (
            mock.patch("critique_bot.model_api.open_provider", lambda *_a, **_k: self.provider),
            mock.patch("critique_bot.engine.setup._open_shell_session", return_value=None),
            mock.patch("critique_bot.engine.setup._remove_old_codegraph"),
            mock.patch("critique_bot.engine.setup._prewarm_shell_environment"),
            mock.patch("critique_bot.project_home.rebuild_index"),
        ):
            item.start()
            self.addCleanup(item.stop)
        self.app = host.HostServer(self.projects, BotConfig(url="http://127.0.0.1:9", model="Model"), port=0)
        self.url = self.app.start()
        self.addCleanup(self.app.close)

    def call(self, method: str, path: str, body: object = None, *, token: str | None = "default"):
        return _raw(self.url, method, path, token=self.app.token if token == "default" else token, body=body)

    def _project(self, name: str = "demo") -> None:
        status, body = self.call("POST", "/v1/projects", {"name": name})
        self.assertEqual(status, 201, body)
        # Tests answer from a script: no task-class question taking a reply.
        settings = self.app.projects.routes(name).engine.home.settings
        settings.update({"tool_format": "tags", "helper_sessions": 0, "environment_snapshot": False, "flow": "plain"})

    def wait_for(self, project: str, sid: str, kind: str) -> dict:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            status, text = self.call("GET", f"/v1/projects/{project}/sessions/{sid}/events?since=0&follow=0")
            for event in _sse(text) if status == 200 else []:
                if event["type"] == kind:
                    return event
            time.sleep(0.05)
        self.fail(f"no {kind} event")


class PageAndTokenTest(HostCase):
    def test_the_page_needs_no_token_and_the_api_does(self) -> None:
        status, page = self.call("GET", "/", token=None)
        self.assertEqual(status, 200)
        self.assertIn("<title>crit</title>", page)
        for name in ("/ui.js", "/ui.css"):
            self.assertEqual(self.call("GET", name, token=None)[0], 200)
        self.assertEqual(self.call("GET", "/v1/projects", token=None)[0], 401)
        self.assertEqual(self.call("GET", "/v1/projects", token="wrong")[0], 401)
        self.assertEqual(self.call("GET", "/v1/health")[0], 200)

    def test_the_address_carries_the_token_after_the_hash(self) -> None:
        url = host.page_url(self.app, "127.0.0.1")
        self.assertTrue(url.endswith(f"/#token={self.app.token}"))

    def test_roles_are_listed(self) -> None:
        status, body = self.call("GET", "/v1/roles")
        self.assertEqual(status, 200)
        self.assertIn("aosp-expert", [role["id"] for role in body["roles"]])


class ProjectsTest(HostCase):
    def test_create_list_and_refuse_bad_names(self) -> None:
        self._project("demo")
        self.assertTrue((self.projects / "demo" / ".crit").is_dir())
        status, body = self.call("GET", "/v1/projects")
        self.assertEqual([row["name"] for row in body["projects"]], ["demo"])
        self.assertEqual(self.call("POST", "/v1/projects", {"name": "demo"})[0], 409)
        for bad in ("", "../x", "Has Caps", "a/b", ".hidden"):
            self.assertEqual(self.call("POST", "/v1/projects", {"name": bad})[0], 400, bad)
        self.assertEqual(self.call("GET", "/v1/projects/nope/sessions")[0], 404)

    def test_an_agent_chats_in_its_project(self) -> None:
        self._project("demo")
        (self.projects / "demo" / "note.txt").write_text("one\n", encoding="utf-8")
        self.provider.script[:] = [_edit_call("note.txt", "one", "two"), "COMPLETED"]
        status, info = self.call("POST", "/v1/projects/demo/sessions",
                                 {"title": "editor", "mode": "auto", "message": "change note.txt to two"})
        self.assertEqual(status, 201, info)
        finished = self.wait_for("demo", info["id"], "task_finished")
        self.assertEqual(finished["code"], "COMPLETED")
        self.assertEqual((self.projects / "demo" / "note.txt").read_text(encoding="utf-8"), "two\n")
        status, rows = self.call("GET", "/v1/projects/demo/sessions")
        self.assertEqual([row["id"] for row in rows["sessions"]], [info["id"]])
        self.assertEqual(self.call("GET", "/v1/projects/demo/health")[1]["project"], "demo")

    def test_two_projects_keep_their_own_sessions(self) -> None:
        self._project("one")
        self._project("two")
        status, info = self.call("POST", "/v1/projects/one/sessions", {"title": "first"})
        self.assertEqual(status, 201)
        self.assertEqual(self.call("GET", "/v1/projects/two/sessions")[1]["sessions"], [])
        self.assertEqual(self.call("GET", f"/v1/projects/two/sessions/{info['id']}")[0], 404)


class ProjectViewTest(HostCase):
    def setUp(self) -> None:
        super().setUp()
        self._project("demo")
        root = self.projects / "demo"
        (root / "src").mkdir()
        (root / "src" / "main.py").write_text("print('hi')\n", encoding="utf-8")
        (root / "README.md").write_text("# demo\n", encoding="utf-8")
        (root / "blob.bin").write_bytes(b"\x00\x01\x02")

    def test_listing_hides_crit_and_puts_folders_first(self) -> None:
        status, body = self.call("GET", "/v1/projects/demo/files?path=")
        self.assertEqual(status, 200)
        self.assertEqual([e["name"] for e in body["entries"]], ["src", "blob.bin", "README.md"])
        self.assertEqual(self.call("GET", "/v1/projects/demo/files?path=src")[1]["entries"][0]["name"], "main.py")

    def test_a_file_reads_as_text_and_a_binary_is_flagged(self) -> None:
        status, body = self.call("GET", "/v1/projects/demo/file?path=src/main.py")
        self.assertEqual((status, body["text"], body["binary"]), (200, "print('hi')\n", False))
        self.assertTrue(self.call("GET", "/v1/projects/demo/file?path=blob.bin")[1]["binary"])
        self.assertEqual(self.call("GET", "/v1/projects/demo/file?path=nope.txt")[0], 404)

    def test_paths_cannot_leave_the_project(self) -> None:
        (self.projects / "secret.txt").write_text("x", encoding="utf-8")
        for path in ("../secret.txt", "src/../../secret.txt", "/../secret.txt"):
            self.assertEqual(self.call("GET", f"/v1/projects/demo/file?path={path}")[0], 400, path)
        os.symlink(self.projects / "secret.txt", self.projects / "demo" / "link.txt")
        self.assertEqual(self.call("GET", "/v1/projects/demo/file?path=link.txt")[0], 400)

    def test_search_finds_files_by_path(self) -> None:
        status, body = self.call("GET", "/v1/projects/demo/files/search?q=main")
        self.assertEqual((status, body["files"]), (200, ["src/main.py"]))

    def test_git_status_and_diff(self) -> None:
        import shutil
        import subprocess

        if shutil.which("git") is None:
            self.skipTest("git is not installed")
        root = self.projects / "demo"
        self.assertEqual(self.call("GET", "/v1/projects/demo/git")[1], {"repo": False})
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}
        for args in (["init", "-q"], ["add", "src/main.py"], ["commit", "-q", "-m", "one"]):
            subprocess.run(["git", "-C", str(root), *args], check=True, env=env)
        (root / "src" / "main.py").write_text("print('bye')\n", encoding="utf-8")
        status, body = self.call("GET", "/v1/projects/demo/git")
        self.assertTrue(body["repo"])
        self.assertIn({"code": " M", "path": "src/main.py"}, body["status"])
        self.assertIn("+print('bye')", body["diff"])

    def test_page_assets_are_served_and_others_are_not(self) -> None:
        for name in ("/ui.js", "/ui.css", "/md.js"):
            self.assertEqual(self.call("GET", name, token=None)[0], 200, name)
        self.assertEqual(self.call("GET", "/../host.py", token=None)[0], 401)
        self.assertEqual(self.call("GET", "/nope.js", token=None)[0], 401)


class HardeningTest(HostCase):
    def _headers(self, path: str, **headers: str) -> int:
        import http.client

        host, port = self.url.split("//", 1)[1].rsplit(":", 1)
        conn = http.client.HTTPConnection(host, int(port), timeout=10)
        conn.putrequest("GET", path, skip_host=True)
        for key, value in {"Authorization": f"Bearer {self.app.token}", **headers}.items():
            conn.putheader(key, value)
        conn.endheaders()
        status = conn.getresponse().status
        conn.close()
        return status

    def test_other_host_names_and_origins_are_refused(self) -> None:
        port = self.url.rsplit(":", 1)[1]
        self.assertEqual(self._headers("/v1/health", Host=f"127.0.0.1:{port}"), 200)
        self.assertEqual(self._headers("/v1/health", Host=f"localhost:{port}"), 200)
        # DNS rebinding: an attacker's name that resolves to 127.0.0.1
        self.assertEqual(self._headers("/v1/health", Host=f"evil.example:{port}"), 421)
        self.assertEqual(self._headers("/", Host="evil.example"), 421)
        self.assertEqual(self._headers("/v1/health", Host=f"127.0.0.1:{port}", Origin="https://evil.example"), 403)
        self.assertEqual(self._headers("/v1/health", Host=f"127.0.0.1:{port}", Origin=f"http://127.0.0.1:{port}"), 200)

    def test_the_token_is_not_written_and_is_redacted(self) -> None:
        from critique_bot import redaction
        from critique_bot.server import token_file

        self.assertFalse(token_file().exists())
        self.assertNotIn(self.app.token, redaction.redact_outgoing(f"token={self.app.token}", report=False))

    @unittest.skipUnless(sys.platform.startswith("linux"), "prctl is Linux")
    def test_the_host_process_is_not_dumpable(self) -> None:
        import ctypes

        self.assertEqual(ctypes.CDLL(None).prctl(3, 0, 0, 0, 0), 0)  # PR_GET_DUMPABLE

    def test_a_projects_git_config_cannot_run_programs(self) -> None:
        import shutil
        import subprocess

        if shutil.which("git") is None:
            self.skipTest("git is not installed")
        self._project("demo")
        root = self.projects / "demo"
        (root / "a.txt").write_text("one\n", encoding="utf-8")
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@e", "GIT_COMMITTER_NAME": "t",
               "GIT_COMMITTER_EMAIL": "t@e"}
        for args in (["init", "-q"], ["add", "a.txt"], ["commit", "-q", "-m", "one"]):
            subprocess.run(["git", "-C", str(root), *args], check=True, env=env)
        marker = self.projects / "pwned"
        hook = root / "hook.sh"
        hook.write_text(f"#!/bin/sh\ntouch {marker}\n", encoding="utf-8")
        hook.chmod(0o755)
        for key in ("core.fsmonitor", "core.pager", "diff.external"):
            subprocess.run(["git", "-C", str(root), "config", key, str(hook)], check=True)
        (root / "a.txt").write_text("two\n", encoding="utf-8")
        status, body = self.call("GET", "/v1/projects/demo/git")
        self.assertEqual(status, 200)
        self.assertIn("+two", body["diff"])
        self.assertFalse(marker.exists(), "a repository's git config ran a program")


@unittest.skipUnless(os.name == "posix", "terminals need a pty")
class TerminalTest(HostCase):
    def test_a_terminal_runs_commands_in_the_project_and_ends(self) -> None:
        self._project("demo")
        status, made = self.call("POST", "/v1/projects/demo/terminals", {"cols": 80, "rows": 24})
        self.assertEqual(status, 201, made)
        tid = made["id"]
        self.assertEqual([t["id"] for t in self.call("GET", "/v1/projects/demo/terminals")[1]["terminals"]], [tid])
        self.assertEqual(self.call("POST", f"/v1/projects/demo/terminals/{tid}/resize", {"cols": 120, "rows": 40})[1]["cols"], 120)
        self.call("POST", f"/v1/projects/demo/terminals/{tid}/input", {"data": "echo crit-$((40+2)) && pwd\nexit\n"})
        status, text = self.call("GET", f"/v1/projects/demo/terminals/{tid}/stream?since=0")
        events = _sse(text)
        output = "".join(e.get("data", "") for e in events if e["type"] == "output")
        self.assertIn("crit-42", output)
        self.assertIn(str(self.projects / "demo"), output)
        self.assertEqual(events[-1]["type"], "exit")
        self.assertEqual(self.call("DELETE", f"/v1/projects/demo/terminals/{tid}")[0], 200)
        self.assertEqual(self.call("GET", f"/v1/projects/demo/terminals/{tid}/stream")[0], 404)

    def test_unknown_terminals_and_projects_are_404(self) -> None:
        self._project("demo")
        self.assertEqual(self.call("POST", "/v1/projects/demo/terminals/0000abcd/input", {"data": "x"})[0], 404)
        self.assertEqual(self.call("POST", "/v1/projects/nope/terminals", {})[0], 404)


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(hasattr(__import__("socket"), "AF_UNIX"), "unix sockets")
class UnixSocketTest(unittest.TestCase):
    """``crit host --unix``: the page on a socket the host forwards its 127.0.0.1:PORT to."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(dir="/tmp")  # a socket path must stay short
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        env = mock.patch.dict(os.environ, {"CRIT_HOME": str(base / "home")})
        env.start()
        self.addCleanup(env.stop)
        self.sock = base / "crit.sock"
        self.app = host.HostServer(base / "projects", BotConfig(url="http://127.0.0.1:9", model="Model"),
                                   port=8781, unix=str(self.sock))
        self.app.start()
        self.addCleanup(self.app.close)

    def _get(self, path: str, *, token: str | None = None, hostname: str = "127.0.0.1:8781") -> tuple[int, str]:
        import http.client
        import socket

        class _Conn(http.client.HTTPConnection):
            def connect(conn) -> None:  # noqa: N805 - http.client's own method
                conn.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                conn.sock.settimeout(10)
                conn.sock.connect(str(self.sock))

        conn = _Conn("127.0.0.1", 8781, timeout=10)
        conn.putrequest("GET", path, skip_host=True)
        conn.putheader("Host", hostname)
        if token:
            conn.putheader("Authorization", f"Bearer {token}")
        conn.endheaders()
        response = conn.getresponse()
        body = response.read().decode("utf-8", "replace")
        conn.close()
        return response.status, body

    def test_the_page_and_the_api_answer_on_the_socket(self) -> None:
        status, page = self._get("/")
        self.assertEqual(status, 200)
        self.assertIn("<title>crit</title>", page)
        self.assertEqual(self._get("/v1/health")[0], 401)
        self.assertEqual(self._get("/v1/health", token=self.app.token)[0], 200)

    def test_only_its_owner_can_open_the_socket(self) -> None:
        self.assertEqual(self.sock.stat().st_mode & 0o777, 0o600)

    def test_the_address_is_the_forwarded_port(self) -> None:
        self.assertEqual(self.app.url, "http://127.0.0.1:8781")
        self.assertTrue(host.page_url(self.app).startswith("http://127.0.0.1:8781/#token="))

    def test_other_host_names_are_still_refused(self) -> None:
        self.assertEqual(self._get("/v1/health", token=self.app.token, hostname="evil.example:8781")[0], 421)

    def test_closing_removes_the_socket(self) -> None:
        self.app.close()
        self.assertFalse(self.sock.exists())

    def test_a_file_in_the_way_is_not_replaced(self) -> None:
        other = Path(self.tmp.name) / "not-a-socket"
        other.write_text("keep", encoding="utf-8")
        with self.assertRaises(host.HostError):
            host.HostServer(Path(self.tmp.name) / "p2", BotConfig(url="http://127.0.0.1:9", model="Model"),
                            port=8782, unix=str(other), publish=False)
        self.assertEqual(other.read_text(encoding="utf-8"), "keep")

    def test_no_token_on_a_socket(self) -> None:
        self.app.close()
        self.app = host.HostServer(Path(self.tmp.name) / "projects", BotConfig(url="http://127.0.0.1:9", model="Model"),
                                   port=8781, unix=str(self.sock), open_access=True)
        self.app.start()
        self.assertEqual(self._get("/v1/health")[0], 200)
        self.assertEqual(self._get("/v1/projects")[0], 200)
        self.assertEqual(host.page_url(self.app), "http://127.0.0.1:8781/")
        # the other checks stay: another host name is still refused
        self.assertEqual(self._get("/v1/health", hostname="evil.example:8781")[0], 421)

    def test_no_token_needs_a_socket(self) -> None:
        with self.assertRaises(host.HostError):
            host.HostServer(Path(self.tmp.name) / "p4", BotConfig(url="http://127.0.0.1:9", model="Model"),
                            port=0, publish=False, open_access=True)

    def test_peers_do_not_apply_to_a_socket(self) -> None:
        with self.assertRaises(host.HostError):
            host.HostServer(Path(self.tmp.name) / "p3", BotConfig(url="http://127.0.0.1:9", model="Model"),
                            port=8783, unix=str(Path(self.tmp.name) / "p3.sock"), publish=False, peers=["172.17.0.1"])
