# SPDX-License-Identifier: Apache-2.0
"""crit's one folder (~/.crit, %USERPROFILE%\\.crit, CRIT_HOME): what goes in it, its
permissions, and the move from the old folders."""

from __future__ import annotations

import io
import json
import os
import tempfile
import types
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

from critique_bot import config as cfg


def _fake_os(name: str) -> types.ModuleType:
    """An ``os`` for crit's modules only (pathlib must keep the real one)."""
    fake = types.ModuleType("os")
    fake.__dict__.update(os.__dict__)
    fake.name = name
    return fake


_LOCAL = {"backend": "local", "url": "http://127.0.0.1:8080", "model": "qwen"}


class _Home(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.home = self.root / "home"
        self.home.mkdir()
        env = {
            "HOME": str(self.home), "USERPROFILE": str(self.home), "CRIT_HOME": "",
            "XDG_CONFIG_HOME": str(self.home / ".config"), "APPDATA": str(self.home / "AppData" / "Roaming"),
            "LOCALAPPDATA": str(self.home / "AppData" / "Local"), "CRITIQUE_CONFIG_FILE": "",
            "CRITIQUE_CONFIG": "",
        }
        patcher = patch.dict(os.environ, env)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._tmp.cleanup)
        system = patch.object(cfg, "system_company_config_path", lambda: self.root / "etc" / "critique-bot" / "crit.json")
        system.start()
        self.addCleanup(system.stop)
        cfg._MIGRATED = False
        self.addCleanup(setattr, cfg, "_MIGRATED", False)
        from critique_bot import egress

        policy = egress.policy()
        self.addCleanup(setattr, egress, "_policy", policy)
        self.crit = self.home / ".crit"


class LayoutTests(_Home):
    def test_everything_is_in_one_folder(self) -> None:
        self.assertEqual(cfg.crit_home(), self.crit)
        self.assertEqual(cfg.user_config_path(), self.crit / "config.json")
        self.assertEqual(cfg.company_cache_path(), self.crit / "cache" / "config-file.cache.json")

    def test_crit_home_moves_it(self) -> None:
        with patch.dict(os.environ, {"CRIT_HOME": str(self.root / "elsewhere")}):
            self.assertEqual(cfg.user_config_path(), self.root / "elsewhere" / "config.json")

    def test_windows_uses_userprofile(self) -> None:
        with patch.object(cfg, "os", _fake_os("nt")), patch.dict(os.environ, {"USERPROFILE": str(self.root / "Users" / "me")}):
            self.assertEqual(cfg.crit_home(), self.root / "Users" / "me" / ".crit")
            self.assertEqual(cfg.user_config_path(), self.root / "Users" / "me" / ".crit" / "config.json")

    @unittest.skipIf(os.name == "nt", "POSIX permissions")
    def test_private_permissions(self) -> None:
        cfg.write_config_file(cfg.user_config_path(), {"backend": "local"})
        self.assertEqual(self.crit.stat().st_mode & 0o777, 0o700)
        self.assertEqual(cfg.user_config_path().stat().st_mode & 0o777, 0o600)
        cfg.write_config_file(cfg.company_cache_path(), {})
        self.assertEqual((self.crit / "cache").stat().st_mode & 0o777, 0o700)


class MigrationTests(_Home):
    def _old(self) -> Path:
        # The old folder this OS really used: ~/.config/critique-bot, or %APPDATA%\critique-bot.
        old = cfg.legacy_config_dir()
        (old / ".edge-profile" / "Default").mkdir(parents=True)
        (old / ".edge-profile" / "Default" / "Cookies").write_text("c")
        (old / "config.json").write_text(json.dumps(_LOCAL))
        (old / "config-file.cache.json").write_text("{}")
        return old

    def _migrate(self) -> tuple[bool, list[str]]:
        said: list[str] = []
        return cfg.migrate_legacy_files(said.append), said

    def test_config_and_cache_move_once(self) -> None:
        old = self._old()
        moved, said = self._migrate()
        self.assertTrue(moved)
        self.assertEqual(said, [f"Moved crit's files to {self.crit}."])
        self.assertEqual(json.loads((self.crit / "config.json").read_text()), _LOCAL)
        self.assertTrue((self.crit / "cache" / "config-file.cache.json").is_file())
        self.assertFalse((old / "config.json").exists())
        # The old browser profile is not crit's to carry over any more: it stays where it was.
        self.assertTrue((old / ".edge-profile" / "Default" / "Cookies").is_file())
        self.assertFalse((self.crit / "browser-profile").exists())
        if os.name != "nt":
            self.assertEqual(self.crit.stat().st_mode & 0o777, 0o700)
            self.assertEqual((self.crit / "config.json").stat().st_mode & 0o777, 0o600)
        cfg._MIGRATED = False
        self.assertEqual(self._migrate(), (False, []))  # nothing left to move

    def test_windows_old_folders(self) -> None:
        appdata = self.home / "AppData" / "Roaming" / "critique-bot"
        appdata.mkdir(parents=True)
        (appdata / "config.json").write_text("{}")
        with patch.object(cfg, "os", _fake_os("nt")):
            moved, said = self._migrate()
        self.assertTrue(moved)
        self.assertTrue((self.crit / "config.json").is_file())
        self.assertFalse((appdata / "config.json").exists())

    def test_nothing_happens_when_the_new_config_exists(self) -> None:
        self._old()
        cfg.write_config_file(cfg.user_config_path(), {"backend": "local"})
        self.assertEqual(self._migrate(), (False, []))
        self.assertEqual(json.loads(cfg.user_config_path().read_text()), {"backend": "local"})

    def test_the_command_line_moves_them_without_a_word(self) -> None:
        self._old()
        from critique_bot.cli import _migrate_legacy_files

        err = io.StringIO()
        with redirect_stderr(err):
            _migrate_legacy_files()
        self.assertEqual(err.getvalue(), "")
        self.assertIn(f"Moved crit's files to {self.crit}.", __import__("critique_bot.log", fromlist=["x"]).log_file_path().read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
