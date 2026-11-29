"""Tests of the caller model: what the hook remembers and how it joins a tool call's flags."""

from __future__ import annotations

import importlib
import unittest
from typing import Any

from support import IMPL, ROOT_NAME, FakeCliCase, tools

caller_model = importlib.import_module(f"{ROOT_NAME}.{IMPL}.caller_model")

FLAG = caller_model.FLAG


class ObserveTest(unittest.TestCase):
    def test_remembers_the_last_model_of_each_session(self) -> None:
        models = caller_model.CallerModels()
        models.observe(session_id="s-1", model="acme/model-1")
        models.observe(session_id="s-2", model="model-2")
        models.observe(session_id="s-1", model="model-2")
        self.assertEqual(models.model_of({"session_id": "s-1"}), "model-2")
        self.assertEqual(models.model_of({"session_id": "s-2"}), "model-2")
        self.assertIsNone(models.model_of({"session_id": "s-3"}))

    def test_strips_the_session_id_and_the_model(self) -> None:
        models = caller_model.CallerModels()
        models.observe(session_id=" s-1 ", model=" acme/model-1 ")
        self.assertEqual(models.model_of({"session_id": "s-1"}), "acme/model-1")

    def test_ignores_a_missing_blank_or_non_string_session_or_model(self) -> None:
        models = caller_model.CallerModels()
        for session_id, model in (
            (None, "model-1"), ("", "model-1"), ("  ", "model-1"), (5, "model-1"), (["s"], "model-1"),
            ("s-1", None), ("s-1", ""), ("s-1", "  "), ("s-1", 5), ("s-1", ["model-1"]),
        ):
            with self.subTest(session_id=session_id, model=model):
                models.observe(session_id=session_id, model=model)
                self.assertIsNone(models.model_of({"session_id": "s-1"}))
        models.observe()
        self.assertIsNone(models.model_of({}))

    def test_ignores_a_model_the_command_line_cannot_take(self) -> None:
        models = caller_model.CallerModels()
        models.observe(session_id="s-1", model="acme/model-1")
        for model in ("a" * (caller_model.MAX_MODEL_LENGTH + 1), "model\x00-2", "model\n2", "model-2,model-3"):
            with self.subTest(model=model):
                models.observe(session_id="s-1", model=model)
                self.assertEqual(models.model_of({"session_id": "s-1"}), "acme/model-1")

    def test_takes_a_model_of_the_longest_length(self) -> None:
        models = caller_model.CallerModels()
        model = "a" * caller_model.MAX_MODEL_LENGTH
        models.observe(session_id="s-1", model=model)
        self.assertEqual(models.model_of({"session_id": "s-1"}), model)

    def test_never_raises_on_odd_keyword_arguments(self) -> None:
        models = caller_model.CallerModels()
        models.observe(session_id="s-1", model="model-1", api_call_count=3, usage={"x": object()}, extra=None)
        models.observe(session_id=object(), model=object())
        models.observe(None, None, platform="p")
        self.assertEqual(models.model_of({"session_id": "s-1"}), "model-1")

    def test_forgets_the_oldest_session_beyond_the_most_remembered(self) -> None:
        models = caller_model.CallerModels()
        for number in range(caller_model.MAX_SESSIONS + 1):
            models.observe(session_id=f"s-{number}", model="model-1")
        self.assertIsNone(models.model_of({"session_id": "s-0"}))
        self.assertEqual(models.model_of({"session_id": "s-1"}), "model-1")
        self.assertEqual(models.model_of({"session_id": f"s-{caller_model.MAX_SESSIONS}"}), "model-1")

    def test_a_session_heard_of_again_is_not_the_oldest(self) -> None:
        models = caller_model.CallerModels()
        for number in range(caller_model.MAX_SESSIONS):
            models.observe(session_id=f"s-{number}", model="model-1")
        models.observe(session_id="s-0", model="model-2")
        models.observe(session_id="new", model="model-1")
        self.assertEqual(models.model_of({"session_id": "s-0"}), "model-2")
        self.assertIsNone(models.model_of({"session_id": "s-1"}))


