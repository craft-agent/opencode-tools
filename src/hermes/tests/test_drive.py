"""The plugin driven together, as Hermes would: registered handlers and hooks, the fake command line, a session context.

The rules each have their own tests; these are the walks through them.
"""

from __future__ import annotations

import json
import threading
import unittest
from typing import Any
from unittest import mock

from support import LISTING, FakeCliCase, StubContext, notice, notifier, route, runtime, session_context, tool_entry

CHAT = "agent:main:telegram:dm:100"
THREAD = "agent:main:telegram:group:200:7"
APP = "agent:main:local:dm:local-3f2a9c"
JOIN_SECONDS = 5
READ, START, REPLY = "demo_thing_read", "opencode_run_start", "opencode_request_reply"
TOOLS = [
    *LISTING,
    tool_entry(notifier.WAIT_TOOL, "runs", "read"),
    tool_entry(START, "runs", "add"),
    tool_entry(REPLY, "runs", "overwrite"),
]
RUNNING = {"result": {"session": "ses_1", "state": "running"}}


def values_of(key: str, sender: str = "u-1") -> dict[str, str]:
    """What Hermes' session context holds for a conversation."""
    return {route.SESSION_KEY: key, route.SENDER: sender}


def waiting_run(*resources: str) -> dict[str, Any]:
    """What a ``wait`` answers when run ``ses_1`` stops on permission requests, one per resource."""
    requests = [
        {"id": f"per_{number}", "kind": "permission", "action": "edit", "resources": [resource]}
        for number, resource in enumerate(resources, 1)
    ]
    return {"result": {"session": "ses_1", "state": "waiting", "waiting_on": requests, "waiting_total": len(requests)}}


def reason_of(text: str) -> str:
    """The ``reason`` in the details line of a refusal's text."""
    assert text.startswith("forbidden:")
    return json.loads(text.splitlines()[1])["reason"]


class Gate:
    """A stand-in for the command line's ``wait``: it records each one and answers once the test lets it."""

    def __init__(self) -> None:
        self.waits: list[list[str]] = []
        self.began = threading.Event()
        self.release = threading.Event()
        self.answer: dict[str, Any] = RUNNING

    def run(self, real: Any) -> Any:
        """A ``Runtime.run`` that holds a ``wait`` of the notifier back and passes every other call on to ``real``."""

        def run(args: list[str], *, stdin: str = "", timeout: float) -> runtime.CliResult:
            if args[:2] != ["run", notifier.WAIT_TOOL] or json.loads(stdin).get("method") != "wait":
                return real(args, stdin=stdin, timeout=timeout)
            self.waits.append(args)
            self.began.set()
            if not self.release.wait(JOIN_SECONDS):
                raise AssertionError("a notifier was never let go")
            return runtime.CliResult(0, json.dumps(self.answer), "")

        return run


