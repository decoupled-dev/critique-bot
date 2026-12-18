"""The page's live model line: llama.cpp /slots summed up (counts only) and crit's own calls in flight."""

from __future__ import annotations

import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from critique_bot import local_model
from test_host import HostCase

SLOT = {"id": 0, "n_ctx": 32768, "is_processing": True, "n_prompt_tokens": 60000, "n_prompt_tokens_processed": 20000,
        "n_prompt_tokens_cache": 12000, "next_token": [{"n_decoded": 0}], "params": {"temperature": 0.2}}


def _serve(payload: object) -> tuple[ThreadingHTTPServer, str]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: object) -> None:
            pass

        def do_GET(self) -> None:  # noqa: N802 - http.server's name
            data = json.dumps(payload).encode()
            self.send_response(200 if self.path == "/slots" else 404)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


class ActivityTest(unittest.TestCase):
    def check(self, payload: object) -> dict:
        server, url = _serve(payload)
        try:
            return local_model.activity(url)
        finally:
            server.shutdown()
            server.server_close()

    def test_reading_writing_idle(self) -> None:
        got = self.check([SLOT])
        self.assertEqual((got["state"], got["prompt"], got["read"], got["cached"]), ("reading", 60000, 32000, 12000))
        got = self.check([dict(SLOT, n_prompt_tokens=60812, next_token=[{"n_decoded": 812}])])
        self.assertEqual((got["state"], got["written"], got["prompt"]), ("writing", 812, 60000))
        self.assertEqual(self.check([dict(SLOT, is_processing=False)])["state"], "idle")
        self.assertNotIn("params", json.dumps(got))

    def test_unknown_and_never_another_host(self) -> None:
        self.assertEqual(self.check({"error": "no"})["state"], "unknown")
        with mock.patch("urllib.request.OpenerDirector.open") as opened:
            self.assertEqual(local_model.activity("http://10.1.2.3:8080")["state"], "unknown")
            opened.assert_not_called()

    def test_in_flight(self) -> None:
        self.assertEqual(local_model.in_flight(), 0)
        with local_model._Flight(), local_model._Flight():
            self.assertEqual(local_model.in_flight(), 2)
        self.assertEqual(local_model.in_flight(), 0)


class RouteTest(HostCase):
    def test_route(self) -> None:
        with mock.patch.object(local_model, "activity", return_value={"state": "writing", "written": 5}) as act:  # via model_api
            status, body = self.call("GET", "/v1/model/activity")
            self.call("GET", "/v1/model/activity")
        self.assertEqual(status, 200)
        data = body
        self.assertEqual((data["state"], data["written"], data["ours"]), ("writing", 5, 0))
        self.assertEqual(act.call_count, 1)   # at most every 0.5 s, however many pages ask
        self.assertEqual(self.call("GET", "/v1/model/activity", token=None)[0], 401)


if __name__ == "__main__":
    unittest.main()


class StreamTest(unittest.TestCase):
    def test_watcher_is_per_thread_and_never_raises(self) -> None:
        from critique_bot import model_api

        got: list[tuple[str, str]] = []
        with model_api.watch_stream(lambda kind, text: got.append((kind, text))):
            model_api.stream_piece("thinking", "a")
            other = threading.Thread(target=model_api.stream_piece, args=("thinking", "from another thread"))
            other.start()
            other.join()
            with model_api.watch_stream(lambda kind, text: 1 / 0):
                model_api.stream_piece("thinking", "boom")   # a broken display must not break the call
            model_api.stream_piece("thinking", "b")
        model_api.stream_piece("thinking", "after")
        self.assertEqual(got, [("thinking", "a"), ("thinking", "b")])

    def test_the_client_reports_thinking_as_it_streams(self) -> None:
        from critique_bot import model_api

        client = local_model.LocalModelClient.__new__(local_model.LocalModelClient)
        got: list[str] = []
        detail: dict = {}
        with model_api.watch_stream(lambda kind, text: got.append(text)):
            for piece in ("The focus ", "write races."):
                client._chunk({"choices": [{"delta": {"reasoning_content": piece}}]}, detail)
            client._chunk({"choices": [{"delta": {"content": "Fix it."}}]}, detail)
        self.assertEqual(got, ["The focus ", "write races."])

    def test_the_engine_sends_batches_as_live_events(self) -> None:
        from critique_bot.engine.api import EventUI

        sent: list[dict] = []

        class Handle:
            def _live(self, kind: str, **fields: object) -> None:
                sent.append({"type": kind, **fields})

        ui = EventUI.__new__(EventUI)
        ui.handle = Handle()
        clock = iter([100.0, 100.1, 100.2, 100.4, 100.5])
        with mock.patch("critique_bot.engine.api.time.monotonic", lambda: next(clock)):
            for piece in "abcde":
                ui.model_stream("thinking", piece)
        self.assertEqual(sent, [{"type": "model_stream", "part": "thinking", "text": "a"},
                                {"type": "model_stream", "part": "thinking", "text": "bcd"}])


class PageFontsTest(unittest.TestCase):
    def test_the_page_serves_its_fonts_and_the_policy_allows_only_its_own(self) -> None:
        from pathlib import Path

        from critique_bot import host, server

        self.assertIsNotNone(host._PAGE_FILE.fullmatch("/hanken-grotesk.woff2"))
        self.assertIsNone(host._PAGE_FILE.fullmatch("/../x.woff2"))
        self.assertEqual(host._PAGE_TYPES["woff2"], "font/woff2")
        ui = Path(host.__file__).parent / "host_ui"
        for name in ("hanken-grotesk.woff2", "plex-mono-400.woff2", "plex-mono-500.woff2"):
            self.assertEqual((ui / name).read_bytes()[:4], b"wOF2")
            self.assertIn(f"url({name})", (ui / "ui.css").read_text())
        self.assertIn("SIL Open Font License", (ui / "fonts.LICENSE").read_text())
        self.assertIn("font-src 'self';", Path(server.__file__).read_text())
