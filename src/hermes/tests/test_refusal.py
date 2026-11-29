"""Tests of the calls that get no tool: a delegated subagent's, and one from a session no person converses in."""

from __future__ import annotations

import json
import unittest
from typing import Any
from unittest import mock

from support import LISTING, FakeCliCase, StubContext, approval, listing, refusal, tools

SURFACES = ("a2a", "api_server", "webhook", "msgraph_webhook")


def details_of(text: str) -> dict[str, Any]:
    """The details line of an error text."""
    return json.loads(text.splitlines()[1])


def check(ctx: Any, session_id: str = "s-1", children: Any = None) -> str | None:
    """The refusal of a call of ``session_id`` in ``ctx``."""
    return refusal.make_refusal(ctx, children or refusal.Children())({"session_id": session_id})


class ChildrenTest(unittest.TestCase):
    def test_it_remembers_an_id_stripped(self) -> None:
        children = refusal.Children()
        children.observe(child_session_id=" c-1 ")
        self.assertTrue(children.holds("c-1"))
        self.assertTrue(children.holds(" c-1"))
        self.assertFalse(children.holds("c-2"))

    def test_it_ignores_a_blank_or_non_string_id(self) -> None:
        children = refusal.Children()
        for value in ("", "  ", None, 5, ["c"]):
            children.observe(child_session_id=value)
            self.assertFalse(children.holds(value))
        children.observe()
        self.assertFalse(children.holds(""))

    def test_it_forgets_the_oldest_beyond_the_limit(self) -> None:
        children = refusal.Children()
        with mock.patch.object(refusal, "MAX_CHILDREN", 2):
            for name in ("c-1", "c-2", "c-3"):
                children.observe(child_session_id=name)
        self.assertEqual([children.holds(name) for name in ("c-1", "c-2", "c-3")], [False, True, True])

    def test_it_accepts_the_other_arguments_hermes_passes(self) -> None:
        children = refusal.Children()
        children.observe(parent_session_id="p-1", child_session_id="c-1", child_role="leaf", goal="x")
        self.assertTrue(children.holds("c-1"))


class DelegatedTest(unittest.TestCase):
    def test_the_context_says_so(self) -> None:
        text = check(StubContext(delegated_child=True))
        self.assertTrue(text.startswith("forbidden:"))
        self.assertEqual(details_of(text), {"reason": "delegated_subagent"})

    def test_a_session_the_hook_gave_is_refused_when_the_context_says_no(self) -> None:
        children = refusal.Children()
        children.observe(child_session_id="c-1")
        self.assertEqual(details_of(check(StubContext(delegated_child=False), "c-1", children))["reason"], "delegated_subagent")
        self.assertIsNone(check(StubContext(delegated_child=False), "s-1", children))

    def test_a_context_that_raises_or_has_no_method_falls_back_to_the_children(self) -> None:
        def fail() -> bool:
            raise RuntimeError("unavailable")

        children = refusal.Children()
        children.observe(child_session_id="c-1")
        ctx = StubContext()
        for context in (mock.Mock(in_delegated_child=fail, session_surface=None), ctx):
            with self.subTest(context=type(context).__name__):
                self.assertIsNotNone(check(context, "c-1", children))
                self.assertIsNone(check(context, "s-1", children))

    def test_only_true_says_so(self) -> None:
        for value in ("yes", 1, None):
            with self.subTest(value=value):
                ctx = mock.Mock(in_delegated_child=lambda value=value: value, session_surface=None)
                self.assertIsNone(check(ctx))


