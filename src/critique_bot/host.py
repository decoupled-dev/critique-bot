# SPDX-License-Identifier: Apache-2.0
"""``crit host``: one server for many projects, with a web page to create agents and chat with them.

Each project is a folder under the projects root (``/work/projects`` in the container image),
with its own ``.crit`` (index, project memory, settings, sessions). Every agent of a project is a
session on that project's :class:`~critique_bot.engine.api.Engine`, so agents of one project share
its context. The routes of ``crit serve`` are served per project:

    GET  /                                   the web page (no token: it holds no secret)
    GET  /ui.js, /ui.css                     its script and style
    GET  /v1/health                          the host: version, projects root, model
    GET  /v1/model/activity                  what the model server does now (counts only) and whether crit waits
    GET  /v1/roles                           the roles an agent can play
    GET  /v1/projects                        the projects
    POST /v1/projects                        {"name": "..."}: a new, empty project
    GET  /v1/projects/{name}/files?path=DIR  a folder of the project (read only)
    GET  /v1/projects/{name}/files/search?q= project files whose path matches (for @mentions)
    GET  /v1/projects/{name}/file?path=FILE  a file's text (read only, at most 1 MB)
    GET  /v1/projects/{name}/git             the project's git branch, status and diff (local git, read only)
    GET  /v1/projects/{name}/terminals       the project's terminals; POST {"cols","rows"} opens one
    GET  /v1/projects/{name}/terminals/{id}/stream?since=N   its output (server-sent events)
    POST /v1/projects/{name}/terminals/{id}/input  {"data": "..."}   keys typed into it
    POST /v1/projects/{name}/terminals/{id}/resize {"cols","rows"};  DELETE .../terminals/{id} ends it
    *    /v1/projects/{name}/<route>         a ``crit serve`` route (sessions, events, ...) on that project

The API needs the bearer token (``Authorization: Bearer ...``). The page reads it from the
address it was opened with (``http://127.0.0.1:8765/#token=...``, printed when the host starts);
the part after ``#`` never leaves the browser.

Tools layer above the engine: it imports the engine's interface and the server, nothing else.
"""

from __future__ import annotations

import os
import re
import secrets
import socket
import socketserver
import sys
import threading
import time
from importlib import resources
from pathlib import Path
from typing import Any

from critique_bot import __version__, log, model_api, terminals
from critique_bot.config import BotConfig
from critique_bot.server import (
    MAX_CONNECTIONS,
    allowed_names,
    EngineRoutes,
    HttpError,
    _BoundedServer,
    _Handler,
    _object,
    _write_private,
    check_bind,
    server_file,
)

#: A project's folder name: what the page and the API call it.
PROJECT_NAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
_PROJECT_ROUTE = re.compile(r"/v1/projects/(?P<project>[a-z0-9][a-z0-9._-]{0,63})(?P<rest>/.*)")
_TERMINAL_ROUTE = re.compile(r"/terminals(?:/(?P<tid>[0-9a-f]{8})(?P<action>/stream|/input|/resize)?)?")
#: The page's files, served from critique_bot/host_ui/ (a flat folder: a name, no path).
_PAGE_FILE = re.compile(r"/(?P<name>[a-z0-9][a-z0-9_-]{0,40}\.(?:html|js|css|svg|woff2))")
_PAGE_TYPES = {"html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
               "css": "text/css; charset=utf-8", "svg": "image/svg+xml", "woff2": "font/woff2"}
#: Folders the file browser and the @-mention search leave out.
_HIDDEN_DIRS = frozenset({".git", ".crit", ".bot", "node_modules", "__pycache__", ".gradle", ".idea", ".venv", "venv"})
_SEARCH_SKIP = _HIDDEN_DIRS | {"build", "out", "dist", "target", ".cache"}
MAX_FILE_BYTES = 1_000_000
MAX_LISTING = 2000
MAX_DIFF_BYTES = 400_000
#: Repository settings that name a program git would run (the same set crit's git tools refuse).
_GIT_PROGRAM_KEY = re.compile(r"^(?:filter\..+\.(?:clean|smudge|process)|diff\..+\.(?:textconv|command)|merge\..+\.driver)$", re.I)


