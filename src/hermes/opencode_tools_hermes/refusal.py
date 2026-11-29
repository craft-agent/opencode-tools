"""The calls that get no tool: a delegated subagent's, and one from a session no person converses in."""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Mapping
from typing import Any

from .approval import REFUSAL_FAILED_TEXT, Refusal, error_text, session_surface
from .context import PluginContext

#: The hook Hermes calls once for each delegated subagent, with its session's id.
HOOK_NAME = "subagent_start"

#: The most subagent sessions remembered; the one heard of longest ago is forgotten first.
MAX_CHILDREN = 1024

#: The surfaces of a session no person converses in: another agent's request, a request over HTTP, a webhook.
NO_PERSON_SURFACES = frozenset({"a2a", "api_server", "webhook", "msgraph_webhook"})

#: The refusal reason of a delegated subagent's call.
DELEGATED_REASON = "delegated_subagent"

#: The refusal reason of a call from a session no person converses in.
NO_PERSON_REASON = "no_person"


def _text(value: Any) -> str:
    """``value`` stripped of surrounding whitespace when it is a string, else an empty string."""
    return value.strip() if isinstance(value, str) else ""


class Children:
    """The session ids of delegated subagents, as ``subagent_start`` gave them; in memory, bounded, thread-safe."""

    def __init__(self) -> None:
        self._ids: OrderedDict[str, None] = OrderedDict()
        self._lock = threading.Lock()

    def observe(self, child_session_id: Any = None, **_: Any) -> None:
        """The hook callback: remember ``child_session_id``. It never raises.

        A blank or non-string id is ignored. The id becomes the newest, and the one heard of
        longest ago is forgotten beyond ``MAX_CHILDREN``.
        """
        try:
            key = _text(child_session_id)
            if not key:
                return
            with self._lock:
                self._ids[key] = None
                self._ids.move_to_end(key)
                while len(self._ids) > MAX_CHILDREN:
                    self._ids.popitem(last=False)
        except Exception:  # a hook must never disturb the agent
            return

    def holds(self, session_id: Any) -> bool:
        """Whether ``session_id``, stripped, was given as a child's. It never raises."""
        try:
            key = _text(session_id)
            with self._lock:
                return bool(key) and key in self._ids
        except Exception:
            return False


def delegated(ctx: Any, children: Children, call_kwargs: Mapping[str, Any]) -> bool:
    """Whether the call is a delegated subagent's.

    It is when the context's ``in_delegated_child()`` exists and returns exactly ``True`` (one
    that raises or is absent says nothing), or when ``children`` holds the call's session id.
    """
    try:
        check = getattr(ctx, "in_delegated_child", None)
        if callable(check) and check() is True:
            return True
    except Exception:
        pass
    return children.holds(call_kwargs.get("session_id"))


def make_refusal(ctx: PluginContext, children: Children) -> Refusal:
    """The check of each call: the refusal text of a call that gets no tool, or ``None``. It never raises.

    A delegated call is told first, so a subagent of a session no person converses in is told it
    is a subagent. An unknown, empty or unreadable surface is not refused.
    """

    def refusal(call_kwargs: Mapping[str, Any]) -> str | None:
        try:
            if delegated(ctx, children, call_kwargs):
                text = error_text({
                    "code": "forbidden",
                    "message": (
                        "A delegated subagent cannot use these tools: a run belongs to the conversation that "
                        "started it. Hand what you need back to the agent that delegated to you."
                    ),
                    "details": {"reason": DELEGATED_REASON},
                })
                # ``error_text`` is ``None`` only for a malformed error object, which this one is not; refuse all the same.
                return REFUSAL_FAILED_TEXT if text is None else text
            surface = session_surface(ctx)
            if surface in NO_PERSON_SURFACES:
                text = error_text({
                    "code": "forbidden",
                    "message": f"These tools serve a person's conversation, and a session on {surface} has none.",
                    "details": {"reason": NO_PERSON_REASON, "surface": surface},
                })
                return REFUSAL_FAILED_TEXT if text is None else text
            return None
        except Exception:
            return REFUSAL_FAILED_TEXT

    return refusal
