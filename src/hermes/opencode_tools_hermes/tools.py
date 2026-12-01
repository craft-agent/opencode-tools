"""Registering the tools the command line lists, and running one through it."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from typing import Any

from .approval import (
    GUARD_FAILED_TEXT,
    PIN_ARGUMENT,
    REFUSAL_FAILED_TEXT,
    Guard,
    Refusal,
    parse_pin,
    run_arguments,
)
from .caller import CallerFlags, caller_flags
from .caller_model import CallerModels
from .context import PluginContext
from .listing import READ_CLASS, ToolInfo
from .notifier import Notifiers
from .output import error_result, failure_message, read_document
from . import project
from .runtime import CALL_MARGIN_SECONDS, CliError, Runtime, agent_cwd

#: The toolset name of a tool in ``hermes tools``: the package's toolset after this prefix.
TOOLSET_PREFIX = f"{project.PLUGIN_NAME}-"

#: The emoji each toolset is shown with.
TOOLSET_EMOJI = project.TOOLSET_EMOJI


def call_timeout(wait_seconds: float) -> float:
    """How long the plugin lets one call run: the tool's own limit ``wait_seconds`` and the margin after it."""
    return wait_seconds + CALL_MARGIN_SECONDS


def registered_parameters(input_schema: dict[str, Any]) -> dict[str, Any]:
    """The parameters a tool is registered with: its input schema without the root's ``additionalProperties: false``.

    Hermes refuses a call carrying a name a closed schema does not declare, and the pin hook adds ``PIN_ARGUMENT`` to
    every non-read call. The command line still refuses an unknown argument, as ``invalid_argument``.
    """
    if input_schema.get("additionalProperties") is not False:
        return input_schema
    return {key: value for key, value in input_schema.items() if key != "additionalProperties"}


def make_handler(
    runtime: Runtime,
    tool_id: str,
    flags: list[str],
    guard: Guard | None = None,
    *,
    timeout: float = call_timeout(project.DEFAULT_WAIT_SECONDS),
    caller_models: CallerModels | None = None,
    caller: CallerFlags = caller_flags,
    refusal: Refusal | None = None,
    notifiers: Notifiers | None = None,
) -> Callable[..., str]:
    """The handler Hermes calls for one tool: it takes the arguments as one dict and never raises.

    The command line is ended after ``timeout`` seconds. With ``caller_models``, the model the
    call's session answers with is added to the flags. A ``refusal`` is checked before anything
    runs, and one that raises refuses the call; ``caller`` gives the caller flag of each call.
    With ``notifiers``, a successful result is passed through them, which may add a note that a
    notification follows.

    The pin the pin hook set (``PIN_ARGUMENT``) is taken out of the arguments and, when it is a
    pin, passed to ``run`` as ``--pin``; anything else runs as if there were none.
    """

    def handler(args: dict[str, Any], **kwargs: Any) -> str:
        try:
            if refusal is not None:
                try:
                    refused = refusal(kwargs)
                except Exception:
                    refused = REFUSAL_FAILED_TEXT
                if refused is not None:
                    return error_result(refused or REFUSAL_FAILED_TEXT)
            if guard is not None and (refused := guard()) is not None:
                return error_result(refused or GUARD_FAILED_TEXT)
            pin = parse_pin(args.get(PIN_ARGUMENT))
            run_flags = flags if caller_models is None else caller_models.flags(flags, kwargs)
            cwd = agent_cwd()
            caller_args = caller(kwargs)
            result = runtime.run(
                ["run", tool_id, "--cwd", cwd, *run_flags, *caller_args, *([f"--pin={pin}"] if pin else [])],
                stdin=json.dumps(run_arguments(args)),
                timeout=timeout,
            )
        except CliError as error:
            return error_result(str(error))
        except Exception as error:  # a tool call must reach the model as a result, whatever went wrong
            return error_result(f"{tool_id} could not run: {error}")
        document = read_document(result.stdout)
        if result.code == 0 and document is not None and "result" in document:
            text = result.stdout.strip()
            if notifiers is None:
                return text
            return notifiers.told(document, text, cwd=cwd, flags=run_flags, caller=caller_args)
        return error_result(failure_message(result.code, result.stdout, result.stderr))

    return handler


def register_tools(
    ctx: PluginContext,
    runtime: Runtime,
    tools: list[ToolInfo],
    flags: list[str],
    emoji: Mapping[str, str] | None = None,
    guard: Guard | None = None,
    *,
    timeout: float = call_timeout(project.DEFAULT_WAIT_SECONDS),
    caller_models: CallerModels | None = None,
    caller: CallerFlags = caller_flags,
    refusal: Refusal | None = None,
    notifiers: Notifiers | None = None,
) -> None:
    """Register each listed tool under its own ID, grouped in one Hermes toolset per package toolset.

    The ``refusal``, ``caller`` and ``notifiers`` go to every tool, reads included; the ``guard`` to writes only.
    """
    toolset_emoji = TOOLSET_EMOJI if emoji is None else emoji
    for tool in tools:
        ctx.register_tool(
            name=tool.id,
            toolset=TOOLSET_PREFIX + tool.toolset.replace("_", "-"),
            schema={
                "name": tool.id,
                "description": tool.description,
                "parameters": registered_parameters(tool.input_schema),
            },
            handler=make_handler(
                runtime,
                tool.id,
                flags,
                guard if tool.write_class != READ_CLASS else None,
                timeout=timeout,
                caller_models=caller_models,
                caller=caller,
                refusal=refusal,
                notifiers=notifiers,
            ),
            emoji=toolset_emoji.get(tool.toolset, ""),
            description=tool.title,
        )
