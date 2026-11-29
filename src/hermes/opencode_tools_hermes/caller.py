"""Whose call the command line is told a call is."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Mapping
from typing import Any

from .route import Route, read_route

#: What a caller that stands for a conversation's route starts with.
ROUTE_PREFIX = "route:"

#: What gives the flag of a call's caller from the keyword arguments Hermes passed.
CallerFlags = Callable[[Mapping[str, Any]], list[str]]

#: The caller of a call Hermes gave no session id.
CALLER_FALLBACK = "hermes"

#: The most characters the command line accepts for a caller.
MAX_CALLER_LENGTH = 200

#: What a caller that stands for a session id the command line cannot take unchanged starts with.
DIGEST_PREFIX = "sha256:"


def caller_flags(call_kwargs: Mapping[str, Any]) -> list[str]:
    """The flag that tells the command line whose call this is.

    The caller is the Hermes session id stripped of surrounding whitespace, when it is a string
    of at most ``MAX_CALLER_LENGTH`` printable characters. A missing, non-string or blank id gives
    ``CALLER_FALLBACK``; an id that is too long or holds a control or non-space whitespace
    character gives ``sha256:`` and the SHA-256 digest of its UTF-8 bytes, so it is never cut
    into one caller with another. It never raises.

    The value is joined to its flag with ``=``, so one that starts with ``--`` is read as a value.
    """
    session_id = call_kwargs.get("session_id")
    value = session_id.strip() if isinstance(session_id, str) else ""
    if not value:
        return [f"--caller={CALLER_FALLBACK}"]
    if len(value) <= MAX_CALLER_LENGTH and value.isprintable():
        return [f"--caller={value}"]
    digest = hashlib.sha256(value.encode("utf-8", "surrogatepass")).hexdigest()
    return [f"--caller={DIGEST_PREFIX}{digest}"]


def route_caller(profile: str, route: Route) -> str:
    """The caller that stands for a conversation: ``ROUTE_PREFIX`` and the SHA-256 digest of its parts.

    The parts are the profile's name, the route's key and its sender, as a compact JSON list
    encoded as UTF-8, so no readable part of the route leaves the plugin and no two part lists
    give one text.
    """
    parts = json.dumps([profile, route.key, route.sender], ensure_ascii=False, separators=(",", ":"))
    return ROUTE_PREFIX + hashlib.sha256(parts.encode("utf-8", "surrogatepass")).hexdigest()


def profile_name(ctx: Any) -> str:
    """Hermes' ``PluginContext.profile_name`` stripped, or ``""`` when the context has none, it is not a string, or reading it raises."""
    try:
        value = getattr(ctx, "profile_name", None)
    except Exception:
        return ""
    return value.strip() if isinstance(value, str) else ""


class Callers:
    """Whose call a call is: its conversation's, else its session's."""

    def __init__(self, ctx: Any, read: Callable[[], Route | None] = read_route) -> None:
        self._ctx = ctx
        self._read = read

    def flags(self, call_kwargs: Mapping[str, Any]) -> list[str]:
        """The caller flag of a call: its route's when ``read`` gives one, else ``caller_flags``.

        The profile is read at each call, since one process can serve several profiles. A reader
        that raises gives no route. It never raises.
        """
        try:
            route = self._read()
            if route is not None:
                return [f"--caller={route_caller(profile_name(self._ctx), route)}"]
        except Exception:
            pass
        return caller_flags(call_kwargs)
