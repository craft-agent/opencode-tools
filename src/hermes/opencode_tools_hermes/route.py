"""The conversation a call belongs to, as Hermes' gateway binds it around a turn.

A tool handler is told its session and task ids only. Hermes runs a tool in a copy of its turn's
context, where the route is bound; a thread the plugin starts has none.
"""

from __future__ import annotations

from dataclasses import dataclass

#: The names Hermes' session context knows the session key and the sender's id by.
SESSION_KEY = "HERMES_SESSION_KEY"
SENDER = "HERMES_SESSION_USER_ID"


@dataclass(frozen=True)
class Route:
    """A conversation's route: the gateway's session key, exactly as Hermes gave it, and the sender's id (``""`` when none)."""

    key: str
    sender: str


def read_route() -> Route | None:
    """The route bound in the calling context, or ``None``. It never raises.

    ``gateway.session_context`` is imported here and not at module level: the plugin loads where
    Hermes' package is absent. A session key that is not a string, or is blank, is no route.
    """
    try:
        from gateway.session_context import get_session_env

        key = get_session_env(SESSION_KEY)
        if not isinstance(key, str) or not key.strip():
            return None
        sender = get_session_env(SENDER)
        return Route(key=key, sender=sender.strip() if isinstance(sender, str) else "")
    except Exception:
        return None
