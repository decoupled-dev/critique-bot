# SPDX-License-Identifier: Apache-2.0
"""Settings crit asks for while it works, the first time they are needed.

Only in a terminal session that ``enable`` switched on (the command line does that for an
interactive ``crit``, ``crit chat``, ``crit ask``, or ``crit review``); never in the worker,
CI, ``--acp``, or with input piped in. ``--yes`` does not answer these: each one widens
what crit may reach, so the default answer is No.

* ``gitlab.base_url`` when a command needs GitLab and none is set.

Answers are saved in the config file in use.
"""

from __future__ import annotations

import sys
import threading
from pathlib import Path
from typing import Callable

from critique_bot import egress
from critique_bot.config import (
    ConfigError,
    _host_list,
    clean_gitlab_url,
    read_config_dict,
    write_config_file,
)

Confirm = Callable[[str], bool]
AskText = Callable[[str], str]

_lock = threading.Lock()
_path: Path | None = None
_confirm: Confirm | None = None
_ask_text: AskText | None = None


def _plain_confirm(question: str) -> bool:
    answer = input(f"{question} [y/N] ").strip().lower()
    return answer in {"y", "yes"}


def _say(text: str) -> None:
    print(text, file=sys.stderr, flush=True)


def enable(
    path: str | Path,
    *,
    confirm: Confirm | None = None,
    ask_text: AskText | None = None,
) -> None:
    """Ask as needed from now on, saving answers in ``path``."""
    global _path, _confirm, _ask_text
    with _lock:
        _path = Path(path)
        _confirm = confirm or _plain_confirm
        _ask_text = ask_text or input


def disable() -> None:
    global _path, _confirm, _ask_text
    with _lock:
        _path = _confirm = _ask_text = None


def enabled() -> bool:
    return _path is not None


def config_path() -> Path | None:
    return _path


def add_allowed_host(path: str | Path, host: str) -> tuple[str, ...]:
    """Add ``host`` to ``allowed_hosts`` in the config file at ``path``; the new list."""
    data = read_config_dict(path)
    existing = data.get("allowed_hosts") if isinstance(data.get("allowed_hosts"), list) else []
    hosts = _host_list(list(existing) + [host])
    data["allowed_hosts"] = list(hosts)
    write_config_file(path, data)
    return hosts


def ensure_gitlab_url(current: str = "") -> str:
    """The GitLab address: ``current`` when set, else asked for (and saved) in a terminal session; "" otherwise."""
    if current:
        return current
    path, ask = _path, _ask_text
    if path is None or ask is None:
        return ""
    _say("crit needs your GitLab address for this (asked once; saved in your settings).")
    for _ in range(3):
        try:
            answer = ask("GitLab address, for example https://gitlab.example.com (Enter to skip): ").strip()
        except (EOFError, KeyboardInterrupt):
            return ""
        if not answer:
            return ""
        try:
            url = clean_gitlab_url(answer)
        except ConfigError as exc:
            _say(f"  {exc}")
            continue
        try:
            data = read_config_dict(path)
            gitlab = data.get("gitlab") if isinstance(data.get("gitlab"), dict) else {}
            gitlab["base_url"] = url
            data["gitlab"] = gitlab
            write_config_file(path, data)
        except (ConfigError, OSError) as exc:
            _say(f"Could not save that: {exc}. Run: crit config --gitlab-url {url}")
            return url
        policy = egress.policy()
        if policy.configured:
            model = f"http://{policy.model_host}/" if policy.model_host else ""
            egress.configure(policy.mode, model, policy.allowed_hosts, gitlab_url=url,
                             jira_url=f"https://{policy.jira_host}/" if policy.jira_host else "")
        _say(f"Saved. crit uses {url} for GitLab from now on.")
        return url
    return ""
