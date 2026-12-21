"""The slice of Hermes' plugin context this package uses."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol


class PluginContext(Protocol):
    """What ``register(ctx)`` is handed; Hermes' ``PluginContext`` provides all of it.

    ``session_surface()`` is read when present (see ``approval.session_surface``).
    ``has_plugin(name)`` is read when present to check required plugins (see ``required.missing_plugins``).
    ``profile_name`` is read when present, for a conversation's caller (see ``caller.profile_name``).
    ``in_delegated_child()`` is read when present, to refuse a delegated subagent (see ``refusal.delegated``).
    ``inject_message(content, session_key=...)`` is used when present, to hand a notice to a conversation
    (see ``notifier.Notifiers``); ``display_kind="hidden"`` is passed too when the method takes it
    (see ``notifier.takes_display_kind``).
    """

    def get_config(self, key: str, default: Any = None) -> Any:
        """Read ``plugins.entries.<plugin>.settings.<key>``."""

    def register_tool(
        self,
        name: str,
        toolset: str,
        schema: dict[str, Any],
        handler: Callable[..., str],
        description: str = "",
        emoji: str = "",
    ) -> Any:
        """Add a tool to the agent."""

    def register_hook(self, hook_name: str, callback: Callable[..., Any]) -> Any:
        """Add a lifecycle hook callback."""

    def register_skill(self, name: str, path: Path, description: str = "") -> Any:
        """Add a read-only skill, shown as ``<plugin>:<name>``."""
