"""Tests of the notifier: which results start one, what it waits with, and the one notice it hands over."""

from __future__ import annotations

import json
import threading
import unittest
from typing import Any
from unittest import mock

from support import CWD, StubContext, notice, notifier, route, runtime, session_context

KEY = "agent:main:telegram:dm:100"
APP = "agent:main:local:dm:local-3f2a9c"
CALLER = "--caller=route:" + "a" * 64
FLAGS = ["--toolsets", "things", "--wait-seconds", "120"]
JOIN_SECONDS = 5


def told_doc(state: str, session: str = "ses_1", **fields: Any) -> dict[str, Any]:
    """The document of a successful result that tells of a run's state."""
    return {"result": {"session": session, "state": state, **fields}}


def waited(run: dict[str, Any], code: int = 0) -> runtime.CliResult:
    """What the command line answers a ``wait`` with."""
    return runtime.CliResult(code, json.dumps({"result": run}), "")


class StandInRuntime:
    """A runtime whose ``run`` records the call and blocks until the test lets it answer."""

    def __init__(self) -> None:
        self.calls: list[tuple[list[str], str, float]] = []
        self.called = threading.Event()
        self.release = threading.Event()
        self.reply: Any = waited({"session": "ses_1", "state": "completed", "result": "Done."})

    def run(self, args: list[str], *, stdin: str, timeout: float) -> runtime.CliResult:
        self.calls.append((args, stdin, timeout))
        self.called.set()
        if not self.release.wait(JOIN_SECONDS):
            raise AssertionError("a notifier was never let go")
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class NotifierCase(unittest.TestCase):
    def setUp(self) -> None:
        self.stub = StandInRuntime()
        self.ctx = StubContext(surface="telegram", inject=True)
        self.notifiers = notifier.Notifiers(self.ctx, self.stub, enabled=True, read=lambda: route.Route(KEY, "u-1"))
        self.addCleanup(self.finish_all)

    def fresh(self, ctx: Any = None, enabled: bool = True, read: Any = lambda: route.Route(KEY, "u-1")) -> Any:
        """New notifiers on a stand-in runtime that blocks again, with nothing handed over yet."""
        self.finish_all()
        self.stub.release.clear()
        self.stub.called.clear()
        self.stub.calls.clear()
        self.ctx.injected.clear()
        self.notifiers = notifier.Notifiers(ctx or self.ctx, self.stub, enabled=enabled, read=read)
        return self.notifiers

    def tell(self, document: dict[str, Any], caller: str = CALLER) -> str:
        return self.notifiers.told(document, json.dumps(document), cwd=CWD, flags=FLAGS, caller=[caller])

    def finish_all(self) -> None:
        """Let every notifier answer and wait for its thread to end."""
        self.stub.release.set()
        while threads := self.notifiers.threads():
            for thread in threads:
                thread.join(JOIN_SECONDS)
                self.assertFalse(thread.is_alive())

    def assertNoNotifier(self, document: dict[str, Any], **options: Any) -> None:
        notifiers = self.fresh(**options)
        self.assertEqual(self.tell(document), json.dumps(document))
        self.assertEqual(notifiers.threads(), [])

    def outcome(self, told: list[dict[str, Any]], wait_run: dict[str, Any]) -> list[str]:
        """The notices handed over when the caller read ``told`` after the first result started a notifier and the wait gave ``wait_run``."""
        for document in told:
            self.tell(document)
        self.stub.reply = waited(wait_run)
        self.finish_all()
        return [content for content, _ in self.ctx.injected]


class TellingTest(unittest.TestCase):
    def test_a_start_a_read_and_a_reply_tell_of_a_run(self) -> None:
        run = {"session": "ses_1", "state": "running"}
        self.assertEqual(notifier.told_run({"result": run}), ("ses_1", run))
        self.assertEqual(notifier.told_run({"result": {**run, "state": "waiting", "waiting_on": []}})[1]["state"], "waiting")
        reply = {"session": "ses_1", "run": run}
        self.assertEqual(notifier.told_run({"result": reply}), ("ses_1", run))

    def test_a_list_and_a_result_without_a_state_tell_of_none(self) -> None:
        for result in ({"runs": []}, {"session": "ses_1"}, {"session": "ses_1", "run": {}}, {"session": "", "state": "running"}, []):
            with self.subTest(result=result):
                self.assertIsNone(notifier.told_run({"result": result}))
        self.assertIsNone(notifier.told_run({}))

    def test_only_a_plainly_running_run_has_no_signature(self) -> None:
        self.assertIsNone(notifier.signature({"state": "running"}))
        self.assertEqual(notifier.signature({"state": "completed"}), ("completed",))
        self.assertEqual(notifier.signature({"state": "running", "retry": {}}), ("running", "retry"))
        waiting = {"state": "waiting", "waiting_on": [{"id": "b"}, {"id": "a"}, {}, 3], "waiting_total": 12}
        self.assertEqual(notifier.signature(waiting), ("waiting", "a", "b", "12"))
        self.assertEqual(notifier.signature({"state": "waiting", "waiting_on": "junk", "waiting_total": True}), ("waiting",))

    def test_the_notifier_s_own_wait_replaces_any_other(self) -> None:
        own = ["--wait-seconds", "1200"]
        self.assertEqual(notifier.wait_flags(["--toolsets", "x", "--wait-seconds", "120", "--read-only"]), ["--toolsets", "x", "--read-only", *own])
        self.assertEqual(notifier.wait_flags(["--wait-seconds=120", "--read-only"]), ["--read-only", *own])
        self.assertEqual(notifier.wait_flags([]), own)


