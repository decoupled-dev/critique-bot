# SPDX-License-Identifier: Apache-2.0
"""Where crit may connect: the egress policy from config.json ``"egress"``.

``"strict"`` (the default): the only machines crit talks to are the model server at ``url``
(its exact host) and the hosts listed in ``allowed_hosts``. Concretely:

* the agent's commands run offline (package managers offline, proxies pointed at a
  closed local port, git local only), ``web_fetch`` is off, and commands that can send
  data are blocked outright (``"network_commands": "ask"`` is ignored);
* GitLab is reached only at the host of ``gitlab.base_url`` (or one in ``allowed_hosts``),
  Jira only at the host of ``jira.base_url``.

``"open"``: builds may download dependencies, and the optional settings (``offline``,
``web_fetch``) apply as configured.

The policy is process-wide: ``config.load_config`` sets it, everything else reads it.
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

STRICT = "strict"
OPEN = "open"
MODES = (STRICT, OPEN)


@dataclass(frozen=True)
class Policy:
    mode: str = STRICT
    #: The model server's exact host ("" before a config is loaded).
    model_host: str = ""
    #: config.json allowed_hosts; each also covers its subdomains.
    allowed_hosts: tuple[str, ...] = ()
    #: gitlab.base_url's host: reachable by the GitLab client only.
    gitlab_host: str = ""
    #: jira.base_url's host: reachable by the Jira client only (read-only issue lookups).
    jira_host: str = ""
    #: False until a config.json was loaded (``gitlab-post`` in CI may run without one).
    configured: bool = False

    @property
    def strict(self) -> bool:
        return self.mode == STRICT

    def hosts(self) -> tuple[str, ...]:
        """Every host crit may reach under this policy (the model host first)."""
        return tuple(dict.fromkeys(h for h in (self.model_host, *self.allowed_hosts) if h))

    def permits(self, host: str) -> bool:
        """True when ``host`` may be contacted. Loopback is always allowed (it never leaves the PC)."""
        host = (host or "").lower().rstrip(".")
        if not host:
            return False
        if host in _LOOPBACK:
            return True
        if not self.strict:
            return True
        if host in (self.model_host, self.gitlab_host, self.jira_host):
            return True
        return any(host == allowed or host.endswith("." + allowed) for allowed in self.allowed_hosts)


_LOOPBACK = frozenset({"localhost", "127.0.0.1", "::1", "[::1]"})
_policy = Policy()


def configure(
    mode: str, model_url: str = "", allowed_hosts: tuple[str, ...] = (), gitlab_url: str = "", *,
    jira_url: str = "",
) -> Policy:
    """Set the process-wide policy (called by config.load_config); return it."""
    global _policy
    if mode not in MODES:
        raise ValueError(f"egress must be one of {', '.join(MODES)}, not {mode!r}")
    host = (urlsplit(model_url).hostname or "").lower().rstrip(".") if model_url else ""
    gitlab_host = (urlsplit(gitlab_url).hostname or "").lower().rstrip(".") if gitlab_url else ""
    jira_host = (urlsplit(jira_url).hostname or "").lower().rstrip(".") if jira_url else ""
    _policy = Policy(
        mode=mode,
        model_host=host,
        allowed_hosts=tuple(h.lower().rstrip(".") for h in allowed_hosts),
        gitlab_host=gitlab_host,
        jira_host=jira_host,
        configured=True,
    )
    return _policy


def policy() -> Policy:
    return _policy


def strict() -> bool:
    """crit's own traffic is limited (agent commands offline, web_fetch off, GitLab and Jira hosts)."""
    return _policy.strict


def require(host: str, what: str) -> None:
    """Raise PermissionError when the loaded config's policy does not allow contacting ``host`` for ``what``."""
    if _policy.configured and not _policy.permits(host):
        raise PermissionError(
            f'egress is "strict": {what} would contact {host}, which is not the url host or in allowed_hosts. '
            f'To allow it, run crit config --allow-host {host} (adds "{host}" to allowed_hosts), '
            "or crit config --egress open."
        )
