# SPDX-License-Identifier: Apache-2.0
from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from critique_bot import redaction

from critique_bot.config import (
    ABSOLUTE_MAX_PARALLEL_TABS,
    BACKEND_LOCAL,
    DEFAULT_LOCAL_URL,
    ConfigError,
    compose_prompt,
    compose_prompt_from_args,
    default_prompt_template_path,
    format_attachments,
    load_config,
)
from critique_bot.config import (
    _clean,
    _clamped_positive_int,
    _frozen_root,
    _non_negative_float,
    _positive_int,
    backend_kind,
    _resolve_queue_dir,
)


_ENV = (
    "CRITIQUE_CHAT_URL",
    "CRITIQUE_MODEL",
    "CRITIQUE_QUEUE_DIR",
    "CRITIQUE_MAX_PARALLEL_TABS",
    "CRITIQUE_GITLAB_URL",
    "CRIT_REDACT_TERMS",
    "CRITIQUE_EGRESS",
)


class EnvIsolated(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self._tmp.name)
        self._saved = {key: os.environ.pop(key, None) for key in _ENV}

    def tearDown(self) -> None:
        for key, value in self._saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self._tmp.cleanup()

    def _write(self, payload: dict) -> Path:
        path = self.folder / "config.json"
        path.write_text(json.dumps(payload), encoding="utf-8")
        return path

    def _local(self, extra: dict | None = None) -> dict:
        payload = {"backend": "local", "url": "http://127.0.0.1:8080"}
        if extra:
            payload.update(extra)
        return payload