class FlagsTest(unittest.TestCase):
    def models(self, model: str = "acme/model-1", session_id: str = "s-1") -> Any:
        models = caller_model.CallerModels()
        models.observe(session_id=session_id, model=model)
        return models

    def test_is_unchanged_with_nothing_remembered(self) -> None:
        flags = ["--toolsets", "things"]
        self.assertIs(caller_model.CallerModels().flags(flags, {"session_id": "s-1"}), flags)
        self.assertIs(self.models().flags(flags, {"session_id": "s-2"}), flags)

    def test_a_call_without_a_session_id_gets_the_flags_unchanged(self) -> None:
        flags = [FLAG, "model-2"]
        models = self.models()
        for kwargs in ({}, {"session_id": None}, {"session_id": ""}, {"session_id": 5}):
            with self.subTest(kwargs=kwargs):
                self.assertIs(models.flags(flags, kwargs), flags)

    def test_appends_the_flag_when_none_is_configured(self) -> None:
        result = self.models().flags(["--toolsets", "things"], {"session_id": "s-1"})
        self.assertEqual(result, ["--toolsets", "things", FLAG, "acme/model-1"])

    def test_merges_into_the_configured_flag_with_the_configured_first(self) -> None:
        result = self.models().flags(["--toolsets", "things", FLAG, "model-2, model-3,,", "--x", "y"], {"session_id": "s-1"})
        self.assertEqual(result, ["--toolsets", "things", FLAG, "model-2,model-3,acme/model-1", "--x", "y"])

    def test_adds_no_duplicate_of_a_configured_model(self) -> None:
        result = self.models().flags([FLAG, "model-2,acme/model-1"], {"session_id": "s-1"})
        self.assertEqual(result, [FLAG, "model-2,acme/model-1"])

    def test_keeps_the_remembered_model_and_the_first_configured_within_the_cap(self) -> None:
        configured = [f"c-{number}" for number in range(caller_model.MAX_CALLER_MODELS)]
        result = self.models().flags([FLAG, ",".join(configured)], {"session_id": "s-1"})
        self.assertEqual(result[0], FLAG)
        names = result[1].split(",")
        self.assertEqual(names, [*configured[: caller_model.MAX_CALLER_MODELS - 1], "acme/model-1"])
        self.assertEqual(len(names), caller_model.MAX_CALLER_MODELS)

    def test_does_not_change_the_list_passed_in(self) -> None:
        for flags in (["--toolsets", "things"], [FLAG, "model-2"]):
            with self.subTest(flags=flags):
                before = list(flags)
                result = self.models().flags(flags, {"session_id": "s-1"})
                self.assertIsNot(result, flags)
                self.assertEqual(flags, before)

    def test_a_flag_without_a_value_gets_its_own_flag_and_model(self) -> None:
        result = self.models().flags([FLAG], {"session_id": "s-1"})
        self.assertEqual(result, [FLAG, FLAG, "acme/model-1"])

    def test_never_raises(self) -> None:
        flags = [FLAG, 5]  # type: ignore[list-item]
        self.assertIs(self.models().flags(flags, {"session_id": "s-1"}), flags)


class HandlerTest(FakeCliCase):
    def run_argv(self, handler: Any, **kwargs: Any) -> list[str]:
        self.log.unlink(missing_ok=True)
        self.write_fixture()
        handler({}, **kwargs)
        [call] = [call for call in self.calls() if call["argv"][0] == "run"]
        return call["argv"]

    def test_passes_the_merged_flag_for_the_session_of_the_call_only(self) -> None:
        self.reply("run demo_thing_create", stdout='{"result":{}}')
        models = caller_model.CallerModels()
        models.observe(session_id="s-1", model="acme/model-1")
        handler = tools.make_handler(self.runtime, "demo_thing_create", [FLAG, "model-2"], caller_models=models)
        self.assertEqual(
            self.run_argv(handler, session_id="s-1")[4:],
            [FLAG, "model-2,acme/model-1", "--caller=s-1"],
        )
        self.assertEqual(self.run_argv(handler, session_id="s-2")[4:], [FLAG, "model-2", "--caller=s-2"])
        self.assertEqual(self.run_argv(handler)[4:], [FLAG, "model-2", "--caller=hermes"])

    def test_without_caller_models_the_flags_are_as_configured(self) -> None:
        self.reply("run demo_thing_create", stdout='{"result":{}}')
        handler = tools.make_handler(self.runtime, "demo_thing_create", ["--toolsets", "things"])
        self.assertEqual(self.run_argv(handler, session_id="s-1")[4:], ["--toolsets", "things", "--caller=s-1"])

    def test_register_registers_the_hook_and_the_tools_use_what_it_heard(self) -> None:
        self.reply("run demo_thing_create", stdout='{"result":{}}')
        ctx = self.register(config={"caller_models": ["model-2"]})
        [(name, hook)] = [(name, hook) for name, hook in ctx.hooks if name == caller_model.HOOK_NAME]
        self.assertEqual(name, "post_api_request")
        hook(session_id="s-1", model="acme/model-1", task_id="t1")
        handler = ctx.tools["demo_thing_create"]["handler"]
        self.assertEqual(
            self.run_argv(handler, session_id="s-1")[4:],
            [FLAG, "model-2,acme/model-1", "--caller=s-1"],
        )
        self.assertEqual(self.run_argv(handler, session_id="s-2")[4:], [FLAG, "model-2", "--caller=s-2"])


if __name__ == "__main__":
    unittest.main()
