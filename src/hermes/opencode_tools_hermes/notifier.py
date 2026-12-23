"""The notifier: a thread that waits on a run and hands its conversation one notice at its next stop.

It is started from a tool handler, in the handler's thread, which is the only one with Hermes' session
context: the conversation's key, the working directory and the caller are read there and handed to it.
Which runs have a notifier is kept in memory only; it is nothing about a run, and no record of one.
"""

from __future__ import annotations

import inspect
import json
import logging
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from . import project
from .approval import session_surface
from .context import PluginContext
from .notice import RUN_READ_TOOL, notice_of, unread_notice
from .output import failure_message, read_document
from .route import Route, read_route
from .runtime import CALL_MARGIN_SECONDS, CliError, CliResult, Runtime

logger = logging.getLogger(__name__)

#: How long a notifier waits for a run's next stop before it says the run is still running, in seconds.
NOTIFY_SECONDS = 1200

#: The most notifiers at once; a run past it gets none, and its result does not promise one.
MAX_NOTIFIERS = 32

#: The surfaces no notice is handed to: a session the command line, the TUI or an editor started (``local`` is
#: its platform's own name, which a Hermes that binds no launch policy gives) and Hermes' own workers'. A chat
#: on a messaging platform gets one, and so does ``desktop``: a conversation one of Hermes' apps started (the
#: desktop app, the Webapp, Hermes Mobile), whatever client sent the turn. The turn a notice starts keeps the
#: conversation's surface and names no client, so the surface is what tells.
NO_NOTIFIER_SURFACES = frozenset({"cli", "tui", "acp", "local", "tool", "codex", "gateway", "kanban"})

#: The tool a notifier waits with.
WAIT_TOOL = RUN_READ_TOOL

#: The flag that sets how long one call waits.
WAIT_FLAG = "--wait-seconds"

#: What a result says when a notifier waits on its run.
NOTE = (
    f"A notification follows at this run's next stop, or after {NOTIFY_SECONDS // 60} minutes without one: "
    "end this turn instead of waiting for it."
)

#: What a notice is handed over as, to a Hermes whose ``inject_message`` takes ``display_kind``: the notice is
#: written for the agent, so that Hermes stores its row hidden and no app shows it to the person as a message.
NOTICE_DISPLAY_KIND = "hidden"

#: The key the note is added under, beside ``result``.
NOTE_KEY = "notification"

#: The name of a notifier's thread.
THREAD_NAME = f"{project.PLUGIN_NAME}-notifier"

#: What a notifier is keyed by: the caller's flags and the run's session.
NotifierKey = tuple[str, str]

#: What a caller that read a run's state knows of it; see ``signature``.
Signature = tuple[str, ...]


def takes_display_kind(inject: Callable[..., Any]) -> bool:
    """Whether ``inject`` names a ``display_kind`` parameter, keyword-only or not. It never raises.

    A signature that cannot be read, or one with only ``**kwargs`` (as an out-of-process plugin host's
    proxy has), is not trusted to take it.
    """
    try:
        return "display_kind" in inspect.signature(inject).parameters
    except (ValueError, TypeError):
        return False


def told_run(document: Mapping[str, Any]) -> tuple[str, Mapping[str, Any]] | None:
    """The run a successful result tells of: its session and the object that holds its ``state``.

    That is ``result`` itself when it holds a ``state`` (a start, ``get`` or ``wait``), else its ``run``
    when that is a mapping with a ``state`` (a reply). ``None`` for any other result: a list, or one
    with no state.
    """
    result = document.get("result")
    if not isinstance(result, Mapping):
        return None
    session = result.get("session")
    if not isinstance(session, str) or not session:
        return None
    run = result if isinstance(result.get("state"), str) else result.get("run")
    if isinstance(run, Mapping) and isinstance(run.get("state"), str):
        return session, run
    return None


