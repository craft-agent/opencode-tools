"""Tests of the caller a call is given: its conversation's route, else its session id."""

from __future__ import annotations

import re
import unittest
from typing import Any

from support import FakeCliCase, StubContext, caller, route, session_context

DM = "agent:main:telegram:dm:100"
GROUP = "agent:main:telegram:group:200:7"
OTHER_THREAD = "agent:main:telegram:group:200:8"


def digest_of(profile: str, key: str, sender: str) -> str:
    """The caller of the conversation with this profile, session key and sender."""
    return caller.route_caller(profile, route.Route(key=key, sender=sender))


class RouteCallerTest(unittest.TestCase):
    def test_it_is_the_prefix_and_64_hex_digits(self) -> None:
        self.assertRegex(digest_of("default", DM, "u-1"), r"^route:[0-9a-f]{64}$")

    def test_the_same_parts_give_the_same_caller(self) -> None:
        self.assertEqual(digest_of("default", GROUP, "u-1"), digest_of("default", GROUP, "u-1"))

    def test_another_profile_key_or_sender_gives_another_caller(self) -> None:
        base = digest_of("default", GROUP, "u-1")
        for other in (digest_of("work", GROUP, "u-1"), digest_of("default", DM, "u-1"), digest_of("default", GROUP, "u-2")):
            self.assertNotEqual(base, other)

    def test_a_chat_and_a_thread_each_tell_two_keys_apart(self) -> None:
        self.assertNotEqual(digest_of("default", DM, ""), digest_of("default", "agent:main:telegram:dm:101", ""))
        self.assertNotEqual(digest_of("default", GROUP, ""), digest_of("default", OTHER_THREAD, ""))

    def test_parts_that_would_join_to_one_text_stay_apart(self) -> None:
        self.assertNotEqual(digest_of("a", "bc", ""), digest_of("ab", "c", ""))

    def test_it_holds_no_part_of_the_key_or_the_sender(self) -> None:
        text = digest_of("default", GROUP, "user-4242")
        for part in ("telegram", "user-4242", "default"):
            self.assertNotIn(part, text)


class CallersTest(unittest.TestCase):
    def callers(self, ctx: Any = None, found: route.Route | None = None) -> Any:
        """The callers of ``ctx`` (a bare context by default), whose reader gives ``found``."""
        return caller.Callers(ctx if ctx is not None else StubContext(), lambda: found)

    def test_with_a_route_the_session_id_does_not_matter(self) -> None:
        callers = self.callers(found=route.Route(GROUP, "u-1"))
        first = callers.flags({"session_id": "s-1"})
        self.assertEqual(first, callers.flags({"session_id": "s-2"}))
        self.assertEqual(first, callers.flags({}))
        self.assertEqual(first, [f"--caller={digest_of('', GROUP, 'u-1')}"])

    def test_the_profile_is_read_at_each_call(self) -> None:
        ctx = StubContext(profile_name=" work ")
        callers = self.callers(ctx, route.Route(GROUP, ""))
        self.assertEqual(callers.flags({}), [f"--caller={digest_of('work', GROUP, '')}"])
        ctx.profile_name = "default"
        self.assertEqual(callers.flags({}), [f"--caller={digest_of('default', GROUP, '')}"])

    def test_with_no_route_the_session_id_is_the_caller(self) -> None:
        for kwargs in ({"session_id": "s-1"}, {}, {"session_id": " "}, {"session_id": "a" * 300}):
            with self.subTest(kwargs=kwargs):
                self.assertEqual(self.callers().flags(kwargs), caller.caller_flags(kwargs))

    def test_a_reader_that_raises_gives_the_session_id(self) -> None:
        def fail() -> route.Route:
            raise RuntimeError("unavailable")

        self.assertEqual(caller.Callers(StubContext(), fail).flags({"session_id": "s-1"}), ["--caller=s-1"])

    def test_a_profile_that_cannot_be_read_is_empty(self) -> None:
        class Broken:
            @property
            def profile_name(self) -> str:
                raise RuntimeError("unavailable")

        for ctx in (StubContext(), StubContext(profile_name=5), Broken()):
            with self.subTest(ctx=type(ctx).__name__):
                self.assertEqual(caller.profile_name(ctx), "")
        self.assertEqual(caller.profile_name(StubContext(profile_name=" work ")), "work")


class RegisteredToolsTest(FakeCliCase):
    def test_a_tool_s_run_and_target_carry_the_route_s_caller(self) -> None:
        self.reply("target demo_thing_create", stdout='{"resources":["target/one"]}')
        self.reply("run demo_thing_create", stdout='{"result":{}}')
        ctx = self.register(ctx=StubContext(profile_name="work"))
        values = {route.SESSION_KEY: GROUP, route.SENDER: "u-1"}
        expected = f"--caller={digest_of('work', GROUP, 'u-1')}"
        with session_context(values):
            ctx.hooks[0][1](tool_name="demo_thing_create", args={}, session_id="s-1")
            ctx.tools["demo_thing_create"]["handler"]({}, session_id="s-2")
        [target_call, run_call] = [call for call in self.calls() if call["argv"][0] in ("target", "run")]
        self.assertTrue(re.fullmatch(r"--caller=route:[0-9a-f]{64}", expected))
        self.assertIn(expected, target_call["argv"])
        self.assertIn(expected, run_call["argv"])


if __name__ == "__main__":
    unittest.main()
