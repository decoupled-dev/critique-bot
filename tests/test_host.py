# SPDX-License-Identifier: Apache-2.0
"""crit host: projects under one root, the crit serve routes per project, the page and the token."""

from __future__ import annotations

import os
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


if __name__ == "__main__":
    unittest.main()