class HostError(RuntimeError):
    """The projects root cannot be used."""


class Projects:
    """The projects under ``root`` and one engine (opened on first use) for each."""

    def __init__(self, root: Path, config: BotConfig, stopping: threading.Event) -> None:
        self.root = Path(root).resolve()
        self.config = config
        self.stopping = stopping
        self._lock = threading.Lock()
        self._routes: dict[str, EngineRoutes] = {}
        try:
            self.root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise HostError(f"cannot use the projects folder {self.root}: {exc}") from exc

    def names(self) -> list[str]:
        try:
            return sorted(item.name for item in self.root.iterdir()
                          if item.is_dir() and not item.is_symlink() and PROJECT_NAME.fullmatch(item.name))
        except OSError:
            return []

    def describe(self) -> list[dict[str, Any]]:
        rows = []
        for name in self.names():
            with self._lock:
                routes = self._routes.get(name)
            live = routes.engine.list_live() if routes is not None else []
            rows.append({"name": name, "path": str(self.root / name), "open": routes is not None,
                         "agents_live": len(live),
                         "agents_waiting": sum(1 for handle in live if handle.pending_requests())})
        return rows

    def create(self, name: str) -> dict[str, Any]:
        name = (name or "").strip()
        if not PROJECT_NAME.fullmatch(name):
            raise HttpError(400, "bad_request", "a project name is 1-64 characters: lowercase letters, digits, . _ -, "
                                                "starting with a letter or digit")
        folder = self.root / name
        if folder.exists():
            raise HttpError(409, "conflict", f"project {name} exists already")
        try:
            folder.mkdir()
        except OSError as exc:
            raise HttpError(500, "internal", f"cannot create {folder}: {exc}") from exc
        self.routes(name)  # sets up .crit now, so the first agent starts at once
        return {"name": name, "path": str(folder), "open": True, "agents_live": 0, "agents_waiting": 0}

    def routes(self, name: str) -> EngineRoutes:
        """The routes on ``name``'s engine; 404 when there is no such project."""
        from critique_bot.engine import Engine
        from critique_bot.project_home import BotHomeError, find_bot_home, init_bot_home

        folder = self.root / name
        if not PROJECT_NAME.fullmatch(name) or not folder.is_dir() or folder.is_symlink():
            raise HttpError(404, "not_found", f"no project {name!r} (GET /v1/projects lists them)")
        with self._lock:
            found = self._routes.get(name)
            if found is not None:
                return found
            try:
                home = find_bot_home(folder)
                if home is None or Path(home.root).resolve() != folder.resolve():
                    home = init_bot_home(folder)  # its own .crit, never a parent folder's
            except BotHomeError as exc:
                raise HttpError(500, "internal", f"project {name}: {exc}") from exc
            routes = EngineRoutes(Engine(self.config, home), self.stopping)
            self._routes[name] = routes
            return routes

    def close(self) -> None:
        with self._lock:
            routes = list(self._routes.values())
            self._routes.clear()
        for item in routes:
            try:
                item.engine.close()
            except Exception as exc:  # noqa: BLE001 - closing the rest matters more
                log.warn(f"host: closing a project failed: {exc}")