class TakesDisplayKindTest(unittest.TestCase):
    def test_a_callable_that_names_the_parameter_takes_it(self) -> None:
        def keyword_only(content: str, *, display_kind: str | None = None) -> bool:
            return True

        def plain(content: str, display_kind: str | None = None) -> bool:
            return True

        self.assertTrue(notifier.takes_display_kind(keyword_only))
        self.assertTrue(notifier.takes_display_kind(plain))

    def test_a_callable_that_does_not_name_it_does_not(self) -> None:
        def without(content: str, *, session_key: str | None = None) -> bool:
            return True

        def only_kwargs(*args: Any, **kwargs: Any) -> bool:
            return True

        self.assertFalse(notifier.takes_display_kind(without))
        self.assertFalse(notifier.takes_display_kind(only_kwargs))

    def test_a_signature_that_cannot_be_read_does_not(self) -> None:
        self.assertFalse(notifier.takes_display_kind(object()))  # type: ignore[arg-type]
        with mock.patch.object(notifier.inspect, "signature", side_effect=ValueError):
            self.assertFalse(notifier.takes_display_kind(lambda display_kind: True))


class StartTest(NotifierCase):
    def test_a_running_result_starts_a_notifier_that_hands_over_the_stop(self) -> None:
        document = told_doc("running", title="T")
        with session_context({route.SESSION_KEY: KEY, route.SENDER: "u-1"}):
            self.fresh(read=route.read_route)
            text = self.tell(document)
        self.assertEqual(json.loads(text), {**document, notifier.NOTE_KEY: notifier.NOTE})
        self.assertTrue(self.stub.called.wait(JOIN_SECONDS))
        [(args, stdin, timeout)] = self.stub.calls
        self.assertEqual(
            args,
            ["run", "opencode_run_read", "--cwd", CWD, "--toolsets", "things", "--wait-seconds", "1200", CALLER],
        )
        self.assertEqual(json.loads(stdin), {"method": "wait", "session": "ses_1"})
        self.assertEqual(timeout, notifier.NOTIFY_SECONDS + runtime.CALL_MARGIN_SECONDS)
        self.assertEqual(self.ctx.injected, [])
        self.finish_all()
        [(content, key)] = self.ctx.injected
        self.assertEqual(key, KEY)
        self.assertEqual(content, notice.notice_of(json.loads(self.stub.reply.stdout)["result"], minutes=20))
        self.assertEqual(self.notifiers._entries, {})

    def test_a_second_running_result_of_the_same_run_starts_no_second_notifier(self) -> None:
        first = self.tell(told_doc("running"))
        second = self.tell(told_doc("running", title="again"))
        self.assertIn(notifier.NOTE_KEY, json.loads(first))
        self.assertEqual(json.loads(second)["result"], {"session": "ses_1", "state": "running", "title": "again"})
        self.assertEqual(json.loads(second)[notifier.NOTE_KEY], notifier.NOTE)
        self.assertEqual(len(self.notifiers.threads()), 1)
        self.finish_all()
        self.assertEqual(len(self.stub.calls), 1)

    def test_two_runs_get_one_notifier_each_and_so_does_a_session_of_two_callers(self) -> None:
        self.tell(told_doc("running", "ses_1"))
        self.tell(told_doc("running", "ses_2"))
        self.tell(told_doc("running", "ses_1"), caller="--caller=route:" + "b" * 64)
        self.assertEqual(len(self.notifiers.threads()), 3)
        self.finish_all()
        self.assertEqual(len(self.stub.calls), 3)

    def test_a_notifier_closes_its_own_entry_and_never_a_newer_one(self) -> None:
        self.tell(told_doc("running"))
        ident = (CALLER, "ses_1")
        old = self.notifiers._entries[ident]
        old.seen = ("completed",)
        newer = notifier._Entry()
        self.notifiers._entries[ident] = newer
        self.assertEqual(self.notifiers._close(ident, old), ("completed",))
        self.assertIs(self.notifiers._entries[ident], newer)
        self.assertIn(notifier.NOTE_KEY, json.loads(self.tell(told_doc("running"))))
        self.assertEqual(len(self.notifiers.threads()), 1)
        self.assertIsNone(self.notifiers._close(ident, newer))
        self.assertEqual(self.notifiers._entries, {})

    def test_a_reply_that_leaves_the_run_running_starts_one(self) -> None:
        text = self.tell({"result": {"session": "ses_1", "run": {"state": "running"}}})
        self.assertIn(notifier.NOTE_KEY, json.loads(text))
        self.assertEqual(len(self.notifiers.threads()), 1)

    def test_a_conversation_one_of_hermes_apps_started_gets_one_as_a_chat_does(self) -> None:
        self.ctx = StubContext(surface="desktop", inject=True)
        self.fresh(read=lambda: route.Route(APP, "u-1"))
        self.assertIn(notifier.NOTE_KEY, json.loads(self.tell(told_doc("running"))))
        self.finish_all()
        [(_, key)] = self.ctx.injected
        self.assertEqual(key, APP)

    def test_the_conversation_s_surface_tells_and_not_the_client_of_the_turn(self) -> None:
        running = told_doc("running")
        injected = StubContext(surface="desktop", inject=True)
        injected.turn_client = lambda: None  # the turn a notice starts names no client
        self.fresh(ctx=injected)
        self.assertIn(notifier.NOTE_KEY, json.loads(self.tell(running)))
        from_an_app = StubContext(surface="tui", inject=True)
        from_an_app.turn_client = lambda: {"name": "hermes-webapp", "kind": "webapp"}
        self.assertNoNotifier(running, ctx=from_an_app)

    def test_nothing_starts_where_a_notice_could_not_be_handed_over(self) -> None:
        running = told_doc("running")
        self.assertNoNotifier(running, enabled=False)
        self.assertNoNotifier(running, read=lambda: None)
        self.assertNoNotifier(running, ctx=StubContext(surface="telegram"))
        self.assertNoNotifier(running, ctx=StubContext())
        for surface in ("cli", "tui", "acp", "local", "tool", "codex", "gateway", "kanban", "", 5):
            with self.subTest(surface=surface):
                self.assertNoNotifier(running, ctx=StubContext(surface=surface, inject=True))

    def test_nothing_starts_past_the_most_notifiers(self) -> None:
        with mock.patch.object(notifier, "MAX_NOTIFIERS", 1):
            self.tell(told_doc("running", "ses_1"))
            second = told_doc("running", "ses_2")
            self.assertEqual(self.tell(second), json.dumps(second))
        self.assertEqual(len(self.notifiers.threads()), 1)

    def test_nothing_starts_for_a_state_the_caller_has_just_read(self) -> None:
        for state, fields in (("waiting", {"waiting_on": []}), ("completed", {}), ("unknown", {}), ("running", {"retry": {"attempt": 1}})):
            with self.subTest(state=state):
                self.assertNoNotifier(told_doc(state, **fields))

    def test_a_result_without_a_caller_or_a_run_is_returned_as_it_is(self) -> None:
        document = told_doc("running")
        self.assertEqual(self.notifiers.told(document, "text", cwd=CWD, flags=FLAGS, caller=[]), "text")
        self.assertEqual(self.notifiers.told({"result": {"runs": []}}, "text", cwd=CWD, flags=FLAGS, caller=[CALLER]), "text")
        self.assertEqual(self.notifiers.told({"result": {"state": "running"}}, "text", cwd=CWD, flags=FLAGS, caller=[CALLER]), "text")
        self.assertEqual(self.notifiers.threads(), [])


