"""A manifest action marked ``sends`` (a push through a host helper) is refused under taint in auto mode."""

from __future__ import annotations

import unittest
from types import SimpleNamespace

from critique_bot import taint
from critique_bot.extensions import manifest

DATA = {
    "name": "host_git",
    "description": "Get a GitLab project or push a branch of it through the host.",
    "read_only": False,
    "parameters": {"type": "object", "properties": {"project": {"type": "string"}}},
    "actions": {
        "fetch": {"argv": ["true", "{project}"], "required": ["project"]},
        "push": {"argv": ["true", "{project}"], "required": ["project"], "sends": True},
    },
}


class SendsTests(unittest.TestCase):
    def setUp(self) -> None:
        taint.reset()
        self.addCleanup(taint.reset)
        self.tool = manifest.from_data(DATA)
        self.ctx = SimpleNamespace()

    def perm(self, action: str):
        return self.tool.permission({"action": action, "project": "group/radio"}, self.ctx)

    def test_the_flag_reaches_the_permission(self) -> None:
        self.assertTrue(self.perm("push").sends)
        self.assertFalse(self.perm("fetch").sends)
        self.assertEqual(self.perm("push").risk, "")   # auto mode still runs it without asking when untainted

    def test_refused_only_when_tainted_in_auto_mode(self) -> None:
        def approve(_perm):
            return True, "ok"
        self.assertTrue(taint.check(self.perm("push"), "auto", approve)[0])
        taint.mark("jira", "IVI-1")
        allowed, why = taint.check(self.perm("push"), "auto", approve)
        self.assertFalse(allowed)
        self.assertIn("sends data off this machine", why)
        self.assertTrue(taint.check(self.perm("fetch"), "auto", approve)[0])
        self.assertTrue(taint.check(self.perm("push"), "ask", approve)[0])   # a person sees it in ask mode

    def test_a_truthy_value_counts(self) -> None:
        data = dict(DATA, actions={"push": {"argv": ["true"], "sends": 1}})
        self.assertTrue(manifest.from_data(data).actions["push"].sends)


if __name__ == "__main__":
    unittest.main()
