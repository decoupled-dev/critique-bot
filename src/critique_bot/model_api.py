# SPDX-License-Identifier: Apache-2.0
"""The model layer's interface: everything above it talks to a model through this module.

A backend (today only a model server speaking the OpenAI-compatible API) implements
:class:`ChatProvider` and :class:`ChatSession`. The engine, the review apps, and the CI
worker depend only on these types, the errors, and the helpers below, so a backend can
change, or a new one be added, without touching them, and they can be tested with a fake
session (any object with ``send``; the rest is optional).

The local server backend is :mod:`critique_bot.local_model`; :func:`open_provider` opens it.
Cloud adapters (plan Stage 11) are to plug in behind the same two types.
"""

from __future__ import annotations

import contextlib
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from critique_bot.config import BotConfig

__all__ = [
    "COMPLETION_IDLE",
    "COMPLETION_STOPPED",
    "BackendError",
    "ChatError",
    "ChatProvider",
    "ChatSession",
    "ModelError",
    "ReplyStalled",
    "backend_error",
    "context_tokens",
    "list_models",
    "model_label",
    "model_profile",
    "native_tools_ok",
    "open_provider",
    "probe_tool_turn",
    "profiles_dir",
    "record_probe",
    "server_presets",
    "probe_server",
    "save_failure",
    "server_info",
    "tool_mode",
]

#: The backend said generation had finished. The reply is whole.
COMPLETION_STOPPED = "stop-signal"
#: The reply merely stopped changing. It may have been cut off mid-answer.
COMPLETION_IDLE = "idle-timeout"


class ModelError(RuntimeError):
    """Any failure of the model layer: the backend could not start, or a reply did not complete."""


class BackendError(ModelError):
    """The backend could not start, or it died. Reopen the provider to go on."""


class ChatError(ModelError):
    """A reply did not complete."""


class ReplyStalled(ChatError):
    """A reply started, then nothing arrived for too long."""


class ChatSession:
    """One conversation: one message list sent to the model.

    Only :meth:`send` is required. Callers treat the rest as optional, so a test can pass
    any object with ``send``.
    """

    #: How the last reply ended (``{"completion": COMPLETION_STOPPED, ...}``). Callers can
    #: tell a reply the backend declared finished from one that went quiet.
    last_detail: dict[str, Any] | None = None

    def send(self, prompt: str) -> str:
        raise NotImplementedError

    def new_chat(self) -> bool:
        """Start a fresh conversation for the next send. False when this session cannot."""
        return False

    def stop_generation(self) -> bool:
        """Stop a reply the backend is still writing. True when one was running."""
        return False

    def save_failure(self, output_dir: Path) -> None:
        """Save what helps debug a failed turn."""
        return None

    def close(self) -> None:
        return None

    def __enter__(self) -> ChatSession:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


class ChatProvider:
    """Process-level backend resources (nothing for a local model server)."""

    #: More than one session may run at the same time (helper sessions, parallel review jobs).
    can_parallelize: bool = False

    def session(
        self,
        *,
        isolated: bool = False,
        model: str | None = None,
    ) -> ChatSession:
        raise NotImplementedError

    def close(self) -> None:
        return None

    def __enter__(self) -> ChatProvider:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


def open_provider(config: BotConfig) -> ChatProvider:
    """The model server ``config`` names, not started yet (use it as a context manager)."""
    from critique_bot.local_model import LocalModelProvider

    return LocalModelProvider(config)


def backend_error(exc: BaseException) -> BackendError | None:
    """``exc`` as a BackendError when it means the backend is gone, else None."""
    return exc if isinstance(exc, BackendError) else None


def save_failure(session: Any, output_dir: Path) -> None:
    """Ask ``session`` to save its failure artifacts. Never raises: it runs while handling an error."""
    saver = getattr(session, "save_failure", None)
    if not callable(saver):
        return
    try:
        saver(Path(output_dir))
    except Exception:  # noqa: BLE001 - debugging help must not hide the real failure
        return


def list_models(config: BotConfig) -> list[str]:
    """The models a local server offers (its /v1/models). Raises ChatError when unreachable."""
    from critique_bot.local_model import LocalModelClient

    return LocalModelClient(config).list_models()


