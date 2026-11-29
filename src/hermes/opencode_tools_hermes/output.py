"""What the command line wrote, read as a result or as a failure, and the error result a tool call returns."""

from __future__ import annotations

import json
from typing import Any

from . import project
from .approval import error_text


def error_result(message: str) -> str:
    """The JSON a failed call returns to the model."""
    return json.dumps({"error": message})


def read_document(stdout: str) -> dict[str, Any] | None:
    """The JSON object a command line wrote, or ``None`` when it wrote something else."""
    try:
        document = json.loads(stdout)
    except json.JSONDecodeError:
        return None
    return document if isinstance(document, dict) else None


def failure_message(code: int, stdout: str, stderr: str) -> str:
    """What a command line that did not succeed said: its ``<code>: <message>`` and details line, or its stderr."""
    error = (read_document(stdout) or {}).get("error")
    message = error_text(error)
    if message is not None:
        return message
    detail = stderr.strip() or f"exit status {code}"
    return f"{project.CLI_NAME} failed: {detail}"
