"""The plugin's entry point."""

from __future__ import annotations

import logging

from .approval import register_approval
from .caller import Callers
from .caller_model import HOOK_NAME, CallerModels
from .context import PluginContext
from .listing import list_tools
from .notifier import WAIT_TOOL, Notifiers
from . import project
from . import refusal as refusal_module
from .refusal import Children, make_refusal
from .required import make_guard
from .runtime import Unavailable, locate_runtime
from .settings import (
    SettingsError, emoji_setting, grant_flags, language_setting, notify_setting, option_flags, require_plugins_setting,
    settings_flags, wait_seconds_setting,
)
from .skills import register_skills
from .tools import call_timeout, register_tools

logger = logging.getLogger(__name__)


def register(ctx: PluginContext) -> None:
    """Register the selected tools, approval hook and skills, guarding writes for required plugins.

    A skill linked to a toolset is registered only when a selected tool has it.

    Every tool refuses a delegated subagent's call and one from a session no person converses in;
    the child sessions come from the ``subagent_start`` hook. A call's caller is its conversation's
    route when Hermes binds one, else its session id. With the ``notify`` setting on, a call whose
    result shows a run ``running`` in a chat on a messaging platform, or in a conversation one of
    Hermes' apps started, starts a notifier that hands the run's next stop to that conversation (see
    ``notifier``); it needs ``opencode_run_read`` selected.

    The tools run in the package's command line, so node and ``dist/cli.js``
    must be there and ``list`` must answer. When they are not, or a setting is
    wrong, this logs one warning and registers nothing; it never raises.
    """
    try:
        runtime = locate_runtime()
        flags = settings_flags(ctx)
        required_names = require_plugins_setting(ctx)
        notify = notify_setting(ctx)
        tools = list_tools(runtime, flags)
    except (Unavailable, SettingsError) as error:
        logger.warning("%s is not available and registers nothing: %s", project.PLUGIN_NAME, error)
        return

    guard = make_guard(ctx, required_names)
    timeout = call_timeout(wait_seconds_setting(ctx))
    caller_models = CallerModels()
    callers = Callers(ctx)
    children = Children()
    refusal = make_refusal(ctx, children)
    notifiers = Notifiers(ctx, runtime, enabled=notify and any(tool.id == WAIT_TOOL for tool in tools))
    register_tools(
        ctx, runtime, tools, flags, emoji_setting(ctx), guard=guard, timeout=timeout, caller_models=caller_models,
        caller=callers.flags, refusal=refusal, notifiers=notifiers,
    )
    register_approval(
        ctx, runtime, tools, language_setting(ctx), [*option_flags(ctx), *grant_flags(ctx)], guard=guard,
        caller=callers.flags, refusal=refusal,
    )
    ctx.register_hook(HOOK_NAME, caller_models.observe)
    ctx.register_hook(refusal_module.HOOK_NAME, children.observe)
    register_skills(ctx, runtime.skills_dir, {tool.toolset for tool in tools})
