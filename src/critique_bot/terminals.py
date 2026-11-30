# SPDX-License-Identifier: Apache-2.0
"""Terminals for the crit host page: a shell in a pseudo-terminal, in a project's folder.

A person types into it from the page (xterm.js); its output goes back as a stream of
``output`` events with a sequence number, so a page that reconnects (or opens later) gets
the scrollback and then what follows. A terminal runs with the rights of the user crit runs
as, in the project folder, like the agents' commands; it is the person's own shell, so no
permission prompts apply. POSIX only (Linux, macOS): there is no pty on Windows.

Apps layer: used by :mod:`critique_bot.host`.
"""

from __future__ import annotations

import codecs
import os
import secrets
import signal
import struct
import threading
import time
import warnings
from collections import deque
from collections.abc import Iterator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

#: Terminals one project may have open at once, and the whole host.
MAX_PER_PROJECT = 8
MAX_TOTAL = 24
#: Scrollback kept per terminal (characters); older output is dropped first.
MAX_SCROLLBACK = 1_000_000
#: One input message (a paste) at most.
MAX_INPUT = 64 * 1024

SUPPORTED = os.name == "posix"


class TerminalError(RuntimeError):
    """A terminal cannot be made, or is gone."""


def _shell() -> list[str]:
    for candidate in (os.environ.get("SHELL", ""), "/bin/bash", "/bin/sh"):
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return [candidate]
    raise TerminalError("no shell found (/bin/bash or /bin/sh)")


class Terminal:
    """One shell in a pty. ``events(since)`` follows its output; ``write`` types into it."""

    def __init__(self, project: str, cwd: Path, *, cols: int = 100, rows: int = 30) -> None:
        if not SUPPORTED:
            raise TerminalError("terminals need a POSIX system (Linux or macOS)")
        import pty

        self.id = secrets.token_hex(4)
        self.project = project
        self.cwd = Path(cwd)
        self.created = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self.cols, self.rows = _size(cols, rows)
        from critique_bot import runas

        argv = _shell()
        identity = runas.terminal()
        base = identity.env(None) if identity is not None else dict(os.environ)
        env = {**base, "TERM": "xterm-256color", "COLORTERM": "truecolor", "PWD": str(self.cwd)}
        env.pop("CRIT_HOST_TOKEN", None)  # the page's token is not the shell's business
        with warnings.catch_warnings():
            # The child calls exec at once; nothing of this process's threads runs in it.
            warnings.simplefilter("ignore", DeprecationWarning)
            pid, fd = pty.fork()
        if pid == 0:  # the child: become the shell (as the person's user in the container)
            try:
                runas.drop_in_child(identity)
                os.chdir(self.cwd)
                os.execvpe(argv[0], argv, env)
            finally:
                os._exit(127)
        self.pid = pid
        self.fd = fd
        self.exit_code: int | None = None
        self._lock = threading.Condition()
        self._events: deque[dict[str, Any]] = deque()
        self._kept = 0
        self._seq = 0
        self._closed = False
        self.resize(self.cols, self.rows)
        self._reader = threading.Thread(target=self._read, name=f"crit-terminal-{self.id}", daemon=True)
        self._reader.start()

    # ------------------------------------------------------------------ output

    def _push(self, kind: str, **fields: Any) -> None:
        with self._lock:
            self._seq += 1
            event = {"seq": self._seq, "type": kind, **fields}
            self._events.append(event)
            self._kept += len(str(fields.get("data") or ""))
            while self._kept > MAX_SCROLLBACK and len(self._events) > 1:
                old = self._events.popleft()
                self._kept -= len(str(old.get("data") or ""))
            self._lock.notify_all()

    def _read(self) -> None:
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        while True:
            try:
                chunk = os.read(self.fd, 65536)
            except OSError:
                chunk = b""
            if not chunk:
                break
            text = decoder.decode(chunk)
            if text:
                self._push("output", data=text)
        self.exit_code = self._wait()
        self._push("exit", code=self.exit_code)
        with self._lock:
            self._closed = True
            self._lock.notify_all()

    def _wait(self) -> int | None:
        for _ in range(50):
            try:
                pid, status = os.waitpid(self.pid, os.WNOHANG)
            except ChildProcessError:
                return None
            if pid:
                return os.waitstatus_to_exitcode(status)
            time.sleep(0.02)
        return None

    def events(self, since: int = 0, *, stop: threading.Event | None = None) -> Iterator[dict[str, Any]]:
        """Output after ``since`` (what is still kept), then new output as it comes, until the shell exits."""
        last = since
        while True:
            with self._lock:
                fresh = [event for event in self._events if event["seq"] > last]
                if not fresh:
                    if self._closed or (stop is not None and stop.is_set()):
                        return
                    self._lock.wait(timeout=1.0)
                    continue
            for event in fresh:
                last = event["seq"]
                yield event
            if fresh[-1]["type"] == "exit":
                return

    # ------------------------------------------------------------------ input

    def write(self, data: str) -> None:
        if self._closed:
            raise TerminalError("the terminal has ended")
        import select

        raw = str(data or "").encode("utf-8")
        if len(raw) > MAX_INPUT:
            raise TerminalError(f"input over {MAX_INPUT} bytes")
        deadline = time.monotonic() + 5.0
        while raw:
            # A shell that reads nothing fills the pty: give up after a few seconds instead of
            # holding a server thread forever.
            _, ready, _ = select.select([], [self.fd], [], max(0.0, deadline - time.monotonic()))
            if not ready:
                raise TerminalError("the terminal is not reading its input")
            written = os.write(self.fd, raw)
            raw = raw[written:]

    def resize(self, cols: int, rows: int) -> None:
        import fcntl
        import termios

        self.cols, self.rows = _size(cols, rows)
        try:
            fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", self.rows, self.cols, 0, 0))
        except OSError:
            pass

    def close(self) -> None:
        if self.exit_code is None:
            for sig in (signal.SIGHUP, signal.SIGKILL):
                try:
                    os.kill(self.pid, sig)
                except ProcessLookupError:
                    break
                self._reader.join(timeout=1.0)
                if not self._reader.is_alive():
                    break
        try:
            os.close(self.fd)
        except OSError:
            pass

    def info(self) -> dict[str, Any]:
        return {"id": self.id, "project": self.project, "created": self.created, "cols": self.cols,
                "rows": self.rows, "alive": self.exit_code is None and not self._closed, "exit_code": self.exit_code}