def signature(run: Mapping[str, Any]) -> Signature | None:
    """What a caller that read this state knows: ``None`` for a run that is plainly running.

    Plainly running is the state ``running`` with no ``retry``. Any other state is its name, the sorted
    ids of the requests it waits on, ``retry`` when there is a retry, and ``waiting_total`` as text when
    it is a number.
    """
    retry = isinstance(run.get("retry"), Mapping)
    if run.get("state") == "running" and not retry:
        return None
    listed = run.get("waiting_on")
    requests = listed if isinstance(listed, list) else []
    ids = sorted(
        request["id"] for request in requests if isinstance(request, Mapping) and isinstance(request.get("id"), str)
    )
    total = run.get("waiting_total")
    return (
        str(run.get("state")),
        *ids,
        *(["retry"] if retry else []),
        *([str(total)] if isinstance(total, (int, float)) and not isinstance(total, bool) else []),
    )


def wait_flags(flags: list[str]) -> list[str]:
    """``flags`` without any ``--wait-seconds``, in either form, and the notifier's own at the end."""
    kept: list[str] = []
    skip = False
    for flag in flags:
        if skip:
            skip = False
        elif flag == WAIT_FLAG:
            skip = True
        elif not flag.startswith(f"{WAIT_FLAG}="):
            kept.append(flag)
    return [*kept, WAIT_FLAG, str(NOTIFY_SECONDS)]


@dataclass
class _Entry:
    """One run's notifier, and what the caller last read of the run's state while it waited."""

    seen: Signature | None = None