def probe_server(url: str, api_key: str | None = None) -> Any:
    """Whether a model server answers at ``url`` and which models it lists (see local_model.Probe)."""
    from critique_bot.local_model import probe_server as probe

    return probe(url, api_key)


def model_label(config: BotConfig) -> str:
    """What a header calls the model: the name, and where it runs."""
    from critique_bot.local_model import server_label

    return f"{config.model or '(first served model)'} · local at {server_label(config.url)}"


def context_tokens(config: BotConfig) -> int | None:
    """The context window in tokens: ``local.num_ctx``, else what the server reports, capped by the profile."""
    from critique_bot.local_model import DEFAULT_NUM_CTX, server_context_window

    if config.local.num_ctx:
        return config.local.num_ctx  # the person's own number wins over the profile
    window = server_context_window(config.url, config.model, config.local.api_key) or DEFAULT_NUM_CTX
    limit = model_profile(config).effective_context
    return min(window, limit) if limit else window


def model_profile(config: BotConfig) -> Any:
    """The model profile (:class:`critique_bot.profiles.Profile`) for ``config``: ``local.profile``,
    else the one matching ``model``, else ``generic``. A broken profile set falls back to generic."""
    from critique_bot import log, profiles

    try:
        return profiles.resolve(config.model or "", config.local.profile)
    except profiles.ProfileError as exc:
        log.warn(f"model profiles: {exc}; using the generic profile")
        return profiles.Profile(id=profiles.GENERIC)


def tool_mode(config: BotConfig) -> str:
    """``native`` (the server's tool calling) or ``prompted`` (tools described in the prompt,
    calls written as text); the profile decides, and ``auto`` trusts the
    last ``crit doctor model`` probe for this server and model."""
    from critique_bot import profiles

    return profiles.effective_tool_mode(model_profile(config), config.url, config.model or "")


def native_tools_ok(config: BotConfig) -> bool:
    """Whether the engine should send tools natively (the model's profile allows it)."""
    return tool_mode(config) == "native"


def server_info(config: BotConfig) -> dict[str, Any]:
    """What the local server says about itself (type, version, context, KV cache; see
    local_model.detect_server). For ``crit doctor model``."""
    from critique_bot.local_model import detect_server

    return detect_server(config.url, config.local.api_key, config.model or "")


def probe_tool_turn(
    config: BotConfig, messages: list[dict[str, Any]], tools: list[dict[str, Any]], *, model: str | None = None,
) -> dict[str, Any]:
    """One native tool-call request and how its calls came back (see local_model.probe_turn)."""
    from critique_bot.local_model import probe_turn

    return probe_turn(config, messages, tools, model=model)


def record_probe(config: BotConfig, model: str, result: dict[str, Any]) -> Path:
    """Cache a ``crit doctor model`` result for this server and model (``tool_mode: auto`` reads it)."""
    from critique_bot import profiles

    return profiles.save_probe(config.url, model, result)


def server_presets() -> list[Any]:
    """The built-in server presets (critique_bot.profiles.ServerPreset), by id."""
    from critique_bot import profiles

    return profiles.server_presets()


def profiles_dir() -> Path:
    """Where a person's own model profiles go (``~/.crit/profiles``)."""
    from critique_bot import profiles

    return profiles.user_dir()


def activity(config: BotConfig) -> dict[str, Any]:
    """What the model server does now (llama.cpp ``/slots``, counts only) and ``ours``: crit's model calls waiting."""
    from critique_bot import local_model

    return {**local_model.activity(config.url), "ours": local_model.in_flight()}


_stream = threading.local()


@contextlib.contextmanager
def watch_stream(callback: Callable[[str, str], None]) -> Iterator[None]:
    """While the calling thread waits for a reply, ``callback(kind, text)`` gets its pieces as they stream
    (kind "thinking": the model's reasoning). For showing progress only: the reply itself is unchanged."""
    previous = getattr(_stream, "callback", None)
    _stream.callback = callback
    try:
        yield
    finally:
        _stream.callback = previous


def stream_piece(kind: str, text: str) -> None:
    """A provider reports a piece of the reply as it arrives (see :func:`watch_stream`); never raises."""
    callback = getattr(_stream, "callback", None)
    if callback is None or not text:
        return
    try:
        callback(kind, text)
    except Exception:  # noqa: BLE001 - a display problem must not break the model call
        pass