class _BoundedUnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    """The page on a unix socket, at most ``MAX_CONNECTIONS`` connections at once.

    For a container without a network (``--network none``): the host forwards its own
    127.0.0.1:PORT to the socket, so the browser still talks to 127.0.0.1.
    """

    daemon_threads = True
    slots: threading.BoundedSemaphore

    def get_request(self) -> Any:
        request, _ = super().get_request()
        return request, ("unix-socket", 0)  # http.server logs and checks client_address[0]

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self.slots.acquire(blocking=False):
            log.warn(f"host: more than {MAX_CONNECTIONS} connections; one closed")
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class HostServer:
    """The HTTP server around :class:`Projects`, with the web page."""

    def __init__(self, projects_root: Path, config: BotConfig, *, host: str = "127.0.0.1", port: int = 8765,
                 insecure: bool = False, token: str | None = None, publish: bool = True, names: Any = (),
                 peers: Any = (), unix: str | None = None, open_access: bool = False) -> None:
        check_bind(host, insecure=insecure)
        if open_access and not unix:
            raise HostError("--no-token works only with --unix: a TCP port without a token would let anyone who "
                            "reaches it run commands")
        #: No token (``--no-token``): whoever can open the socket, or the host's forward of it, may use the page.
        self.open_access = bool(open_access)
        self.allowed_names = allowed_names(host, names)
        #: When set, the only addresses that may connect (the container's bridge gateway).
        self.peers = frozenset(str(item).strip() for item in peers if str(item).strip())
        self.stopping = threading.Event()
        self.config = config
        self.projects = Projects(projects_root, config, self.stopping)
        self.terminals = terminals.Terminals()
        self.token = token or secrets.token_urlsafe(32)
        _protect(self.token)
        self.host = host
        self.publish = publish
        handler = type("HostHandler", (_Handler,), {"app": self})
        #: The unix socket the page is served on (``--unix``), or None for a TCP port.
        self.unix = str(unix) if unix else None
        if self.unix:
            if self.peers:
                raise HostError("--peer names network addresses; it does not apply to --unix")
            self._bind_unix(Path(self.unix), handler)
            self.port = int(port)  # the port the host forwards to the socket: what the browser opens
            self.url = f"http://127.0.0.1:{self.port}"
            self._thread = None
            return
        family = socket.AF_INET6 if ":" in host.strip("[]") else socket.AF_INET
        server_class = type("HostHTTPServer", (_BoundedServer,), {
            "address_family": family, "daemon_threads": True,
            "slots": threading.BoundedSemaphore(MAX_CONNECTIONS)})
        try:
            self.httpd = server_class((host.strip("[]"), port), handler)
        except OSError as exc:
            raise HostError(f"cannot listen on {host}:{port}: {exc}") from exc
        self.port = int(self.httpd.server_address[1])
        shown = f"[{host.strip('[]')}]" if ":" in host.strip("[]") else host
        self.url = f"http://{shown}:{self.port}"
        self._thread: threading.Thread | None = None

    def _bind_unix(self, path: Path, handler: Any) -> None:
        if path.is_socket():
            path.unlink()  # left by an earlier start: nothing answers on it any more
        elif path.exists():
            raise HostError(f"{path} exists and is not a socket")
        server_class = type("HostUnixServer", (_BoundedUnixServer,), {
            "slots": threading.BoundedSemaphore(MAX_CONNECTIONS)})
        old = os.umask(0o177)  # the socket is born readable by this user only
        try:
            self.httpd = server_class(str(path), handler)
        except OSError as exc:
            raise HostError(f"cannot listen on {path}: {exc}") from exc
        finally:
            os.umask(old)
        os.chmod(path, 0o600)

    # ------------------------------------------------------------------ running

    def start(self) -> str:
        self._publish()
        self._thread = threading.Thread(target=self.httpd.serve_forever, name="crit-host", daemon=True)
        self._thread.start()
        return self.url

    def serve_forever(self) -> None:
        self._publish()
        try:
            self.httpd.serve_forever()
        finally:
            self.close()

    def close(self) -> None:
        if self.stopping.is_set():
            return
        self.stopping.set()
        if self._thread is not None:
            self.httpd.shutdown()
        self.httpd.server_close()
        self.terminals.close()
        self.projects.close()
        if self.unix:
            Path(self.unix).unlink(missing_ok=True)
        if self.publish:
            server_file().unlink(missing_ok=True)

    def _publish(self) -> None:
        if not self.publish:
            return
        import json
        from datetime import datetime, timezone

        # No token file: the agents run as this same user, so a file they can read would hand them
        # the page's authority (answering their own approvals, opening terminals). The token
        # lives only in this process's memory and in the address printed at start.
        _write_private(server_file(), json.dumps({
            "url": self.url, "host": self.host, "port": self.port, "pid": os.getpid(),
            **({"unix": self.unix} if self.unix else {}),
            "projects": str(self.projects.root), "kind": "host", "version": __version__,
            "started": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }, indent=2) + "\n")

    def _terminal(self, project: str, method: str, tid: str | None, action: str | None,
                  query: dict[str, list[str]], body: Any, handler: Any) -> Any:
        if tid is None:
            if method == "GET":
                return {"terminals": self.terminals.list(project), "supported": terminals.SUPPORTED}
            if method == "POST":
                fields = _object(body)
                try:
                    made = self.terminals.create(project, self.projects.root / project,
                                                 cols=fields.get("cols", 100), rows=fields.get("rows", 30))
                except terminals.TerminalError as exc:
                    raise HttpError(409, "conflict", str(exc)) from exc
                return 201, made.info()
            raise HttpError(405, "method_not_allowed", f"{method} is not allowed here")
        if method == "DELETE" and action is None:
            if not self.terminals.remove(project, tid):
                raise HttpError(404, "not_found", "no such terminal")
            return {"closed": True}
        terminal = self.terminals.get(project, tid)
        if terminal is None:
            raise HttpError(404, "not_found", "no such terminal (it may have been closed)")
        if action == "/stream" and method == "GET":
            raw = (query.get("since") or ["0"])[0]
            since = int(raw) if raw.isdigit() else 0
            handler.stream_events(terminal.events(since, stop=self.stopping))
            return None
        fields = _object(body)
        try:
            if action == "/input" and method == "POST":
                terminal.write(str(fields.get("data") or ""))
                return {"ok": True}
            if action == "/resize" and method == "POST":
                terminal.resize(fields.get("cols", terminal.cols), fields.get("rows", terminal.rows))
                return terminal.info()
        except (terminals.TerminalError, OSError) as exc:
            raise HttpError(409, "conflict", str(exc)) from exc
        raise HttpError(405, "method_not_allowed", f"{method} is not allowed here")

    def _model_activity(self) -> dict[str, Any]:
        """What the model server does now (llama.cpp /slots, counts only) and whether crit waits for it; at most
        every 0.5 s whatever the number of open pages."""
        lock = self.__dict__.setdefault("_activity_lock", threading.Lock())
        with lock:
            stamp, cached = self.__dict__.get("_activity", (0.0, {}))
            if time.monotonic() - stamp > 0.5:
                cached = model_api.activity(self.config)
                self.__dict__["_activity"] = (time.monotonic(), cached)
        return cached

    def _context_tokens(self) -> int | None:
        if self.config.local.num_ctx:
            return int(self.config.local.num_ctx)
        try:
            return model_api.context_tokens(self.config)
        except Exception:  # noqa: BLE001 - the page shows no meter instead
            return None

    # ------------------------------------------------------------------ the page

    def public_page(self, path: str) -> tuple[str, bytes] | None:
        name = "index.html" if path in {"/", "/index.html"} else None
        if name is None:
            match = _PAGE_FILE.fullmatch(path)
            if match is None:
                return None
            name = match["name"]
        item = resources.files("critique_bot").joinpath("host_ui", name)
        if not item.is_file():
            return None
        return _PAGE_TYPES[name.rsplit(".", 1)[1]], item.read_bytes()

    # ------------------------------------------------------------------ the routes

    def route(self, method: str, path: str, query: dict[str, list[str]], body: Any, handler: Any) -> Any:
        match = _PROJECT_ROUTE.fullmatch(path)
        if match:
            routes = self.projects.routes(match["project"])
            rest = match["rest"]
            if method == "GET" and rest in {"/files", "/files/search", "/file", "/git"}:
                self.projects.routes(match["project"])  # 404 for a project that is not there
                folder = self.projects.root / match["project"]
                return _project_view(folder, rest, query)
            found = _TERMINAL_ROUTE.fullmatch(rest)
            if found:
                self.projects.routes(match["project"])
                return self._terminal(match["project"], method, found["tid"], found["action"], query, body, handler)
            if rest == "/health":
                return {"ok": True, "project": match["project"], "sessions": len(routes.engine.list_live())}
            return routes.route(method, "/v1" + rest, query, body, handler)
        if path == "/v1/health" and method == "GET":
            return {"ok": True, "version": __version__, "projects_root": str(self.projects.root),
                    "projects": len(self.projects.names()), "model": model_api.model_label(self.config),
                    "model_name": self.config.model or "", "context_tokens": self._context_tokens()}
        if path == "/v1/model/activity" and method == "GET":
            return self._model_activity()
        if path == "/v1/roles" and method == "GET":
            from critique_bot.roles import ROLES

            return {"roles": [{"id": role.id, "label": role.label, "summary": role.summary} for role in ROLES]}
        if path == "/v1/projects":
            if method == "GET":
                return {"projects": self.projects.describe()}
            if method == "POST":
                return 201, self.projects.create(str(_object(body).get("name") or ""))
            raise HttpError(405, "method_not_allowed", f"{method} is not allowed on {path}")
        raise HttpError(404, "not_found", f"no route {path}")


