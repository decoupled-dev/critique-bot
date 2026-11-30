# SPDX-License-Identifier: Apache-2.0
"""Run every program crit starts as another, unprivileged user (the crit-gpu container).

In the container ``crit host`` runs as its own user (``crit-host``) and keeps only the
capabilities to change user (CAP_SETUID, CAP_SETGID). Everything it starts runs as the agents'
user (``crit``): the agents' commands, but also crit's own git, rg, ctags and linters, which read
project content an agent or a copied-in repository controls. The terminals of the page run as a
third user (the person's). So a command can never read crit host's settings and trust approvals,
its token, or the person's terminal.

Set by the environment (the image's entrypoint does this):

    CRIT_RUN_AS=1000:1000:/work/agent-home       uid:gid:home for every program crit starts
    CRIT_TERMINAL_AS=1003:1000:/work/user-home   uid:gid:home for the page's terminals
    CRIT_CONTAINED=1                             the container is the sandbox: no network, and the
                                                 commands' user cannot reach crit's own files, so
                                                 auto mode runs commands unasked (risky ones still ask)

The capabilities are in crit host's effective set only: :func:`activate` clears the ambient set,
so a program crit starts has none after its exec. Linux only; without the variables nothing
changes.

Core layer: crit host turns it on before anything starts a process; the tools layer shares
files with it.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
from dataclasses import dataclass
from typing import Any

#: Variables a started program must not see (where crit host keeps its secrets).
_HIDDEN_ENV = ("CRIT_HOME", "CRIT_HOST_TOKEN", "CRIT_RUN_AS", "CRIT_TERMINAL_AS", "CRIT_CONTAINED")


@dataclass(frozen=True)
class Identity:
    uid: int
    gid: int
    home: str
    name: str

    def env(self, base: dict[str, str] | None) -> dict[str, str]:
        env = dict(os.environ if base is None else base)
        for key in _HIDDEN_ENV:
            env.pop(key, None)
        env.update({"HOME": self.home, "USER": self.name, "LOGNAME": self.name})
        return env


_lock = threading.Lock()
_agent: Identity | None = None
_terminal: Identity | None = None
_contained = False
_original_init = subprocess.Popen.__init__


def _parse(raw: str, name: str) -> Identity | None:
    parts = (raw or "").split(":", 2)
    if len(parts) != 3 or not parts[0].isdigit() or not parts[1].isdigit():
        return None
    return Identity(int(parts[0]), int(parts[1]), parts[2] or "/tmp", name)  # nosec B108 - a fallback HOME


def active() -> bool:
    return _agent is not None


def contained() -> bool:
    """Commands run contained by their surroundings (the crit-gpu container), as crit's OS
    sandbox would contain them: only ever true together with the user split."""
    return _agent is not None and _contained


def agent() -> Identity | None:
    return _agent


def terminal() -> Identity | None:
    return _terminal or _agent


def activate(environ: dict[str, str] | None = None) -> bool:
    """Read CRIT_RUN_AS / CRIT_TERMINAL_AS and start running children as those users.

    Raises RuntimeError when the variables are set but this process cannot do it (no
    CAP_SETUID): running everything as crit host's own user would silently undo the split."""
    global _agent, _terminal, _contained
    env = os.environ if environ is None else environ
    agent_id = _parse(env.get("CRIT_RUN_AS", ""), "crit")
    if agent_id is None:
        return False
    if not sys.platform.startswith("linux"):
        raise RuntimeError("CRIT_RUN_AS works on Linux only")
    if not _can_change_user():
        raise RuntimeError("CRIT_RUN_AS is set, but this process cannot change user (no CAP_SETUID/CAP_SETGID)")
    _clear_ambient()
    with _lock:
        _agent = agent_id
        _terminal = _parse(env.get("CRIT_TERMINAL_AS", ""), "you")
        _contained = env.get("CRIT_CONTAINED", "") == "1"
        if subprocess.Popen.__init__ is not _popen_init:
            subprocess.Popen.__init__ = _popen_init  # type: ignore[method-assign]
    for key in ("CRIT_RUN_AS", "CRIT_TERMINAL_AS", "CRIT_CONTAINED"):
        os.environ.pop(key, None)
    # Project files this process writes are shared with the commands through the group.
    os.umask(0o007)
    return True


def _popen_init(self: subprocess.Popen, args: Any, *rest: Any, **kwargs: Any) -> None:
    who = _agent
    if who is not None and kwargs.get("user") is None:
        kwargs["user"] = who.uid
        kwargs["group"] = who.gid
        kwargs["extra_groups"] = []
        kwargs.setdefault("umask", 0o002)
        kwargs["env"] = who.env(kwargs.get("env"))
    _original_init(self, args, *rest, **kwargs)


def drop_in_child(identity: Identity | None) -> dict[str, str] | None:
    """In a forked child (the terminal's pty): become ``identity`` before the exec. Returns the
    environment to exec with, or None when nothing is configured."""
    if identity is None:
        return None
    os.setgroups([])
    os.setgid(identity.gid)
    os.setuid(identity.uid)
    os.umask(0o002)
    return identity.env(None)


def share(path: str | os.PathLike[str]) -> None:
    """Let the commands crit starts use a file or folder crit host made for them (a temp file,
    the shell's private folder): group read/write (and traverse for a folder)."""
    if _agent is None:
        return
    try:
        mode = 0o770 if os.path.isdir(path) else 0o660
        os.chmod(path, mode)
    except OSError:
        pass


def _caps() -> dict[str, int]:
    found: dict[str, int] = {}
    try:
        with open("/proc/self/status", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("Cap"):
                    key, _, value = line.partition(":")
                    found[key] = int(value.strip(), 16)
    except (OSError, ValueError):
        pass
    return found


def _can_change_user() -> bool:
    effective = _caps().get("CapEff", 0)
    return bool(effective & (1 << 6)) and bool(effective & (1 << 7))  # CAP_SETGID, CAP_SETUID


def _clear_ambient() -> None:
    """Programs this process starts get no capabilities: the ambient set goes."""
    import ctypes

    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(47, 4, 0, 0, 0) != 0:  # PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL
        raise RuntimeError("could not clear the ambient capabilities")
