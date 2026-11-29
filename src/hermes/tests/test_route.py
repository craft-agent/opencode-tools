"""Tests of reading the conversation's route from Hermes' session context."""

from __future__ import annotations

import sys
import types
import unittest
from unittest import mock

from support import route, session_context

KEY = "agent:main:telegram:group:200:7"


class ReadRouteTest(unittest.TestCase):
    def test_no_gateway_module_gives_no_route(self) -> None:
        with mock.patch.dict(sys.modules, {"gateway": None, "gateway.session_context": None}):
            self.assertIsNone(route.read_route())

    def test_a_reader_that_raises_gives_no_route(self) -> None:
        def fail(name: str, default: str = "") -> str:
            raise RuntimeError("unavailable")

        module = types.SimpleNamespace(get_session_env=fail)
        with mock.patch.dict(sys.modules, {"gateway": types.ModuleType("gateway"), "gateway.session_context": module}):
            self.assertIsNone(route.read_route())

    def test_a_blank_or_non_string_key_gives_no_route(self) -> None:
        for value in ("", "   ", "\n", 5, None, ["a"]):
            with self.subTest(value=value), session_context({route.SESSION_KEY: value, route.SENDER: "u-1"}):
                self.assertIsNone(route.read_route())

    def test_no_key_gives_no_route(self) -> None:
        with session_context({route.SENDER: "u-1"}):
            self.assertIsNone(route.read_route())

    def test_a_key_and_a_sender_give_the_route_with_the_key_unchanged_and_the_sender_stripped(self) -> None:
        with session_context({route.SESSION_KEY: f" {KEY} ", route.SENDER: " u-1 "}):
            self.assertEqual(route.read_route(), route.Route(key=f" {KEY} ", sender="u-1"))

    def test_a_key_and_no_sender_give_an_empty_sender(self) -> None:
        for values in ({route.SESSION_KEY: KEY}, {route.SESSION_KEY: KEY, route.SENDER: 5}):
            with self.subTest(values=values), session_context(values):
                self.assertEqual(route.read_route(), route.Route(key=KEY, sender=""))


if __name__ == "__main__":
    unittest.main()