def _inside(root: Path, raw: str) -> Path:
    """``raw`` (relative to the project) as a path inside ``root``; 400 when it leaves it."""
    text = (raw or "").strip().lstrip("/")
    target = (root / text).resolve()
    try:
        target.relative_to(root.resolve())
    except ValueError as exc:
        raise HttpError(400, "bad_request", "the path leaves the project") from exc
    return target


def _rel(root: Path, path: Path) -> str:
    return path.relative_to(root.resolve()).as_posix() if path != root.resolve() else ""


def _project_view(folder: Path, rest: str, query: dict[str, list[str]]) -> Any:
    """The read-only views of a project folder: a listing, a search, one file, git."""
    root = folder.resolve()
    arg = lambda key: (query.get(key) or [""])[0]  # noqa: E731
    if rest == "/files":
        target = _inside(root, arg("path"))
        if not target.is_dir():
            raise HttpError(404, "not_found", "no such folder in the project")
        entries = []
        try:
            import itertools

            # A huge folder: read at most a few times the listing cap, then sort what was read.
            items = sorted(itertools.islice(target.iterdir(), MAX_LISTING * 5),
                           key=lambda item: (not item.is_dir(), item.name.lower()))
        except OSError as exc:
            raise HttpError(500, "internal", f"cannot list the folder: {exc}") from exc
        for item in items:
            if item.name in _HIDDEN_DIRS:
                continue
            try:
                is_dir = item.is_dir()
                size = 0 if is_dir else item.stat().st_size
            except OSError:
                continue
            entries.append({"name": item.name, "type": "dir" if is_dir else "file", "size": size})
            if len(entries) >= MAX_LISTING:
                break
        return {"path": _rel(root, target), "entries": entries, "truncated": len(entries) >= MAX_LISTING}
    if rest == "/files/search":
        needle = arg("q").strip().lower()
        found: list[str] = []
        seen = 0
        for base, dirs, files in os.walk(root):
            dirs[:] = sorted(d for d in dirs if d not in _SEARCH_SKIP)
            for name in sorted(files):
                seen += 1
                rel = (Path(base) / name).relative_to(root).as_posix()
                if not needle or needle in rel.lower():
                    found.append(rel)
                if len(found) >= 50 or seen >= 50_000:
                    break
            if len(found) >= 50 or seen >= 50_000:
                break
        found.sort(key=lambda rel: (needle not in rel.rsplit("/", 1)[-1].lower(), len(rel), rel))
        return {"files": found}
    if rest == "/file":
        target = _inside(root, arg("path"))
        if not target.is_file():
            raise HttpError(404, "not_found", "no such file in the project")
        size = target.stat().st_size
        with target.open("rb") as handle:
            data = handle.read(MAX_FILE_BYTES)
        binary = b"\0" in data[:8192]
        return {"path": _rel(root, target), "size": size, "binary": binary, "truncated": size > MAX_FILE_BYTES,
                "text": "" if binary else data.decode("utf-8", "replace")}
    return _git_view(root)


