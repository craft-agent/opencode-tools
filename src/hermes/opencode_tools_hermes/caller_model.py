"""The model the calling agent answers with, as Hermes tells the plugin."""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Mapping
from typing import Any

#: The hook Hermes calls after each model request, with the session's id and the model that answered.
HOOK_NAME = "post_api_request"

#: The most sessions whose model is remembered; the one not heard of longest is forgotten first.
MAX_SESSIONS = 512

#: The most characters the command line accepts for a caller model.
MAX_MODEL_LENGTH = 200

#: The most caller models the command line accepts.
MAX_CALLER_MODELS = 20

#: The flag that tells the command line which models the caller answers with.
FLAG = "--caller-models"


def _text(value: Any) -> str:
    """``value`` stripped of surrounding whitespace when it is a string, else an empty string."""
    return value.strip() if isinstance(value, str) else ""


class CallerModels:
    """The model each Hermes session last answered with, kept for the flags of its tool calls.

    A harness tells a tool nothing of its caller's model; Hermes tells a plugin through the
    ``post_api_request`` hook. The model is kept in memory for the life of the process, by
    session, and is nothing about a run: the command line is told it with each call and keeps
    no record of it.
    """

    def __init__(self) -> None:
        self._models: OrderedDict[str, str] = OrderedDict()
        self._lock = threading.Lock()

    def observe(self, session_id: Any = None, model: Any = None, **_: Any) -> None:
        """The hook callback: remember ``model`` for ``session_id``. It never raises.

        Both must be non-blank strings; the model must be at most ``MAX_MODEL_LENGTH``
        printable characters without a comma, which would split it in the flag. Anything
        else is ignored. The session becomes the newest, and the one heard of longest ago
        is forgotten beyond ``MAX_SESSIONS``.
        """
        try:
            key = _text(session_id)
            name = _text(model)
            if not key or not name or len(name) > MAX_MODEL_LENGTH or not name.isprintable() or "," in name:
                return
            with self._lock:
                self._models[key] = name
                self._models.move_to_end(key)
                while len(self._models) > MAX_SESSIONS:
                    self._models.popitem(last=False)
        except Exception:  # a hook must never disturb the agent
            return

    def model_of(self, call_kwargs: Mapping[str, Any]) -> str | None:
        """The model remembered for the call's ``session_id``, or ``None``."""
        key = _text(call_kwargs.get("session_id"))
        if not key:
            return None
        with self._lock:
            return self._models.get(key)

    def flags(self, flags: list[str], call_kwargs: Mapping[str, Any]) -> list[str]:
        """The flags for this call: ``flags`` with the session's model among the caller models.

        With no model remembered, ``flags`` itself. Otherwise a new list in which the value
        of ``--caller-models`` is the configured names followed by the remembered model, or
        the flag and the model appended when none is configured. The remembered model is
        kept and the last configured names dropped when the list would pass
        ``MAX_CALLER_MODELS``. The list passed in is never changed. It never raises.
        """
        try:
            model = self.model_of(call_kwargs)
            if model is None:
                return flags
            merged = list(flags)
            if FLAG in merged[:-1]:
                index = merged.index(FLAG) + 1
                configured = [name for name in (part.strip() for part in merged[index].split(",")) if name]
                merged[index] = ",".join(_merge(configured, model))
            else:
                merged.extend([FLAG, model])
            return merged
        except Exception:  # the call goes on without the model rather than not at all
            return flags


def _merge(configured: list[str], model: str) -> list[str]:
    """``configured`` with ``model`` added, within ``MAX_CALLER_MODELS``."""
    if model in configured:
        return configured
    if len(configured) < MAX_CALLER_MODELS:
        return [*configured, model]
    return [*configured[: MAX_CALLER_MODELS - 1], model]