class Notifiers:
    """The notifiers of a plugin: at most one per caller and run, each a thread that ends after one notice."""

    def __init__(
        self,
        ctx: PluginContext,
        runtime: Runtime,
        *,
        enabled: bool,
        read: Callable[[], Route | None] = read_route,
        timeout: float = NOTIFY_SECONDS + CALL_MARGIN_SECONDS,
    ) -> None:
        self._ctx = ctx
        self._runtime = runtime
        self._enabled = enabled
        self._read = read
        self._timeout = timeout
        self._lock = threading.Lock()
        self._entries: dict[NotifierKey, _Entry] = {}
        self._threads: set[threading.Thread] = set()

    def threads(self) -> list[threading.Thread]:
        """The notifier threads still running, for tests and diagnosis."""
        with self._lock:
            return [thread for thread in self._threads if thread.is_alive()]

    def told(self, document: Mapping[str, Any], text: str, *, cwd: str, flags: list[str], caller: list[str]) -> str:
        """What the handler returns for a successful result ``text`` of ``document``.

        That is ``text`` itself, or the same JSON with ``NOTE_KEY`` added beside ``result`` when a
        notifier waits on the run: one that was already there, or one this call starts. A notifier is
        started when the run is plainly running, ``enabled``, the context can hand a message over, the
        call has a route, the session is a chat on a messaging platform or a conversation one of Hermes'
        apps started, and fewer than ``MAX_NOTIFIERS`` wait.
        A state the caller reads while a notifier waits is kept, so the notifier says nothing of it.

        This runs in the handler's thread and never raises.
        """
        try:
            return self._told(document, text, cwd, flags, caller)
        except Exception:  # a result that was read is returned as it is, whatever went wrong here
            return text

    def _told(self, document: Mapping[str, Any], text: str, cwd: str, flags: list[str], caller: list[str]) -> str:
        """``told``, which may raise."""
        found = told_run(document)
        if found is None or not caller:
            return text
        session, run = found
        ident = ("\n".join(caller), session)
        mark = signature(run)
        route = self._startable() if mark is None else None
        with self._lock:
            entry = self._entries.get(ident)
            if mark is not None:
                if entry is not None:
                    entry.seen = mark
                return text
            if entry is not None:
                entry.seen = None
            elif route is None or len(self._entries) >= MAX_NOTIFIERS:
                return text
            else:
                started = _Entry()
                thread = threading.Thread(
                    target=self._watch,
                    args=(ident, started, session, route.key, cwd, list(flags), list(caller)),
                    name=THREAD_NAME,
                    daemon=True,
                )
                self._entries[ident] = started
                self._threads.add(thread)
                try:
                    thread.start()
                except RuntimeError:  # no thread could be started
                    del self._entries[ident]
                    self._threads.discard(thread)
                    return text
        return json.dumps({**document, NOTE_KEY: NOTE}, ensure_ascii=False)

    def _startable(self) -> Route | None:
        """The route a notifier would hand its notice to, when the call may start one; else ``None``."""
        if not self._enabled or not callable(getattr(self._ctx, "inject_message", None)):
            return None
        route = self._read()
        surface = session_surface(self._ctx)
        return route if route is not None and surface is not None and surface not in NO_NOTIFIER_SURFACES else None

    def _close(self, ident: NotifierKey, entry: _Entry) -> Signature | None:
        """Remove ``entry`` from the registry, only if it is still the one under ``ident``; give what the caller read.

        A notifier removes its own entry and no other: once it has been removed, a later call may have
        registered a new notifier for the same run under the same key.
        """
        with self._lock:
            if self._entries.get(ident) is entry:
                del self._entries[ident]
            return entry.seen

    def _watch(
        self, ident: NotifierKey, entry: _Entry, session: str, key: str, cwd: str, flags: list[str], caller: list[str]
    ) -> None:
        """A notifier's thread: wait on the run, then hand its conversation (``key``) one notice. It never raises.

        The entry is removed once the wait is over, whatever its outcome and before the notice is handed
        over, so the turn the notice starts can start the next notifier.
        """
        try:
            try:
                outcome = self._wait(session, cwd, flags, caller)
            finally:
                seen = self._close(ident, entry)
            text = self._notice(session, outcome, seen)
            if text is not None:
                self._hand(text, session, key)
        finally:
            with self._lock:
                self._threads.discard(threading.current_thread())

    def _wait(self, session: str, cwd: str, flags: list[str], caller: list[str]) -> CliResult | str:
        """What the command line answered a ``wait`` on the run with, or the text of why it could not."""
        try:
            return self._runtime.run(
                ["run", WAIT_TOOL, "--cwd", cwd, *wait_flags(flags), *caller],
                stdin=json.dumps({"method": "wait", "session": session}),
                timeout=self._timeout,
            )
        except CliError as error:
            return str(error)
        except Exception as error:  # the wait itself must never leave the run unmentioned
            return f"the plugin could not wait for it ({type(error).__name__})"

    def _notice(self, session: str, outcome: CliResult | str, seen: Signature | None) -> str | None:
        """The notice of the run's next stop, or of why it could not be read; ``None`` when the caller read that stop."""
        try:
            if isinstance(outcome, str):
                return unread_notice(session, outcome)
            document = read_document(outcome.stdout)
            run = document.get("result") if document is not None else None
            if outcome.code != 0 or not isinstance(run, dict):
                return unread_notice(session, failure_message(outcome.code, outcome.stdout, outcome.stderr))
            mark = signature(run)
            return None if mark is not None and mark == seen else notice_of(run, minutes=NOTIFY_SECONDS // 60)
        except Exception:  # what the command line wrote is not to be trusted to be well formed
            return unread_notice(session, "what it answered could not be read")

    def _hand(self, text: str, session: str, key: str) -> None:
        """Give Hermes the notice for the conversation ``key``; log one line when it did not take it. It never raises.

        The notice is handed with ``display_kind="hidden"`` when ``inject_message`` takes that keyword
        (see ``takes_display_kind``), else without it.

        Hermes does not say why, so the line names the two causes a person can act on: the plugin's grant,
        and a conversation that is closed, as Hermes closes an app's conversation once its last viewer has
        been gone for a while.
        """
        try:
            inject = getattr(self._ctx, "inject_message", None)
            if not callable(inject):
                accepted = False
            elif takes_display_kind(inject):
                accepted = inject(text, session_key=key, display_kind=NOTICE_DISPLAY_KIND)
            else:
                accepted = inject(text, session_key=key)
        except Exception:  # what Hermes raised may hold the key or the text
            accepted = False
        if accepted is not True:
            logger.warning(
                "%s did not hand a notice of run %s to its conversation: Hermes did not take it; "
                "plugins.entries.%s.allow_gateway_injection must be true, and the conversation must still be open "
                "(Hermes closes an app's conversation sessions.orphan_end_grace_s seconds after its last viewer left)",
                project.PLUGIN_NAME,
                session,
                project.PLUGIN_NAME,
            )