def _size(cols: Any, rows: Any) -> tuple[int, int]:
    def clamp(value: Any, low: int, high: int, default: int) -> int:
        try:
            return max(low, min(high, int(value)))
        except (TypeError, ValueError):
            return default
    return clamp(cols, 20, 500, 100), clamp(rows, 5, 200, 30)


class Terminals:
    """Every terminal of one host, by id."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, Terminal] = {}

    def create(self, project: str, cwd: Path, *, cols: int = 100, rows: int = 30) -> Terminal:
        with self._lock:
            alive = [t for t in self._items.values() if t.info()["alive"]]
            if len([t for t in alive if t.project == project]) >= MAX_PER_PROJECT:
                raise TerminalError(f"a project has at most {MAX_PER_PROJECT} terminals; close one first")
            if len(alive) >= MAX_TOTAL:
                raise TerminalError(f"at most {MAX_TOTAL} terminals are open at once; close one first")
            dead = [t for t in self._items.values() if not t.info()["alive"]]
            for item in dead:
                self._items.pop(item.id, None)  # ended shells do not pile up
        for item in dead:
            item.close()
        terminal = Terminal(project, cwd, cols=cols, rows=rows)
        with self._lock:
            self._items[terminal.id] = terminal
        return terminal

    def get(self, project: str, terminal_id: str) -> Terminal | None:
        with self._lock:
            found = self._items.get(terminal_id)
        return found if found is not None and found.project == project else None

    def list(self, project: str) -> list[dict[str, Any]]:
        with self._lock:
            return [t.info() for t in self._items.values() if t.project == project]

    def remove(self, project: str, terminal_id: str) -> bool:
        found = self.get(project, terminal_id)
        if found is None:
            return False
        found.close()
        with self._lock:
            self._items.pop(terminal_id, None)
        return True

    def close(self) -> None:
        with self._lock:
            items = list(self._items.values())
            self._items.clear()
        for terminal in items:
            terminal.close()
