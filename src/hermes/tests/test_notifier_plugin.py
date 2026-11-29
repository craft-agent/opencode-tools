"""Tests of the notifier through the registered plugin: the ``notify`` setting and the tool it waits with."""

from __future__ import annotations

import json
import threading
import unittest
from typing import Any

from support import LISTING, FakeCliCase, StubContext, notifier, route, session_context, tool_entry

KEY = "agent:main:telegram:dm:100"
JOIN_SECONDS = 5
RUNNING = {"result": {"session": "ses_1", "state": "running"}}


class RegisteredToolsTest(FakeCliCase):
    def read_run(self, config: dict[str, Any], listed: bool = True) -> str:
        """A call that finds the run running, in a chat on a messaging platform; the tool is ``opencode_run_read`` when ``listed``."""
        tools = [*LISTING, *([tool_entry("opencode_run_read", "runs", "read")] if listed else [])]
        tool_id = "opencode_run_read" if listed else "demo_thing_read"
        self.replies["list"] = {"stdout": json.dumps(tools)}
        self.reply(f"run {tool_id}", stdout=json.dumps(RUNNING))
        self.ctx = StubContext(config, surface="telegram", inject=True)
        self.register(ctx=self.ctx)
        with session_context({route.SESSION_KEY: KEY, route.SENDER: "u-1"}):
            text = self.ctx.tools[tool_id]["handler"]({"method": "get", "session": "ses_1"})
        for thread in [t for t in threading.enumerate() if t.name == notifier.THREAD_NAME]:
            thread.join(JOIN_SECONDS)
        return text

    def test_with_notify_on_a_running_run_is_followed_by_a_notice(self) -> None:
        text = self.read_run({"notify": True})
        self.assertEqual(json.loads(text)[notifier.NOTE_KEY], notifier.NOTE)
        [(content, key)] = self.ctx.injected
        self.assertEqual(key, KEY)
        self.assertIn(": still running after 20 minutes.", content)
        [_, wait_call] = [call for call in self.calls() if call["argv"][0] == "run"]
        self.assertEqual(json.loads(wait_call["stdin"]), {"method": "wait", "session": "ses_1"})
        self.assertEqual(wait_call["argv"][-3:-1], ["--wait-seconds", "1200"])
        self.assertTrue(wait_call["argv"][-1].startswith("--caller=route:"))

    def test_without_notify_there_is_none(self) -> None:
        for config in ({}, {"notify": False}):
            with self.subTest(config=config):
                self.assertNotIn(notifier.NOTE_KEY, json.loads(self.read_run(config)))
                self.assertEqual(self.ctx.injected, [])

    def test_without_the_tool_a_notifier_waits_with_there_is_none(self) -> None:
        text = self.read_run({"notify": True}, listed=False)
        self.assertNotIn(notifier.NOTE_KEY, json.loads(text))
        self.assertEqual(self.ctx.injected, [])


if __name__ == "__main__":
    unittest.main()