class ComposePromptTests(unittest.TestCase):
    def test_replaces_patch(self) -> None:
        self.assertEqual(compose_prompt("before {patch} after", "DIFF"), "before DIFF after")

    def test_replaces_mr_context_placeholder(self) -> None:
        out = compose_prompt("CTX {mr_context}\n{patch}", "DIFF", "Title: Hello")
        self.assertIn("Title: Hello", out)
        self.assertIn("DIFF", out)
        self.assertNotIn("{mr_context}", out)

    def test_injects_mr_context_without_placeholder(self) -> None:
        out = compose_prompt("REVIEW:\n{patch}", "DIFF", "Tickets: AAOS-1")
        self.assertTrue(out.startswith("SYSTEM"))
        self.assertIn("Tickets: AAOS-1", out)
        self.assertIn("DIFF", out)

    def test_empty_mr_context_placeholder(self) -> None:
        out = compose_prompt("{mr_context}\n{patch}", "DIFF", "")
        self.assertIn("No GitLab merge-request metadata", out)

    def test_replaces_files_placeholder(self) -> None:
        out = compose_prompt("FILES\n{files}\nPATCH\n{patch}", "DIFF", "", "class Foo {}")
        self.assertIn("class Foo {}", out)
        self.assertIn("DIFF", out)
        self.assertNotIn("{files}", out)

    def test_empty_files_placeholder(self) -> None:
        out = compose_prompt("{files}\n{patch}", "DIFF", "", "")
        self.assertIn("No full-file context was attached.", out)

    def test_injects_files_without_placeholder(self) -> None:
        out = compose_prompt("REVIEW:\n{patch}", "DIFF", "", "class Foo {}")
        self.assertIn("FILE CONTEXT", out)
        self.assertIn("class Foo {}", out)
        self.assertIn("DIFF", out)

    def test_missing_placeholder(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            compose_prompt("no placeholder", "x")
        self.assertIn("{patch}", str(ctx.exception))


class FormatAttachmentsTests(unittest.TestCase):
    def test_empty(self) -> None:
        self.assertEqual(format_attachments([]), "")

    def test_unnamed_joins_raw(self) -> None:
        self.assertEqual(
            format_attachments([("a.txt", "one\n"), ("b.txt", "two")], named=False),
            "one\n\n\ntwo",
        )

    def test_named_sections(self) -> None:
        out = format_attachments([("a.txt", "hello\n"), ("b.txt", "world")])
        self.assertIn("--- file: a.txt ---", out)
        self.assertIn("hello", out)
        self.assertIn("--- file: b.txt ---", out)
        self.assertTrue(out.endswith("\n"))


class ComposePromptFromArgsTests(unittest.TestCase):
    def test_empty_prompt_rejected(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            compose_prompt_from_args("   ")
        self.assertIn("empty", str(ctx.exception))

    def test_no_attachments(self) -> None:
        self.assertEqual(compose_prompt_from_args("hello"), "hello")

    def test_appends_named_files(self) -> None:
        out = compose_prompt_from_args("Look:", [("a.py", "x = 1")])
        self.assertTrue(out.startswith("Look:"))
        self.assertIn("--- file: a.py ---", out)
        self.assertIn("x = 1", out)

    def test_files_placeholder(self) -> None:
        out = compose_prompt_from_args("Files:\n{files}", [("a.py", "code")])
        self.assertIn("--- file: a.py ---", out)
        self.assertNotIn("{files}", out)

    def test_patch_placeholder_single_raw(self) -> None:
        out = compose_prompt_from_args("Patch:\n{patch}", [("diff.patch", "diff --git")])
        self.assertIn("diff --git", out)
        self.assertNotIn("{patch}", out)

    def test_patch_placeholder_multiple_named(self) -> None:
        out = compose_prompt_from_args(
            "{patch}",
            [("a.diff", "one"), ("b.diff", "two")],
        )
        self.assertIn("--- file: a.diff ---", out)
        self.assertIn("--- file: b.diff ---", out)

    def test_placeholder_without_files(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            compose_prompt_from_args("see {files}")
        self.assertIn("no files", str(ctx.exception))
        with self.assertRaises(ConfigError):
            compose_prompt_from_args("see {patch}")

    def test_both_placeholders(self) -> None:
        out = compose_prompt_from_args(
            "files={files}\npatch={patch}",
            [("only.txt", "BODY")],
        )
        self.assertIn("BODY", out)
        self.assertNotIn("{files}", out)
        self.assertNotIn("{patch}", out)


class ParseHelpersTests(unittest.TestCase):
    def test_clean(self) -> None:
        self.assertEqual(_clean(None), "")
        self.assertEqual(_clean("  x  "), "x")
        self.assertEqual(_clean(3), "3")

    def test_positive_int(self) -> None:
        self.assertEqual(_positive_int("n", None, 7), 7)
        self.assertEqual(_positive_int("n", "", 7), 7)
        self.assertEqual(_positive_int("n", "9", 7), 9)
        with self.assertRaises(ConfigError):
            _positive_int("n", "nope", 1)
        with self.assertRaises(ConfigError):
            _positive_int("n", 0, 1)
        with self.assertRaises(ConfigError):
            _positive_int("n", -2, 1)

    def test_clamped_positive_int(self) -> None:
        self.assertEqual(_clamped_positive_int("n", 3, 1, 8), 3)
        self.assertEqual(_clamped_positive_int("n", 99, 1, 8), 8)

    def test_non_negative_float(self) -> None:
        self.assertEqual(_non_negative_float("n", None, 1.5), 1.5)
        self.assertEqual(_non_negative_float("n", "", 1.5), 1.5)
        self.assertEqual(_non_negative_float("n", "0", 1.5), 0.0)
        with self.assertRaises(ConfigError):
            _non_negative_float("n", "x", 1.0)
        with self.assertRaises(ConfigError):
            _non_negative_float("n", -0.1, 1.0)

    def test_backend_kind(self) -> None:
        for value in ("browser", "WEB", "playwright", "ui", "chat"):
            with self.assertRaises(ConfigError) as ctx:
                backend_kind(value)
            self.assertIn("web chat backend", str(ctx.exception), value)
            self.assertIn("crit configure", str(ctx.exception), value)
        for value in ("", None, "local", "llama.cpp", "llama-server", "lmstudio", "vllm", "openai-compatible"):
            self.assertEqual(backend_kind(value), "local", value)
        for value in ("openai", "anthropic", "palm", "ollama"):
            with self.assertRaises(ConfigError) as ctx:
                backend_kind(value)
            self.assertIn("not supported", str(ctx.exception))

    def test_resolve_queue_dir(self) -> None:
        config_path = Path("/tmp/fake-config.json")
        default = _resolve_queue_dir("", config_path)
        self.assertTrue(default.endswith(".critique-queue"))
        relative = _resolve_queue_dir("jobs", Path("/tmp/cfg/config.json"))
        self.assertTrue(relative.endswith("jobs") or "jobs" in relative)

    def test_frozen_root_none_in_tests(self) -> None:
        self.assertIsNone(_frozen_root())



class LoadConfigErrorTests(EnvIsolated):
    def test_missing_file(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            load_config(self.folder / "nope.json")
        self.assertIn("not found", str(ctx.exception))

    def test_invalid_json(self) -> None:
        path = self.folder / "config.json"
        path.write_text("{not json", encoding="utf-8")
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("invalid JSON", str(ctx.exception))

    def test_root_must_be_object(self) -> None:
        path = self.folder / "config.json"
        path.write_text("[1, 2]", encoding="utf-8")
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("JSON object", str(ctx.exception))

    def test_old_browser_config_is_refused(self) -> None:
        path = self._write({"url": "https://x", "selectors": {"prompt_input": "t", "assistant_messages": ".a"}})
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("web chat backend", str(ctx.exception))
        path = self._write({"backend": "browser", "url": "https://x"})
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("was removed", str(ctx.exception))

    def test_placeholder_model(self) -> None:
        path = self._write(self._local({"model": "YOUR_MODEL_NAME"}))
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("placeholder", str(ctx.exception))

    def test_no_url_means_the_default_server(self) -> None:
        config = load_config(self._write({"model": "qwen"}))
        self.assertEqual(config.backend, BACKEND_LOCAL)
        self.assertEqual(config.url, DEFAULT_LOCAL_URL)

    def test_a_remote_server_must_be_allowed(self) -> None:
        with self.assertRaises(ConfigError) as ctx:
            load_config(self._write({"backend": "local", "url": "http://gpu.corp.example:8080"}))
        self.assertIn("allowed_hosts", str(ctx.exception))
        config = load_config(self._write({
            "backend": "local", "url": "http://gpu.corp.example:8080", "allowed_hosts": ["gpu.corp.example"],
        }))
        self.assertEqual(config.url, "http://gpu.corp.example:8080")

    def test_invalid_timeout(self) -> None:
        path = self._write(self._local({"timeout_ms": "fast"}))
        with self.assertRaises(ConfigError):
            load_config(path)

    def test_hosted_api_backend_rejected(self) -> None:
        path = self._write({"backend": "openai", "model": "gpt-4o"})
        with self.assertRaises(ConfigError) as ctx:
            load_config(path)
        self.assertIn("not supported", str(ctx.exception))


class LoadConfigSuccessTests(EnvIsolated):
    def test_values_from_the_file(self) -> None:
        path = self._write(self._local({"timeout_ms": 12_000, "model": " qwen3-27b ", "reply_stall_ms": 30_000}))
        config = load_config(path)
        self.assertEqual(config.timeout_ms, 12_000)
        self.assertEqual(config.reply_stall_ms, 30_000)
        self.assertEqual(config.model, "qwen3-27b")
        self.assertEqual(config.backend, BACKEND_LOCAL)
        self.assertEqual(config.input_limits.max_files, 80)
        for gone in ("selectors", "idle_ms", "cdp_url", "user_data_dir", "storage_state", "page_network", "site_login"):
            self.assertFalse(hasattr(config, gone), gone)

    def test_model_override_beats_env_and_file(self) -> None:
        path = self._write(self._local({"model": "file-model"}))
        os.environ["CRITIQUE_MODEL"] = "env-model"
        config = load_config(path, model_override="cli-model")
        self.assertEqual(config.model, "cli-model")

    def test_env_overrides_url(self) -> None:
        path = self._write(self._local())
        os.environ["CRITIQUE_CHAT_URL"] = "http://127.0.0.1:9000"
        config = load_config(path)
        self.assertEqual(config.url, "http://127.0.0.1:9000")

    def test_max_prompt_chars_clamped(self) -> None:
        path = self._write(self._local({"max_prompt_chars": 9_999_999}))
        config = load_config(path)
        self.assertEqual(config.max_prompt_chars, 400_000)

    def test_unknown_patch_only_key_is_ignored(self) -> None:
        path = self._write(self._local({"patch_only_file_count": 25}))
        config = load_config(path)
        self.assertFalse(hasattr(config, "patch_only_file_count"))
        self.assertFalse(hasattr(config.input_limits, "patch_only_file_count"))

    def test_gitlab_nested_and_flat_keys(self) -> None:
        path = self._write(
            self._local(
                {
                    "gitlab": {
                        "base_url": "https://gitlab.example.com/",
                        "project_id": "ignored",
                        "mr_iid": "ignored",
                    }
                }
            )
        )
        config = load_config(path)
        self.assertEqual(config.gitlab.base_url, "https://gitlab.example.com/")
        self.assertFalse(hasattr(config.gitlab, "project_id"))

    def test_gitlab_base_url_env_and_flat_alias(self) -> None:
        path = self._write(self._local({"gitlab_base_url": "https://from-file.example"}))
        os.environ["CRITIQUE_GITLAB_URL"] = "https://from-env.example"
        config = load_config(path)
        self.assertEqual(config.gitlab.base_url, "https://from-env.example")

    def test_absolute_max_parallel_constant(self) -> None:
        self.assertEqual(ABSOLUTE_MAX_PARALLEL_TABS, 8)


class DefaultTemplateTests(unittest.TestCase):
    def test_finds_bundled_or_cwd_template(self) -> None:
        path = default_prompt_template_path()
        self.assertTrue(path.is_file())
        text = path.read_text(encoding="utf-8")
        self.assertIn("{patch}", text)
        self.assertIn("{files}", text)
        self.assertIn("{mr_context}", text)
        self.assertIn("AAOS", text)
        self.assertIn("SYSTEM", text)
        self.assertIn("ROLE", text)
        self.assertIn("FEW-SHOT", text)
        self.assertIn("privapp-permissions", text)
        self.assertIn("No actionable findings.", text)
        self.assertIn("**Risk: Safe**", text)
        self.assertIn('"risk"', text)
        self.assertIn('"impact"', text)

    def test_missing_template_error(self) -> None:
        with patch("critique_bot.config.Path.is_file", return_value=False):
            with self.assertRaises(ConfigError) as ctx:
                default_prompt_template_path()
        self.assertIn("template not found", str(ctx.exception))


class RedactSettingsTests(EnvIsolated):
    def tearDown(self) -> None:
        redaction.set_custom_terms(())
        redaction.set_pii_redaction(True)
        super().tearDown()

    def test_defaults(self) -> None:
        config = load_config(self._write(self._local()))
        self.assertEqual(config.redact_terms, ())
        self.assertTrue(config.redact_pii)
        self.assertEqual(redaction.custom_terms(), ())
        self.assertTrue(redaction.pii_redaction_enabled())

    def test_terms_are_cleaned_and_registered(self) -> None:
        config = load_config(self._write(self._local({"redact_terms": [" Acme   Corp ", "Globex", "GLOBEX"]})))
        self.assertEqual(config.redact_terms, ("Acme Corp", "Globex"))
        self.assertEqual(redaction.custom_terms(), ("Acme Corp", "Globex"))
        self.assertEqual(redaction.redact_outgoing("globex ships acme-corp"), "[REDACTED:name] ships [REDACTED:name]")

    def test_env_terms_are_merged(self) -> None:
        os.environ["CRIT_REDACT_TERMS"] = "Initech, globex ,"
        config = load_config(self._write(self._local({"redact_terms": ["Globex"]})))
        self.assertEqual(config.redact_terms, ("Globex", "Initech"))

    def test_bad_terms_are_rejected(self) -> None:
        for bad in ("Acme", {"a": 1}, ["ab"], [""], ["  "], [3], ["x" * 201], [None]):
            with self.subTest(bad=bad):
                with self.assertRaises(ConfigError) as ctx:
                    load_config(self._write(self._local({"redact_terms": bad})))
                self.assertIn("redact_terms", str(ctx.exception))
        os.environ["CRIT_REDACT_TERMS"] = "ok-name,xy"
        with self.assertRaisesRegex(ConfigError, "CRIT_REDACT_TERMS"):
            load_config(self._write(self._local()))

    def test_a_reload_replaces_the_terms(self) -> None:
        load_config(self._write(self._local({"redact_terms": ["Globex"]})))
        load_config(self._write(self._local()))
        self.assertEqual(redaction.custom_terms(), ())

    def test_pii_can_be_turned_off(self) -> None:
        config = load_config(self._write(self._local({"redact_pii": False})))
        self.assertFalse(config.redact_pii)
        self.assertEqual(redaction.redact_outgoing("mail jane@corp.io"), "mail jane@corp.io")  # gitleaks:allow
        with self.assertRaisesRegex(ConfigError, "redact_pii"):
            load_config(self._write(self._local({"redact_pii": "no"})))

    def test_example_configs_carry_the_keys(self) -> None:
        root = Path(__file__).resolve().parents[1]
        for name in ("config.example.json", "config.local.example.json"):
            data = json.loads((root / name).read_text(encoding="utf-8"))
            self.assertEqual((data["redact_terms"], data["redact_pii"]), ([], True), name)


if __name__ == "__main__":
    unittest.main()