class StopTest(NotifierCase):
    def test_a_stop_the_caller_read_is_not_handed_over_again(self) -> None:
        completed = {"session": "ses_1", "state": "completed", "result": "Done."}
        self.assertEqual(self.outcome([told_doc("running"), {"result": completed}], completed), [])

    def test_a_request_the_caller_read_is_not_handed_over_but_another_is(self) -> None:
        on_a = {"session": "ses_1", "state": "waiting", "waiting_on": [{"kind": "question", "id": "a", "session": "ses_1", "title": "?"}]}
        on_b = {**on_a, "waiting_on": [{"kind": "question", "id": "b", "session": "ses_1", "title": "?"}]}
        self.assertEqual(self.outcome([told_doc("running"), {"result": on_a}], on_a), [])
        self.fresh()
        self.assertEqual(len(self.outcome([told_doc("running"), {"result": on_a}], on_b)), 1)

    def test_a_running_read_after_a_waiting_one_clears_what_the_caller_knew(self) -> None:
        waiting = {"session": "ses_1", "state": "waiting", "waiting_on": [{"kind": "question", "id": "a", "session": "ses_1", "title": "?"}]}
        [text] = self.outcome([told_doc("running"), {"result": waiting}, told_doc("running")], waiting)
        self.assertIn("- question a: ?", text)

    def test_a_wait_that_timed_out_hands_over_the_heartbeat(self) -> None:
        [text] = self.outcome([told_doc("running")], {"session": "ses_1", "state": "running", "timed_out": True})
        self.assertIn(": still running after 20 minutes.", text)

    def test_a_retry_the_wait_handed_back_is_handed_over(self) -> None:
        retry = {"attempt": 3, "at": 1, "error": {"type": "rate_limit", "message": "Slow down."}}
        [text] = self.outcome([told_doc("running")], {"session": "ses_1", "state": "running", "retry": retry})
        self.assertIn("keeps retrying its provider (attempt 3)", text)

    def test_a_command_line_that_fails_is_handed_over_as_a_run_that_could_not_be_read(self) -> None:
        error = {"error": {"code": "not_found", "message": "No such run."}}
        self.stub.reply = runtime.CliResult(1, json.dumps(error), "")
        self.tell(told_doc("running"))
        self.finish_all()
        [(content, _)] = self.ctx.injected
        self.assertEqual(content, notice.unread_notice("ses_1", "not_found: No such run."))
        self.assertEqual(self.notifiers._entries, {})

    def test_output_that_is_no_result_and_a_command_line_that_could_not_run_are_handed_over_too(self) -> None:
        for reply in (runtime.CliResult(0, "garbage", ""), runtime.CliResult(2, "", "boom"), runtime.CliError("did not finish")):
            with self.subTest(reply=reply):
                self.fresh()
                self.stub.reply = reply
                self.tell(told_doc("running"))
                self.finish_all()
                self.assertTrue(self.ctx.injected.pop()[0].startswith(notice.FIRST_LINE))
                self.assertEqual(self.notifiers._entries, {})


