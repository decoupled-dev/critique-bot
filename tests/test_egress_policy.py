# SPDX-License-Identifier: Apache-2.0
"""Strict egress (the default): crit reaches the model server and allowed_hosts, nothing else."""

from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

from critique_bot import egress
from critique_bot.config import ConfigError, load_config

MODEL_URL = "http://gpu.corp.example:8080"


def _write_config(folder: Path, **extra) -> Path:
    data = {"backend": "local", "url": MODEL_URL, "allowed_hosts": ["gpu.corp.example"], "model": "m", **extra}
    path = folder / "config.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


class _PolicyReset(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = egress.policy()
        self._env = patch.dict(os.environ, {k: "" for k in ("CRITIQUE_EGRESS", "CRITIQUE_CHAT_URL", "CRIT_EGRESS", "CRIT_URL")})
        self._env.start()
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name)

    def tearDown(self) -> None:
        egress._policy = self._saved
        self._env.stop()
        self.tmp.cleanup()


class ConfigTest(_PolicyReset):
    def test_strict_is_the_default(self) -> None:
        config = load_config(_write_config(self.folder))
        self.assertEqual(config.egress, "strict")
        policy = egress.policy()
        self.assertTrue(policy.strict and policy.configured)
        self.assertEqual(policy.model_host, "gpu.corp.example")
        self.assertEqual(policy.hosts(), ("gpu.corp.example",))
        self.assertTrue(policy.permits("gpu.corp.example"))
        self.assertFalse(policy.permits("cdn.anything.example"))

    def test_the_model_host_comes_from_the_model_url(self) -> None:
        path = self.folder / "config.json"
        path.write_text(json.dumps({"backend": "local", "url": "http://127.0.0.1:9000"}), encoding="utf-8")
        load_config(path)
        self.assertEqual(egress.policy().model_host, "127.0.0.1")

    def test_open_is_an_explicit_choice(self) -> None:
        config = load_config(_write_config(self.folder, egress="open"))
        self.assertEqual(config.egress, "open")
        self.assertTrue(egress.policy().permits("cdn.anything.example"))

    def test_bad_value_is_refused(self) -> None:
        with self.assertRaises(ConfigError):
            load_config(_write_config(self.folder, egress="sometimes"))

class PolicyTest(_PolicyReset):
    def test_only_the_model_host_and_allowed_hosts(self) -> None:
        policy = egress.configure("strict", MODEL_URL, ("api.corp.example",))
        self.assertTrue(policy.permits("gpu.corp.example"))
        self.assertTrue(policy.permits("api.corp.example"))
        self.assertTrue(policy.permits("v1.api.corp.example"))
        self.assertTrue(policy.permits("127.0.0.1"))
        for host in ("corp.example", "other.corp.example", "evil.example", "gpu.corp.example.evil.example", ""):
            self.assertFalse(policy.permits(host), host)

    def test_require_explains_what_to_do(self) -> None:
        egress.configure("strict", MODEL_URL)
        with self.assertRaises(PermissionError) as caught:
            egress.require("gitlab.corp.example", "posting to GitLab")
        self.assertIn('"gitlab.corp.example" to allowed_hosts', str(caught.exception))


class GitLabTest(_PolicyReset):
    def test_gitlab_host_must_be_allowed(self) -> None:
        from critique_bot import gitlab

        egress.configure("strict", MODEL_URL)
        with self.assertRaises(gitlab.GitLabError) as caught:
            gitlab._require_safe_url("https://gitlab.corp.example/api/v4/projects/1")
        self.assertIn("allowed_hosts", str(caught.exception))
        egress.configure("strict", MODEL_URL, ("gitlab.corp.example",))
        gitlab._require_safe_url("https://gitlab.corp.example/api/v4/projects/1")
        # gitlab.base_url's host is reachable by the GitLab client, but is not one of the policy's hosts.
        egress.configure("strict", MODEL_URL, gitlab_url="https://gitlab.corp.example")
        gitlab._require_safe_url("https://gitlab.corp.example/api/v4/projects/1")
        self.assertNotIn("gitlab.corp.example", egress.policy().hosts())


class AgentSettingsTest(_PolicyReset):
    def test_strict_forces_offline_and_no_fetch(self) -> None:
        from critique_bot.agent import effective_settings

        egress.configure("strict", MODEL_URL)
        settings = effective_settings({"offline": False, "web_fetch": True, "network_commands": "ask", "theme": "x"})
        self.assertEqual(settings, {"offline": True, "web_fetch": False, "network_commands": "block", "theme": "x"})
        egress.configure("open", MODEL_URL)
        self.assertEqual(effective_settings({"web_fetch": True}), {"web_fetch": True})


class FriendlyErrorsTest(unittest.TestCase):
    def test_unexpected_failure_is_one_plain_sentence(self) -> None:
        from critique_bot import cli

        err = io.StringIO()
        with patch.object(cli, "_main", side_effect=RuntimeError("disk on fire")), redirect_stderr(err):
            code = cli.main(["anything"])
        self.assertEqual(code, 1)
        self.assertIn("crit stopped: disk on fire", err.getvalue())
        self.assertNotIn("Traceback", err.getvalue())

    def test_interrupt_says_stopped(self) -> None:
        from critique_bot import cli

        err = io.StringIO()
        with patch.object(cli, "_main", side_effect=KeyboardInterrupt), redirect_stderr(err):
            self.assertEqual(cli.main([]), 130)
        self.assertIn("Stopped.", err.getvalue())


if __name__ == "__main__":
    unittest.main()