class DriveTest(FakeCliCase):
    def setUp(self) -> None:
        super().setUp()
        self.replies["list"] = {"stdout": json.dumps(TOOLS)}
        self.reply(f"run {READ}", stdout='{"result":{}}')
        self.reply("target demo_thing_create", stdout='{"resources":["target/one"]}')
        self.reply(f"run {notifier.WAIT_TOOL}", stdout=json.dumps(RUNNING))
        self.reply(f"run {START}", stdout=json.dumps(RUNNING))
        self.gate = Gate()
        self.addCleanup(self.finish)

    def finish(self) -> None:
        """Let any notifier go and wait for its thread to end."""
        self.gate.release.set()
        for thread in [t for t in threading.enumerate() if t.name == notifier.THREAD_NAME]:
            thread.join(JOIN_SECONDS)
            self.assertFalse(thread.is_alive())

    def run_calls(self, tool_id: str) -> list[dict[str, Any]]:
        """The logged ``run`` calls of one tool."""
        return [call for call in self.calls() if call["argv"][:2] == ["run", tool_id]]

    def caller_of(self, call: dict[str, Any]) -> str:
        """The ``--caller`` flag of a logged call."""
        return next(flag for flag in call["argv"] if flag.startswith("--caller="))

    def read_as(self, ctx: StubContext, values: dict[str, str] | None, session_id: str) -> str:
        """The caller the command line got for a read from this session, in the conversation ``values`` (none: no route)."""
        with session_context(values or {}):
            ctx.tools[READ]["handler"]({}, session_id=session_id)
        return self.caller_of(self.run_calls(READ)[-1])

    def hold_the_wait(self) -> None:
        """Make the registered runtime's ``wait`` of a notifier block until the gate lets it go."""
        patcher = mock.patch.object(self.runtime, "run", self.gate.run(self.runtime.run))
        patcher.start()
        self.addCleanup(patcher.stop)

    def chat(self, surface: str = "telegram") -> StubContext:
        """The plugin registered with ``notify`` on, in a session on ``surface``, with the wait held back."""
        ctx = StubContext({"notify": True}, surface=surface, inject=True, profile_name="default")
        self.hold_the_wait()
        return self.register(ctx=ctx)

    def started_in(self, ctx: StubContext, key: str = CHAT) -> dict[str, Any]:
        """The result of starting a run from the chat ``key``."""
        with session_context(values_of(key)):
            return json.loads(ctx.tools[START]["handler"]({}, session_id="s-1"))

    def test_a_conversation_keeps_its_runs_after_a_new_session_and_another_chat_thread_sender_or_profile_is_another_caller(self) -> None:
        ctx = self.register(ctx=StubContext(profile_name="default"))
        first = self.read_as(ctx, values_of(CHAT), "s-1")
        self.assertRegex(first, r"^--caller=route:[0-9a-f]{64}$")
        self.assertEqual(self.read_as(ctx, values_of(CHAT), "s-2"), first)
        others = [
            self.read_as(ctx, values_of("agent:main:telegram:dm:101"), "s-1"),
            self.read_as(ctx, values_of(THREAD), "s-1"),
            self.read_as(ctx, values_of(CHAT, "u-2"), "s-1"),
        ]
        ctx.profile_name = "work"
        others.append(self.read_as(ctx, values_of(CHAT), "s-1"))
        self.assertEqual(len({first, *others}), 5)
        ctx.profile_name = "default"
        with session_context(values_of(CHAT)):
            ctx.hooks[0][1](tool_name="demo_thing_create", args={}, session_id="s-3")
        self.assertEqual(self.caller_of(self.calls_of_target()[-1]), first)
        self.assertEqual(self.read_as(ctx, None, "s-9"), "--caller=s-9")

    def calls_of_target(self) -> list[dict[str, Any]]:
        """The logged ``target`` calls."""
        return [call for call in self.calls() if call["argv"][0] == "target"]

    def test_a_delegated_subagent_and_a_session_of_another_agent_s_request_get_no_tool_whatever_the_tool(self) -> None:
        ctx = self.register(ctx=StubContext(surface="telegram"))
        [start] = [callback for name, callback in ctx.hooks if name == "subagent_start"]
        start(parent_session_id="parent-1", child_session_id="child-1")
        before = len(self.calls())
        read = json.loads(ctx.tools[READ]["handler"]({}, session_id="child-1"))
        write = json.loads(ctx.tools["demo_thing_create"]["handler"]({}, session_id="child-1"))
        blocked = ctx.hooks[0][1](tool_name="demo_thing_create", args={}, session_id="child-1")
        self.assertEqual(blocked["action"], "block")
        for text in (read["error"], write["error"], blocked["message"]):
            self.assertEqual(reason_of(text), "delegated_subagent")
        a2a = self.register(ctx=StubContext(surface="a2a"))
        before_a2a = len(self.calls())
        self.assertEqual(reason_of(json.loads(a2a.tools[READ]["handler"]({}, session_id="s-1"))["error"]), "no_person")
        self.assertEqual(len(self.calls()), before_a2a)
        self.assertEqual(before_a2a, before + 1)  # the second registration's ``list``
        self.assertEqual(json.loads(ctx.tools[READ]["handler"]({}, session_id="parent-1")), {"result": {}})
        self.assertEqual(len(self.run_calls(READ)), 1)

    def test_in_a_chat_a_run_s_next_stop_arrives_as_one_notice_a_second_read_starts_no_second_notifier_and_a_local_session_gets_none(self) -> None:
        ctx = self.chat()
        started = self.started_in(ctx)
        self.assertEqual(started[notifier.NOTE_KEY], notifier.NOTE)
        self.assertTrue(self.gate.began.wait(JOIN_SECONDS))
        with session_context(values_of(CHAT)):
            read = json.loads(ctx.tools[notifier.WAIT_TOOL]["handler"]({"method": "get", "session": "ses_1"}, session_id="s-1"))
        self.assertIn(notifier.NOTE_KEY, read)
        self.assertEqual(len(self.gate.waits), 1)
        self.assertEqual(self.gate.waits[0][-1], self.caller_of(self.run_calls(START)[0]))
        long, short = "/work/tree/" + "a" * 60 + ".ts", "/work/tree/b.ts"
        self.gate.answer = waiting_run(long, short)
        self.gate.release.set()
        self.finish()
        [(text, key)] = ctx.injected
        self.assertEqual(key, CHAT)
        self.assertTrue(text.startswith(notice.FIRST_LINE))
        self.assertIn("ses_1", text)
        self.assertIn(f"    {long}\n", text)
        self.assertIn(f"    {short}\n", text)
        self.assertEqual(text.splitlines()[-1], notice.NEXT_BY_STATE["waiting"])
        self.gate.release.clear()
        self.gate.began.clear()
        self.gate.answer = RUNNING
        self.reply(f"run {REPLY}", stdout=json.dumps({"result": {"session": "ses_1", "replies": ["ok"], "run": {"state": "running"}}}))
        self.write_fixture()
        with session_context(values_of(CHAT)):
            replied = json.loads(ctx.tools[REPLY]["handler"]({}, session_id="s-1"))
        self.assertIn(notifier.NOTE_KEY, replied)
        self.assertTrue(self.gate.began.wait(JOIN_SECONDS))
        self.assertEqual(len(self.gate.waits), 2)
        self.finish()
        local = self.chat("cli")
        self.assertNotIn(notifier.NOTE_KEY, self.started_in(local))
        self.assertEqual(len(self.gate.waits), 2)
        self.assertEqual(local.injected, [])

    def test_in_a_conversation_an_app_started_a_notice_that_finds_the_run_running_is_followed_by_another(self) -> None:
        ctx = self.chat("desktop")
        self.assertEqual(self.started_in(ctx, APP)[notifier.NOTE_KEY], notifier.NOTE)
        self.gate.answer = {"result": {"session": "ses_1", "state": "running", "timed_out": True}}
        self.gate.release.set()
        self.finish()
        [(text, key)] = ctx.injected
        self.assertEqual(key, APP)
        self.assertIn(": still running after 20 minutes.", text)
        self.gate.release.clear()
        self.gate.began.clear()
        with session_context(values_of(APP)):
            read = json.loads(ctx.tools[notifier.WAIT_TOOL]["handler"]({"method": "get", "session": "ses_1"}, session_id="s-1"))
        self.assertIn(notifier.NOTE_KEY, read)
        self.assertTrue(self.gate.began.wait(JOIN_SECONDS))
        self.assertEqual(len(self.gate.waits), 2)

    def test_a_notice_with_more_pending_requests_than_fit_says_how_many_it_left_out(self) -> None:
        ctx = self.chat()
        resources = [f"/work/tree/{number}-" + "c" * 600 for number in range(10)]
        self.gate.answer = waiting_run(*resources)
        self.started_in(ctx)
        self.gate.release.set()
        self.finish()
        [(text, _)] = ctx.injected
        shown = text.count("- permission ")
        self.assertLessEqual(len(text), notice.NOTICE_LIMIT)
        self.assertTrue(0 < shown < 10)
        self.assertTrue(all(f"    {resource}\n" in text for resource in resources[:shown]))
        self.assertIn(f"{10 - shown} more requests are not shown here.", text)


if __name__ == "__main__":
    unittest.main()