def _git_view(root: Path) -> dict[str, Any]:
    """Branch, status and the diff against HEAD (untracked files listed), by the local git only."""
    import subprocess  # nosec B404 - git with fixed arguments, no shell

    # A project copied in from elsewhere carries its own .git/config, and some settings there run
    # programs (core.fsmonitor, a pager, external diff and text-conversion drivers, hooks). The page
    # only reads, so all of them are switched off; no system or global config is read either.
    env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C",
           "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_PAGER": "cat", "PAGER": "cat",
           "GIT_EXTERNAL_DIFF": "", "GIT_ASKPASS": "", "SSH_ASKPASS": ""}
    safe = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=/dev/null",
            "-c", "core.pager=cat", "-c", "diff.external=", "-c", "protocol.allow=never", "-c", "core.sshCommand=false",
            "-c", f"safe.directory={root}", "-c", "safe.bareRepository=explicit"]

    def git(*args: str) -> str | None:
        try:
            done = subprocess.run(["git", "-C", str(root), *safe, *args], capture_output=True, timeout=15, env=env,  # nosec B603 B607
                                  check=False)
        except (OSError, subprocess.SubprocessError):
            return None
        return done.stdout.decode("utf-8", "replace") if done.returncode == 0 else None

    if git("rev-parse", "--is-inside-work-tree") is None:
        return {"repo": False}
    # Filter, diff and merge drivers have names a repository chooses, so they cannot be switched
    # off one by one: a repository whose own config names one is not read at all.
    config = git("config", "--list", "--show-scope", "--includes") or ""
    for line in config.splitlines():
        scope, _, entry = line.partition("\t")
        if scope in {"local", "worktree"} and _GIT_PROGRAM_KEY.match(entry.split("=", 1)[0]):
            return {"repo": True, "refused": f"its .git/config names a program ({entry.split('=', 1)[0]}); "
                                              "the page does not run git here", "branch": "", "status": [], "diff": ""}
    branch = (git("rev-parse", "--abbrev-ref", "HEAD") or "").strip()
    status = []
    for line in (git("status", "--porcelain=v1", "--untracked-files=all") or "").splitlines()[:2000]:
        if len(line) > 3:
            status.append({"code": line[:2], "path": line[3:]})
    diff = (git("diff", "HEAD", "--no-color", "--no-ext-diff", "--no-textconv")
            or git("diff", "--no-color", "--no-ext-diff", "--no-textconv") or "")
    truncated = len(diff) > MAX_DIFF_BYTES
    return {"repo": True, "branch": branch, "status": status, "diff": diff[:MAX_DIFF_BYTES], "truncated": truncated}


def _protect(token: str) -> None:
    """Keep the token from the agents, which run as this same user.

    The token is a secret value for redaction (it never reaches a transcript, the model or a log),
    and on Linux this process becomes non-dumpable: its /proc files (environ, mem, fd) belong to
    root, and processes of the same user cannot read or trace it. Commands the agents start are
    dumpable again after their exec, so nothing else changes for them.
    """
    from critique_bot import redaction

    redaction.add_secret_value(token)
    if not sys.platform.startswith("linux"):
        return
    try:
        import ctypes

        libc = ctypes.CDLL(None, use_errno=True)
        if libc.prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE, 0
            log.warn("crit host: could not make the process non-dumpable")
    except (OSError, AttributeError) as exc:
        log.warn(f"crit host: could not make the process non-dumpable: {exc}")


def page_url(server: HostServer, shown_host: str | None = None) -> str:
    """The address to open: the page, with the token after ``#`` (never sent to the server)."""
    base = server.url if shown_host is None else f"http://{shown_host}:{server.port}"
    if getattr(server, "open_access", False):
        return f"{base}/"
    return f"{base}/#token={server.token}"
