# crit

Local coding agent and patch reviewer. The model runs on your own hardware: Qwen, Gemma or another model behind an OpenAI-compatible server such as llama.cpp's `llama-server`, LM Studio, or vLLM, on this PC or on the network (`url` in `config.json`).

**One command, `crit`, with modes.** The first word picks the mode:

```bash
crit "fix the failing test"           # coding agent (the default)
crit review --patch-file diff.patch   # code review: reads the project, then reports
crit ask --prompt "Summarize" a.txt   # one-shot prompt (alias: general)
crit chat                             # interactive conversation
crit worker | submit | queue-status | gitlab-post | eval
```

`--mode MODE` still works and means the same as the mode word. Details: [Modes](COMMANDS.md#modes).

Command reference for Linux (bash) and Windows PowerShell: [`COMMANDS.md`](COMMANDS.md).

How the code is layered (models, tools, engine, apps, routing) and the interface each layer offers: [`docs/architecture.md`](docs/architecture.md).

Prebuilt downloads for Linux (.deb and zip) and Windows: see [docs/install.md](docs/install.md).

Measuring crit (or opencode) on a suite of real tasks with a fixed model: [`docs/eval.md`](docs/eval.md).

Running a local model (servers, launch lines, model profiles, `crit doctor model`): [`docs/local-models.md`](docs/local-models.md).

## Requirements

- Python 3.10+
- An OpenAI-compatible model server such as llama.cpp's `llama-server` with a GGUF model (`llama-server -m model.gguf --port 8080 -c 32768`), or LM Studio or vLLM

## Setup

```bash
python -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
pip install -e .
```

That installs `rich` and `prompt_toolkit` for the `crit` screen. To install everything and put `crit` on `PATH` in one step, use `scripts/setup-crit.sh` (Linux, macOS) or `scripts\setup-crit.ps1` (Windows): [`docs/agent.md`](docs/agent.md#quick-setup-with-the-script).

Installed from a release (`.deb` or zip)? See [docs/install.md](docs/install.md). Either way there is no config to copy. crit keeps everything it makes for you in one private folder, `~/.crit` (`%USERPROFILE%\.crit` on Windows; `CRIT_HOME` moves it): `config.json`, `cache/`, and the self-installed program (`app/<version>/`, `bin/`). Settings from older versions are moved in once (the move is noted in the log file, `~/.crit/logs/crit.log`).

### First run

A config file found without asking (`CRIT_CONFIG_FILE`, `/etc/crit/crit.json`, `%ProgramData%\crit\crit.json`) is used with no questions. Otherwise `crit` asks, one question at a time:

```
Model server (ip:port):
(Or use a config file: crit config --config-file PATH)
```

crit checks the server (`reachable, 2 models: qwen3-27b, gemma3-12b`, `refused: ...`, `timed out: ...`, `unknown host: ...`) and asks which model. A server on another PC is added to `allowed_hosts`. If the server answers 401 or 403, crit says `the server needs an API key` and asks `API key: ` (typing is not shown); a refused key is asked once more, then `Try another key? [Y/n]`.

Then the names to hide, a line about personal data, `Saved to <path>.`, and your command carries on. Ctrl+C at any question writes nothing. Without a terminal (CI, pipes) crit asks nothing and names the one-line command instead. Every answer has a `crit config` flag:

```bash
crit config --backend local --local-url 192.168.1.50:8080 --model qwen2.5-coder-14b
crit config --redact "Acme, Globex"                      # names to hide
crit config --check                                      # does the server answer?
crit config                                              # show the settings in plain words
```

Field-by-field reference, every `crit config` flag, and which file a command uses: [`docs/config.json.md`](docs/config.json.md). For a model on this PC: `crit config --backend local --local-url http://127.0.0.1:8080 --model NAME` (see [Local model](docs/config.json.md#local-model-backend-local)).

A `config.json` from an older version that still uses the web page (`backend: browser`, or `selectors`) is refused with a message. Run `crit configure`, or `crit config --backend local --local-url http://127.0.0.1:8080`, to switch it to a model server.

A local server that needs an API key: `crit config --api-key` asks for it without showing it (`crit config --api-key -` reads it from stdin, `crit config --api-key none` removes it), or set `CRIT_API_KEY`. The key is kept only in your own `~/.crit/config.json` (a shared config file cannot supply it), is sent as `Authorization: Bearer <key>` only to the configured local server, and is never logged; `crit config` shows only `API key: set` or `API key: not set`. The context window comes from `local.num_ctx`; when that is 0, crit reads it from the server (llama.cpp `/props`, vLLM `/v1/models`) and otherwise assumes 32768. It never asks.

Env overrides: `CRIT_URL`, `CRIT_MODEL`.

## Check the install

Send a one-shot prompt to the model server:

```bash
crit ask --prompt "Reply with exactly one word: PONG."
```

## Run

### Review

`crit review` gives the patch and the review format in [`prompts/review.txt`](prompts/review.txt) to the Code Reviewer. Before it reports, the reviewer reads what it needs with read-only tools: the changed files, their callers, tests, interfaces, manifests, git history. Edits, commands, web fetches, helper conversations, and paths outside the project are refused without asking, so a patch cannot make crit act. It has 20 tool rounds by default (`--max-rounds`), and its last reply is the review. It writes `{output-dir}/review.md` + `review.json` in the same format as before, so `gitlab-post` works unchanged. The transcript goes to `.crit/sessions/`.

```bash
crit review --patch-file diff.patch      # or: git diff main | crit review
```

`--quick` runs the one-shot review instead: one message with the patch and the changed files, and no tools. It's faster and uses fewer turns. The CI worker uses the one-shot review; `submit` refuses `--deep` for now, because the worker only runs one-shot reviews.

The one-shot review:

```bash
crit review --quick --patch-file diff.patch --output-dir ./out
```

Omit `--patch-file` to read the patch from stdin. `--prompt-template` can replace the default review template (`{patch}` required; `{files}` is HEAD contents of changed files when they fit one paste). Review mode always loads those files from `--repo-dir` (or the CI checkout). When everything fits, one paste is ordered instructions → HEAD files → patch. When it would overflow, the worker sends those as separate turns in the same order (ACK on a file means keep it for the review).

### General

Sends your prompt as-is, with optional files (patch, source, or any UTF-8 text). Writes `{output-dir}/reply.md` + `reply.json`.

```bash
crit ask --prompt "Summarize this change and list risks" \
  diff.patch

crit ask --prompt-file instructions.txt \
  --file src/cli.py \
  src/config.py
```

`--file` and trailing paths both attach files. If the prompt contains `{files}` or `{patch}`, those contents replace the placeholder; otherwise they are appended after the prompt, labeled with each path.

### Interactive conversation

Interactive conversation in this terminal. Type a message at `You>`; a `Thinking...` spinner shows until the assistant reply is printed. `exit` / `quit` / Ctrl-D ends the session and writes `{output-dir}/chat.md` + `chat.json`. Diagnostic logs go to `~/.crit/logs/crit.log`; pass `--logs` to also print them on stderr.

```bash
crit chat
```

Optional first message and files:

```bash
crit chat --prompt "Let's go through this file" \
  src/cli.py
```

In-session commands: `/help`, `/file PATH [message]` to attach a file to the next turn, and a trailing `\` to continue a line.

### Agent

`crit` is the local coding agent. It edits the repo on this machine. The first run in a folder creates `.crit/`, picks the role crit plays in this project from its files (Expert Developer by default; Code Reviewer, AOSP Expert, Android App Engineer, AI Expert, or Test Engineer; the role's paragraph follows the instructions, the log file names it, and `/role` or `--role` changes it), asks once per user which text style looks right in this terminal, and, when crit has no settings yet, asks for the model server (see [First run](#first-run)): it asks for `ip:port` on this PC or the network, checks it, and lists the server's models to pick from; the answers go to your user settings. `crit configure` asks again, and `crit config` shows or changes any setting. Later runs go straight to the task. The instructions in [`prompts/agent.txt`](prompts/agent.txt) go out in front of the first task, in the same message, so the first reply already works on it and emits `<tool_call>` blocks. Later turns are tool results, each followed by a short STATE block (files read, files changed, last command) so the model keeps track in a long conversation. Edits run as soon as you approve them, or at once in auto mode (`--yes`). Shift+Tab switches between ask, accept-edits, auto, and plan modes; `crit --plan` makes the model send a plan you approve before anything changes. Built-in skills (Android, AOSP, Android Automotive, JUnit/Espresso, Gradle, Java, Kotlin, Compose, C++/JNI, ASPICE, functional safety) go with the tasks they fit. A self-contained part of a task (an investigation, a contained change, a test run) can go to a short helper conversation that reports back (`delegate`), which keeps the main conversation small; several run at the same time. Only the conversation with the model server leaves crit, and with a server on this PC nothing leaves the PC: see [docs/security.md](docs/security.md). See [docs/agent.md](docs/agent.md#modes). A question with no file change is answered in words and that task ends. A reply that answers and also prints tool calls shows the answer and runs the calls. A refusal, or a question that only hands the task back, is sent back until the model calls a tool or finishes; after three in a row the next one ends the task as FAILED. A real question that needs your decision (or an `ask_user` call) is shown to you, and your answer goes back to the model. When the model says no edit is needed, or replies COMPLETED or DONE, that task ends; after an edit, a configured check command runs first. `crit undo` restores the files changed by the last task.

The session screen works like Claude Code: a header box with the folder, model, shell, permission mode, and role; a `>` input box with history (`.crit/history`), Alt+Enter or Ctrl+J for a new line, `/` for commands (`/help`, `/new`, `/clear`, `/undo`, `/permissions`, `/role`, `/status`, `/shell`, `/tools`, `/theme`, `/exit`), and `@` to complete file paths. Each tool step prints `● Read(src/app.py)` with a `⎿` result line; edits show a numbered diff. Edits, commands, web fetches, and paths outside the project ask first (yes / yes for this session / no with a note to the model); `crit --yes` or `"permissions": "auto"` in `.crit/settings.json` skips the prompts. Ctrl+C stops a task and the reply the model is still writing; twice on an empty prompt (or Ctrl+D, or `exit`) leaves. Piped output is plain text, and `NO_COLOR` is honored. Details: [`docs/agent.md`](docs/agent.md).

```bash
crit
crit "update the test cases"
crit --yes "fix the failing test"
crit undo
```

The first `crit` creates `.crit/` (settings, a code index in `.crit/cache/index.db`, and session transcripts) and records `config.json` when that file is in the repo. `crit init` rebuilds the index without replacing settings. A task run from a subdirectory finds `.crit` by walking upward. A project's old `.bot/` folder is renamed to `.crit/` on first use (when both exist, `.crit` is used). When the project is your home folder itself, its data lives in `~/.crit/projects/home/`. The index works with the standard library alone; `pip install -e .[index]` adds tree-sitter parsers for more exact symbol spans in Python, Java, Kotlin, Go, Rust, C, C++, C#, JavaScript, and TypeScript.

In an IDE: `crit --acp` runs crit as an Agent Client Protocol agent, so Android Studio (Bring Your Own Agent), the other JetBrains IDEs, and Zed can use it as their coding agent. Setup and details: [`docs/acp.md`](docs/acp.md).

To put `crit` on `PATH` and reuse one `config.json` from any folder, run the setup script for your OS: `scripts/setup-crit.sh` on Linux and macOS, `.\scripts\setup-crit.ps1` on Windows. Script options and the manual steps for both: [`docs/agent.md`](docs/agent.md#quick-setup-with-the-script).

## Quiet sessions and the log file

A normal run shows only questions (first-run setup and approvals), the agent's own screen, install and uninstall results, and one plain line when crit cannot continue (`Problem: ...`, or `crit stopped: ... Details: ~/.crit/logs/crit.log`). Everything else (the project's role, which config file is used, file moves, warnings) goes only to `~/.crit/logs/crit.log`. That file is always written, is readable only by you, is rotated at about 2 MB (3 files kept), and every line is redacted like outgoing messages. `--logs` also prints the log lines on stderr.

## Uninstall

`crit uninstall` (on Windows also Settings > Apps > Installed apps > crit > Uninstall) removes crit's program and settings, and keeps project data and each project's `.crit` folder. Details: [docs/install.md](docs/install.md#uninstall).

## CI runner (GitLab)

GitLab runner and project setup: [`docs/gitlab-ci.md`](docs/gitlab-ci.md).

On the runner PC, start **one worker**. The job calls **submit**, waits for `out/review.md`, then posts it on the MR. The worker is the only process that talks to the model server, so jobs queue instead of competing for it.

```bash
# once, on the runner (systemd: packaging/crit-worker.service)
crit worker --config /opt/crit/config.json --logs

# each GitLab job
crit submit --config /opt/crit/config.json --output-dir out

# post the result (project + MR come from CI_PROJECT_ID / CI_MERGE_REQUEST_IID)
crit gitlab-post --review-file out/review.md --patch-file diff.patch
```

The job and the worker must share `queue_dir` (default: `.critique-queue` next to `config.json`). Concurrent MRs enqueue; the worker runs up to `max_parallel_tabs` reviews at once (default 1) with `min_interval_seconds` between starts. A job that keeps hitting model-server errors is retried `max_attempts` times and then failed, so a broken session cannot spin the queue forever.

To see what CI sees:

```bash
crit queue-status --config /opt/crit/config.json
```

It prints whether the worker is alive, what is waiting or in progress, and how recent jobs ended; `--json` for scripts. It exits non-zero when no worker is running, which makes it a usable health check.

Copy [`.gitlab-ci.yml`](.gitlab-ci.yml) (Linux) or [`packaging/gitlab-ci.windows.yml`](packaging/gitlab-ci.windows.yml) (Windows) into the app repo. The runner must be self-hosted, **shell** executor, tag `crit`. `gitlab-post` needs `CRIT_GITLAB_TOKEN` (scope `api`). Shared GitLab.com / instance runners and Docker executors cannot run crit: there is no shared queue and usually no route to your model server.

`crit chat` is local/debug only. One-shot `crit review --quick --patch-file …` (no `submit`) still works for a single machine.

## Deploy

Windows PowerShell and Linux zip (and pip wheel) instructions: [DEPLOY.md](DEPLOY.md).

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE).