class SurfaceTest(unittest.TestCase):
    def test_a_session_no_person_converses_in_is_refused_and_names_its_surface(self) -> None:
        for surface in SURFACES:
            with self.subTest(surface=surface):
                text = check(StubContext(surface=surface))
                self.assertTrue(text.startswith("forbidden:"))
                self.assertIn(surface, text.splitlines()[0])
                self.assertEqual(details_of(text), {"reason": "no_person", "surface": surface})

    def test_another_unknown_or_unreadable_surface_is_not_refused(self) -> None:
        for surface in ("telegram", "cli", ""):
            with self.subTest(surface=surface):
                self.assertIsNone(check(StubContext(surface=surface)))
        self.assertIsNone(check(StubContext()))

    def test_a_delegated_call_on_such_a_session_is_told_it_is_a_subagent(self) -> None:
        text = check(StubContext(surface="a2a", delegated_child=True))
        self.assertEqual(details_of(text), {"reason": "delegated_subagent"})

    def test_an_unexpected_failure_refuses(self) -> None:
        with mock.patch.object(refusal, "session_surface", side_effect=RuntimeError("unavailable")):
            self.assertEqual(check(StubContext()), approval.REFUSAL_FAILED_TEXT)


class RefusedCallsTest(FakeCliCase):
    def catalog(self) -> list[Any]:
        return [listing.ToolInfo.from_listing(entry) for entry in LISTING]

    def test_a_refused_read_and_a_refused_write_run_nothing(self) -> None:
        ctx = self.register(ctx=StubContext(surface="api_server"))
        for tool_id in ("demo_thing_read", "demo_thing_create"):
            with self.subTest(tool=tool_id):
                result = json.loads(ctx.tools[tool_id]["handler"]({}, session_id="s-1"))
                self.assertEqual(result["error"], check(StubContext(surface="api_server")))
        self.assertEqual([call["argv"][0] for call in self.calls()], ["list"])

    def test_a_refusal_that_raises_runs_nothing(self) -> None:
        handler = tools.make_handler(self.runtime, "demo_thing_read", [], refusal=mock.Mock(side_effect=RuntimeError("x")))
        self.assertEqual(json.loads(handler({})), {"error": approval.REFUSAL_FAILED_TEXT})
        self.assertEqual(self.calls(), [])

    def test_a_refused_write_is_blocked_before_target_and_clears_its_pin(self) -> None:
        pins = approval.PinStash()
        pins.put(("", "", "call"), "a" * 64)
        hook = approval.make_hook(self.runtime, self.catalog(), pins=pins, refusal=lambda kwargs: "forbidden: no")
        decision = hook(tool_name="demo_thing_create", args={}, tool_call_id="call")
        self.assertEqual(decision, {"action": "block", "message": "forbidden: no"})
        self.assertIsNone(pins.take(("", "", "call")))
        self.assertEqual(self.calls(), [])

    def test_a_refusal_that_raises_blocks_the_hook(self) -> None:
        hook = approval.make_hook(self.runtime, self.catalog(), refusal=mock.Mock(side_effect=RuntimeError("x")))
        decision = hook(tool_name="demo_thing_create", args={})
        self.assertEqual(decision, {"action": "block", "message": approval.REFUSAL_FAILED_TEXT})
        self.assertEqual(self.calls(), [])

    def test_a_read_s_hook_still_answers_none(self) -> None:
        hook = approval.make_hook(self.runtime, self.catalog(), refusal=lambda kwargs: "forbidden: no")
        self.assertIsNone(hook(tool_name="demo_thing_read", args={}))

    def test_the_plugin_refuses_the_sessions_the_subagent_hook_gives(self) -> None:
        self.reply("run demo_thing_read", stdout='{"result":{}}')
        ctx = self.register()
        [observe] = [callback for name, callback in ctx.hooks if name == refusal.HOOK_NAME]
        handler = ctx.tools["demo_thing_read"]["handler"]
        self.assertEqual(json.loads(handler({}, session_id="c-1")), {"result": {}})
        observe(child_session_id="c-1", parent_session_id="p-1")
        self.assertEqual(details_of(json.loads(handler({}, session_id="c-1"))["error"])["reason"], "delegated_subagent")
        self.assertEqual(json.loads(handler({}, session_id="s-1")), {"result": {}})
        self.assertEqual(ctx.hooks[0][0], approval.HOOK_NAME)
        self.assertEqual(ctx.hooks[1][0], approval.HOOK_NAME)


if __name__ == "__main__":
    unittest.main()
