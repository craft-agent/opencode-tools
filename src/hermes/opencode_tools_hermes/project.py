"""The plugin's identity and constants that differ between tool packages."""

from __future__ import annotations

#: The plugin's name: used as a log prefix, approval rule key prefix and Hermes toolset prefix.
PLUGIN_NAME = "opencode-tools"

#: The built command-line name used in error and log messages.
CLI_NAME = "opencode-tools-cli"

#: Every tool ID starts with ``<TOOL_PREFIX>_``: ``PROJECT.toolPrefix`` in ``src/project.ts``.
TOOL_PREFIX = "opencode"

#: The prefix skills start with: skills named ``<SKILL_PREFIX><topic>`` are registered without it.
SKILL_PREFIX = "opencode-"

#: The environment variables that hold a secret: the grant key, the tools' credentials and what goes with a credential,
#: such as its account's ID. A name that ends in ``*`` stands for every variable that starts so. Where one gateway
#: serves several profiles, a tool gets the calling profile's value of each or none. Write SECRET_VARIABLES on one
#: line with double quotes.
SECRET_VARIABLES: list[str] = ["OPENCODE_TOOLS_GRANT_KEY"]

#: The emoji each toolset is shown with; empty by default until a project adds its own.
TOOLSET_EMOJI: dict[str, str] = {}

#: The settings the tools themselves read: each snake_case name and a type (``text``, ``boolean``, ``number``,
#: ``list``, ``path``, ``paths`` or ``json``, a mapping forwarded as JSON text) or a dict with ``type`` and optional
#: bounds (``integer``, ``min``, ``max``), as in ``src/project.ts``. Write OPTIONS on one line with double quotes.
#: A setting ``a_b`` becomes ``--a-b``.
OPTIONS: dict[str, str | dict[str, object]] = {"roles": "json", "wait_seconds": {"type": "number", "integer": True, "min": 1, "max": 3300}, "note": "text", "rules": "json", "never_approve": {"type": "list", "max": 50}, "read_roots": {"type": "paths", "max": 20}, "protected_dirs": {"type": "paths", "max": 50}, "worktree_root": "path", "target_worktree_root": "boolean", "target_worktree_root_clones": "boolean", "allowed_providers": {"type": "list", "max": 50}, "caller_models": {"type": "list", "max": 20}}

#: The prefix of every setting's environment variable, ``<ENV_PREFIX>_<SETTING>``: ``PROJECT.envPrefix`` in ``src/project.ts``.
ENV_PREFIX = "OPENCODE_TOOLS"

#: The seconds one call may take as a whole when ``wait_seconds`` is unset: ``DEFAULT_WAIT_SECONDS`` in ``src/core/deadline.ts``.
DEFAULT_WAIT_SECONDS = 50

__all__ = [
    "CLI_NAME",
    "DEFAULT_WAIT_SECONDS",
    "ENV_PREFIX",
    "OPTIONS",
    "PLUGIN_NAME",
    "SECRET_VARIABLES",
    "SKILL_PREFIX",
    "TOOLSET_EMOJI",
    "TOOL_PREFIX",
]
