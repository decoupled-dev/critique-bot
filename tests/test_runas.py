# SPDX-License-Identifier: Apache-2.0
"""runas: every program crit host starts runs as the agents' user (the crit-gpu container)."""

from __future__ import annotations

import os
import sys
import unittest
from unittest import mock

from critique_bot import runas


class RunAsTest(unittest.TestCase):
    def tearDown(self) -> None:
        runas._agent = None
        runas._terminal = None
        runas._contained = False

    def test_contained_needs_the_user_split(self) -> None:
        runas._contained = True
        self.assertFalse(runas.contained())  # the variable alone never turns prompts off
        runas._agent = runas.Identity(1000, 1000, "/h", "crit")
        self.assertTrue(runas.contained())

    def test_off_without_the_variable(self) -> None:
        self.assertFalse(runas.activate({}))
        self.assertFalse(runas.active())

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux only")
    def test_refuses_when_it_cannot_change_user(self) -> None:
        # Running everything as crit host's own user would silently undo the split.
        with mock.patch.object(runas, "_can_change_user", return_value=False):
            with self.assertRaises(RuntimeError):
                runas.activate({"CRIT_RUN_AS": "1000:1000:/work/agent-home"})
        self.assertFalse(runas.active())

    def test_every_program_gets_the_agents_user_and_a_clean_environment(self) -> None:
        runas._agent = runas.Identity(1000, 1000, "/work/agent-home", "crit")
        seen: dict = {}

        def fake_init(_self, args, *rest, **kwargs):
            seen.update(kwargs, args=args)

        env = {"CRIT_HOME": "/work/crit-home", "CRIT_HOST_TOKEN": "secret", "PATH": "/usr/bin", "HOME": "/work/crit-home"}
        with mock.patch.object(runas, "_original_init", fake_init):
            runas._popen_init(object(), ["git", "status"], env=env)
        self.assertEqual((seen["user"], seen["group"], seen["extra_groups"], seen["umask"]), (1000, 1000, [], 0o002))
        self.assertEqual(seen["env"]["HOME"], "/work/agent-home")
        self.assertNotIn("CRIT_HOME", seen["env"])
        self.assertNotIn("CRIT_HOST_TOKEN", seen["env"])
        self.assertEqual(seen["env"]["PATH"], "/usr/bin")

    def test_a_caller_that_names_a_user_keeps_it(self) -> None:
        runas._agent = runas.Identity(1000, 1000, "/h", "crit")
        seen: dict = {}
        with mock.patch.object(runas, "_original_init", lambda _s, a, *r, **k: seen.update(k)):
            runas._popen_init(object(), ["x"], user=0)
        self.assertEqual(seen["user"], 0)
        self.assertNotIn("group", seen)

    def test_share_opens_a_path_to_the_group_only_when_active(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            os.chmod(tmp, 0o700)
            runas.share(tmp)
            self.assertEqual(os.stat(tmp).st_mode & 0o777, 0o700)
            runas._agent = runas.Identity(1000, 1000, "/h", "crit")
            runas.share(tmp)
            self.assertEqual(os.stat(tmp).st_mode & 0o777, 0o770)


if __name__ == "__main__":
    unittest.main()