class HandingOverTest(NotifierCase):
    def assertTakenNotice(self, accepted: Any) -> None:
        self.ctx = StubContext(surface="telegram", inject=accepted)
        self.fresh()
        self.tell(told_doc("running"))
        with self.assertLogs(notifier.logger, "WARNING") as logged:
            self.finish_all()
        [line] = logged.output
        self.assertIn("opencode-tools", line)
        self.assertIn("ses_1", line)
        self.assertIn("allow_gateway_injection", line)
        self.assertIn("the conversation must still be open", line)
        self.assertIn("sessions.orphan_end_grace_s", line)
        self.assertEqual(len(self.ctx.injected), 1)
        self.assertNotIn(KEY, line)
        self.assertNotIn("Done.", line)
        self.assertEqual(self.notifiers._entries, {})

    def test_a_notice_hermes_did_not_take_is_logged_without_the_key_or_the_text(self) -> None:
        self.assertTakenNotice(False)

    def test_a_notice_whose_handing_over_raised_is_logged_the_same_way(self) -> None:
        def refuse(content: str) -> bool:
            raise RuntimeError(f"cannot hand over {KEY}")

        self.assertTakenNotice(refuse)

    def test_a_notice_is_handed_over_hidden_to_a_hermes_that_takes_the_keyword(self) -> None:
        self.ctx = StubContext(surface="telegram", inject=True, display_kind=True)
        self.fresh()
        self.tell(told_doc("running"))
        self.finish_all()
        [(content, key)] = self.ctx.injected
        self.assertEqual(key, KEY)
        self.assertTrue(content)
        self.assertEqual(self.ctx.display_kinds, [notifier.NOTICE_DISPLAY_KIND])
        self.assertEqual(notifier.NOTICE_DISPLAY_KIND, "hidden")

    def test_a_notice_is_handed_over_without_the_keyword_to_a_hermes_that_lacks_it(self) -> None:
        self.tell(told_doc("running"))
        self.finish_all()
        [(content, key)] = self.ctx.injected
        self.assertEqual(key, KEY)
        self.assertTrue(content)
        self.assertEqual(self.ctx.display_kinds, [])

    def test_the_entry_is_gone_before_the_notice_is_handed_over(self) -> None:
        inner: list[str] = []

        def start_the_next(content: str) -> bool:
            if not inner:
                inner.append(self.tell(told_doc("running")))
            return True

        self.ctx = StubContext(surface="telegram", inject=start_the_next)
        self.fresh()
        self.tell(told_doc("running"))
        self.finish_all()
        self.assertIn(notifier.NOTE_KEY, json.loads(inner[0]))
        self.assertEqual(len(self.stub.calls), 2)
        self.assertEqual(len(self.ctx.injected), 2)
        self.assertEqual(self.notifiers._entries, {})


if __name__ == "__main__":
    unittest.main()
