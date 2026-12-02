"""The app's TypeScript engine, bundled into engine.js by ``npm run build:python``, running in an embedded V8."""

import atexit
import json
import threading
from importlib.resources import files
from typing import Any

from py_mini_racer import MiniRacer


class SetupFormatError(ValueError):
    """The setup isn't one the app would open. The message names the offending path, as the app's does."""


class EngineError(RuntimeError):
    """The engine refused a call, e.g. an unknown source id."""


_context: MiniRacer | None = None
_lock = threading.Lock()


def call(name: str, *args: Any) -> Any:
    """Runs ``calls[name](*args)`` from src/pythonApi.ts and returns its result as plain Python data."""
    global _context
    with _lock:
        if _context is None:
            _context = MiniRacer()
            # Left open, it hangs Python 3.13 at exit (mini-racer 0.14).
            atexit.register(_context.close)
            _context.eval(files(__package__).joinpath("engine.js").read_text(encoding="utf-8"))
        # JSON string literals are JS string literals, and eval costs half what MiniRacer.call does.
        reply = json.loads(_context.eval(f"opticsBench.call({json.dumps(name)}, {json.dumps(json.dumps(args))})"))
    if "error" in reply:
        error = SetupFormatError if reply["error"] == "SetupFormatError" else EngineError
        raise error(reply["message"])
    return reply["ok"]
