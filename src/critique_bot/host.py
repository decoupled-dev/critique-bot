# SPDX-License-Identifier: Apache-2.0
"""``crit host``: one server for many projects, with a web page to create agents and chat with them.

Each project is a folder under the projects root (``/work/projects`` in the container image),
with its own ``.crit`` (index, project memory, settings, sessions). Every agent of a project is a
session on that project's :class:`~critique_bot.engine.api.Engine`, so agents of one project share
its context. The routes of ``crit serve`` are served per project:

    GET  /                                   the web page (no token: it holds no secret)
    GET  /ui.js, /ui.css                     its script and style
    GET  /v1/health                          the host: version, projects root, model
    GET  /v1/roles                           the roles an agent can play
    GET  /v1/projects                        the projects
    POST /v1/projects                        {"name": "..."}: a new, empty project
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
import threading
from importlib import resources
from pathlib import Path
from typing import Any

from critique_bot import __version__, log, model_api
from critique_bot.config import BotConfig
from critique_bot.server import (
    MAX_CONNECTIONS,
    EngineRoutes,
    HttpError,
    _BoundedServer,
    _Handler,
    _object,
    _write_private,
    check_bind,
    server_file,
    token_file,
)

#: A project's folder name: what the page and the API call it.
PROJECT_NAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
_PROJECT_ROUTE = re.compile(r"/v1/projects/(?P<project>[a-z0-9][a-z0-9._-]{0,63})(?P<rest>/.*)")
#: The page's files, served from critique_bot/host_ui/.
_PAGES = {"/": ("index.html", "text/html; charset=utf-8"), "/index.html": ("index.html", "text/html; charset=utf-8"),
          "/ui.js": ("ui.js", "text/javascript; charset=utf-8"), "/ui.css": ("ui.css", "text/css; charset=utf-8")}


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


class HostServer:
    """The HTTP server around :class:`Projects`, with the web page."""

    def __init__(self, projects_root: Path, config: BotConfig, *, host: str = "127.0.0.1", port: int = 8765,
                 insecure: bool = False, token: str | None = None, publish: bool = True) -> None:
        check_bind(host, insecure=insecure)
        self.stopping = threading.Event()
        self.config = config
        self.projects = Projects(projects_root, config, self.stopping)
        self.token = token or secrets.token_urlsafe(32)
        self.host = host
        self.publish = publish
        handler = type("HostHandler", (_Handler,), {"app": self})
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
        self.projects.close()
        if self.publish:
            for path in (server_file(), token_file()):
                path.unlink(missing_ok=True)

    def _publish(self) -> None:
        if not self.publish:
            return
        import json
        from datetime import datetime, timezone

        _write_private(token_file(), self.token + "\n")
        _write_private(server_file(), json.dumps({
            "url": self.url, "host": self.host, "port": self.port, "pid": os.getpid(),
            "projects": str(self.projects.root), "kind": "host", "version": __version__,
            "started": datetime.now(timezone.utc).isoformat(timespec="seconds"), "token_file": str(token_file()),
        }, indent=2) + "\n")

    # ------------------------------------------------------------------ the page

    def public_page(self, path: str) -> tuple[str, bytes] | None:
        found = _PAGES.get(path)
        if found is None:
            return None
        name, content_type = found
        return content_type, resources.files("critique_bot").joinpath("host_ui", name).read_bytes()

    # ------------------------------------------------------------------ the routes

    def route(self, method: str, path: str, query: dict[str, list[str]], body: Any, handler: Any) -> Any:
        match = _PROJECT_ROUTE.fullmatch(path)
        if match:
            routes = self.projects.routes(match["project"])
            rest = match["rest"]
            if rest == "/health":
                return {"ok": True, "project": match["project"], "sessions": len(routes.engine.list_live())}
            return routes.route(method, "/v1" + rest, query, body, handler)
        if path == "/v1/health" and method == "GET":
            return {"ok": True, "version": __version__, "projects_root": str(self.projects.root),
                    "projects": len(self.projects.names()), "model": model_api.model_label(self.config)}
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


def page_url(server: HostServer, shown_host: str | None = None) -> str:
    """The address to open: the page, with the token after ``#`` (never sent to the server)."""
    base = server.url if shown_host is None else f"http://{shown_host}:{server.port}"
    return f"{base}/#token={server.token}"
