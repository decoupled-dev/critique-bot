# config.json reference

You rarely edit this file by hand. `crit` asks for what it needs on the first run, and
`crit config` changes any setting from the command line (below). The starters remain for
reference and for CI images:

| Starter | Use |
| --- | --- |
| [`config.example.json`](../config.example.json) | A model behind an OpenAI-compatible server, with every common key |
| [`config.local.example.json`](../config.local.example.json) | A smaller local-model starter (llama.cpp, LM Studio, vLLM) |

The file is JSON. Unknown keys are ignored. Env vars override matching fields when set.

## Where the file is

Every command uses the first of these that applies:

1. `--config FILE` on the command line;
2. the `CRIT_CONFIG` environment variable;
3. the config recorded for the project in `.crit/settings.json` (`"config"`), if the file exists
   and you approved it (see [security.md](security.md#what-the-repository-may-not-change));
4. a `config.json` in the project root, if it exists, git does not track it, and you approved it;
5. your user config: `config.json` in crit's folder, `~/.crit/config.json`
   (`%USERPROFILE%\.crit\config.json` on Windows; `CRIT_HOME` moves the folder). In 1.0.x
   it was `~/.config/critique-bot/config.json` (`%APPDATA%\critique-bot\config.json`); crit
   moves it once (the log file notes the move).

crit writes the user config owner-only (0600 in the 0700 `.crit` folder on Linux and macOS;
an owner-only ACL on Windows), replacing it in one step so it is never half-written.

When no file exists, a command in a terminal asks the first-run questions (the model server,
the model, names to hide; see [install.md](install.md#set-up)) and writes the user config.
Without a terminal (CI, the worker, `--acp`) it exits with a sentence naming `crit config
--backend local --local-url http://IP:PORT`. `crit configure` asks the questions again.

A config written for the web page by an older version (`backend: browser`, or `selectors`)
is refused with a message naming `crit configure` and `crit config --backend local
--local-url http://127.0.0.1:8080`.

## The config file (`config_file`)

A team can hand out one shared file with `url`, `model`, and the rest; see
[config-file.md](config-file.md). Your user config then only names it:

```json
{ "config_file": "\\\\server\\share\\crit.json" }
```

crit finds it from `config_file`, else `CRIT_CONFIG_FILE`, else `/etc/crit/crit.json`
(`%ProgramData%\crit\crit.json` on Windows); the old `/etc/critique-bot/crit.json` and
`%ProgramData%\critique-bot\crit.json` are still read when the new ones are missing. Which
file is used is noted in the log file `~/.crit/logs/crit.log`, not on screen. Its keys sit between crit's defaults and
your own settings: `url`, `backend`, `local`, `allowed_hosts`, `redact_pii`, and
`gitlab.base_url` are locked; `egress` can only be tightened; `redact_terms` add up; every
other key is a default you may override. It must set `url`. A copy of the last good read is kept in
`cache/config-file.cache.json` in crit's folder and used when the file cannot be read (the
log file says when that copy is used). A `local.api_key` in it is ignored (the API key is
personal).

The user config also keeps per-user preferences: `theme`, `syntax_preview`, and `welcomed`
(the first-run welcome was shown). They apply in every project; a project keeps its own
`theme` in `.crit/settings.json` only if one was set there.

## `crit config`

`crit config` with no flags prints the settings in plain words:
the file and why it was chosen, backend, url, network mode, allowed sites, hidden
names, personal-data redaction, GitLab address, model, and for a local model `API key: set`
or `API key: not set`. Tokens and keys are never printed (`CRIT_GITLAB_TOKEN` is an
environment variable, and the API key is shown only as set or not set).

| Flag | Sets |
| --- | --- |
| `--config-file PATH` | `config_file` (checked first; `none` removes it) |
| `--backend local` | `backend` (defaults `url` to `http://127.0.0.1:8080`) |
| `--local-url ADDR` | the model server's `url` (`ip:port` or `http(s)://host:port`), `backend: local`; a server on another PC is added to `allowed_hosts` |
| `--model NAME` | `model` (`""` for the default) |
| `--api-key` | `local.api_key` in your own config: asks for it without echo; `--api-key -` reads it from stdin, `--api-key none` removes it. Saved with the server it is for (`local.api_key_url`) |
| `--api-key-url URL` | the model server your saved API key may be sent to besides the one in your own config (`local.api_key_url`) |
| `--allow-host H` / `--remove-host H` | `allowed_hosts` (repeatable; a URL is reduced to its host) |
| `--redact NAMES` / `--unredact NAME` | `redact_terms` (repeatable or comma-separated; at least 3 letters or digits) |
| `--pii on\|off` | `redact_pii` |
| `--egress strict\|open` | `egress` |
| `--theme ID` | the terminal style, in the user config (every project) |
| `--gitlab-url URL` | `gitlab.base_url` (https only; `""` removes it) |
| `--gitlab-token [TOKEN]` | `gitlab.token` in your user config only. No value asks for it without echo, `-` reads stdin, `none` removes it |
| `--jira-url URL` | `jira.base_url` (https only; `""` removes it) |
| `--jira-email EMAIL` | `jira.email`, Jira Cloud only (`""` removes it) |
| `--jira-token [TOKEN]` | `jira.token` in your user config only (like `--gitlab-token`) |
| `--check` | checks that the model server answers (and which models it lists) |
| `--reset` | removes the file (asks first in a terminal; needs `--yes` otherwise) |
| `--path` | prints the file's path |
| `--config FILE` | changes that file instead |

Every value is checked before anything is written, and a change that would stop a working
file from loading is refused with the reason (exit code 2). A file that is not complete yet
(for example only `--redact` so far) is saved with a "Not ready yet" note.

```bash
crit config --local-url 192.168.1.50:8080 --redact "Acme, Globex"
crit config --pii on --egress strict --gitlab-url https://gitlab.example.com
```

### Asked later, when needed

In an interactive terminal session (never in CI, the worker, `--acp`, or piped runs; `--yes`
does not answer these):

- A command needs `gitlab.base_url` and none is set: crit asks for the https address and saves it.

GitLab runner layout and the worker/submit split: [`gitlab-ci.md`](gitlab-ci.md).

## `backend`

Optional. The only backend is `local` (also `llama.cpp`, `llama-server`, `lmstudio`, `vllm`, `openai-compatible`): a model behind an OpenAI-compatible server, such as Qwen or Gemma in llama.cpp's `llama-server`. See [Local model](#local-model-backend-local).

`browser` (and `web`, `playwright`, `ui`, `chat`), the web page driven in Edge, was removed. A config that still names it fails to load with a message saying how to switch.

Hosted APIs (`openai`, `anthropic`, ...) are not a backend: the only data that leaves the PC is the conversation with the configured url ([security.md](security.md)).

## Local model (`backend: local`)

The model runs behind an OpenAI-compatible server (llama.cpp's `llama-server`, LM Studio, vLLM) and crit calls its HTTP API directly. Nothing leaves the PC: the server must be on `localhost` / `127.0.0.1` (a model on another machine in the LAN is allowed only when its host is listed in `allowed_hosts`), and the request never goes through an `http_proxy`. Ollama works through its OpenAI-compatible endpoint (`url` `http://127.0.0.1:11434`); its native API (`local.api: ollama`) is not supported. Per-server launch lines, model profiles and `crit doctor model`: [local-models.md](local-models.md).

`crit configure` (or the first `crit` with no config) asks for these and writes the file. In one line: `crit config --backend local --local-url http://127.0.0.1:8080 --model NAME`. By hand:

```bash
llama-server -m models/qwen2.5-coder-14b-instruct-q4_k_m.gguf --host 127.0.0.1 --port 8080 -c 32768
```

```json
{
  "backend": "local",
  "url": "http://127.0.0.1:8080",
  "model": "qwen2.5-coder-14b",
  "local": { "num_ctx": 32768 }
}
```

`num_ctx` may be left out: crit then reads the context window from the server.

| Key | Default | Meaning |
| --- | --- | --- |
| `url` | `http://127.0.0.1:8080` | Base URL of the server (`llama-server`'s default port; LM Studio uses `1234`). A path such as `/v1` may be included. |
| `model` | first model the server lists | The model name as the server lists it at `/v1/models` (llama-server: the file name, or `--alias`). `--model` and `CRIT_MODEL` override it. |
| `local.api` | `openai` | The only API crit speaks: `/v1/chat/completions` and `/v1/models`. |
| `local.num_ctx` | 0 (read from the server) | The context window the server was started with (`llama-server -c`). crit sizes its conversations to it; it is not sent to the server. When it is 0 or not set, crit reads it from the server (llama.cpp: `GET /props`, `default_generation_settings.n_ctx`; vLLM: `GET /v1/models`, `data[].max_model_len`) and otherwise assumes 32768. crit never asks for it. |
| `local.api_key` | none | The server's API key, sent as `Authorization: Bearer <key>` only to this server. Read only from your own `~/.crit/config.json` or `CRIT_API_KEY`; a shared config file cannot supply it (it is ignored there). It is bound to its server: a config other than your own (a project's, or `--config`) gets it only when its `url` has the same scheme, host and port as `local.api_key_url` (saved with the key), the `url` in your own config, or `CRIT_API_KEY_URL`; otherwise the log file says it was not sent. `crit config --api-key-url URL` binds it to another server. Never logged, and redacted from transcripts and the log file. Set it with `crit config --api-key`. |
| `local.temperature` | server default | Sampling temperature. 0 to 0.3 suits code. |
| `local.max_tokens` | the profile's, else none sent | The longest reply, sent as `max_tokens`. Hosted gateways (OpenRouter) reserve credit for the model's whole output window without it, and refuse with HTTP 402 on a small balance: set 8192 there. |
| `local.profile` | chosen by the model name | The [model profile](local-models.md#model-profiles) to use, by id (`qwen3.6-27b`, `gemma3`, `generic`, or one of yours in `~/.crit/profiles/`). Left out, crit picks the profile whose name pattern fits `model` best, else `generic`. An unknown id is logged and ignored. |

### Model profiles

A profile holds what differs between model families: native or prompted tool calls, the sampling the model card recommends (`temperature`, `top_p`, `top_k`, ...), whether earlier reasoning goes back to the model, and context and output limits. `local.temperature` and `local.max_tokens` still win over the profile, and so does an explicit `local.num_ctx` over the profile's `effective_context`. `crit doctor model` shows which profile is in use and checks the server's tool calls; [local-models.md](local-models.md) lists the built-in profiles, the server presets, and how to write your own.

```json
{
  "backend": "local",
  "url": "http://127.0.0.1:8000",
  "model": "Qwen/Qwen3.6-27B",
  "local": { "profile": "qwen3.6-27b" }
}
```

Replies are streamed, so the [waiting settings](#waiting-for-a-reply) apply the same way: `reply_start_ms` (at least 120 s here, since a large model may take that long to load), `reply_stall_ms` between two chunks, and `reply_max_ms` for the whole reply. A model that stops at its output limit is logged as cut off.

On the first run, after `Checking http://IP:PORT ...`, a server that answers 401 or 403 makes crit say `the server needs an API key` and ask `API key: ` (no echo). A refused key is asked once more, then `Try another key? [Y/n]`.

The agent's conversation-size defaults are scaled to the context window: a new conversation starts at about `num_ctx × 2` characters instead of 120,000, and tool results are capped at `num_ctx / 2` characters. `compact_after_chars` and `max_result_chars` in `.crit/settings.json` still win when set. Reasoning models (`qwen3`, `deepseek-r1`) work; their `<think>` blocks are removed from the reply before it is read.

### Model on another PC

1. On the PC with the model, start the server on the network: `llama-server ... --host 0.0.0.0 --port 8080`. Allow that port in its firewall only from the developers' PCs.
2. In config.json, set `url` to that PC's address and list its host in `allowed_hosts`, which is how crit is allowed to send code off this PC:

```json
{
  "backend": "local",
  "url": "http://192.168.1.50:8080",
  "model": "qwen2.5-coder-14b",
  "allowed_hosts": ["192.168.1.50"],
  "local": { "num_ctx": 32768 }
}
```

The server's http is not encrypted, and anyone who can reach the port can use the model. An SSH tunnel fixes both without opening the port: start the server with `--host 127.0.0.1` on its PC, run `ssh -N -L 8080:127.0.0.1:8080 you@gpu-box` on yours, and keep `url` at `http://127.0.0.1:8080` with no `allowed_hosts`.

A quick check that the server answers, before using the agent:

```bash
crit ask --config config.local.json --prompt "Reply with exactly one word: PONG."
```

## Minimal file that will start

```json
{
  "backend": "local",
  "url": "http://127.0.0.1:8080"
}
```

Everything else has a default; `model` defaults to the first model the server lists. For CI, set `queue_dir` to an **absolute** path.

## `url`

| | |
| --- | --- |
| Type | string |
| Env | `CRIT_URL` |
| Default | `http://127.0.0.1:8080` |

The model server's base URL. See [Local model](#local-model-backend-local) and [Model on another PC](#model-on-another-pc).

---

## `allowed_hosts`

| | |
| --- | --- |
| Type | list of host names |
| Default | `[]` |

Hosts besides this PC that crit may send the conversation to: a model server on another machine in the LAN. Each also covers its subdomains:

```json
"url": "http://192.168.1.50:8080",
"allowed_hosts": ["192.168.1.50"]
```

`crit config --local-url` adds a server on another PC here. See [security.md](security.md).

## `sandbox`

The default OS sandbox for the agent's commands, for every project: `"workspace-write"` (the default when unset), `"read-only"`, `"full"` (no sandbox), or an object with `mode`, `writable`, `preset`, `env_files`, `ports`, `masked` (more paths to hide), and `unmask` (credential paths to keep readable). A project's own (untracked) `.crit/settings.json` `"sandbox"` overrides it. See [security.md](security.md#the-sandbox) and `crit doctor sandbox`.

## `redact_terms` and `redact_pii`

| | |
| --- | --- |
| Type | list of names / true or false |
| Default | `[]` / `true` |

`redact_terms` lists company, customer, or project names that must not reach the service. Each is sent as `[REDACTED:name]`, in any case, with spaces, hyphens, underscores, and dots between its words interchangeable or left out (`"Acme Corp"` also hides `acme-corp`, `ACME_CORP`, `AcmeCorp`, `acme.corp`), and inside identifiers at a camelCase, `_`, `.`, or `-` step (`AcmeClient`, `com.acme.app`, `ACME_API_URL`), but not inside a longer word (`Acmeville`). Each name needs at least 3 letters or digits and at most 200 characters; duplicates are dropped. `CRIT_REDACT_TERMS` (comma-separated) adds more, for CI. The setup scripts (`--redact-terms` / `-RedactTerms`), and the first-run questions fill this list.

```json
"redact_terms": ["Acme Corp", "Globex"],
"redact_pii": true
```

`redact_pii` (default `true`) also hides personal data: emails, phone numbers, payment cards, IBANs, US SSNs, Aadhaar and PAN numbers, and UK National Insurance numbers. Set `false` to send them as they are. See [security.md](security.md#what-goes-to-the-service).

## `model`

| | |
| --- | --- |
| Type | string |
| Env | `CRIT_MODEL` |
| CLI | `--model` (wins over env and file) |
| Default | `""` (the first model the server lists) |

The model name the server lists at `/v1/models`, for example `qwen2.5-coder-14b` or `gemma3-1b`. Placeholder `YOUR_MODEL_NAME` is rejected.

---

## Timeouts

### `timeout_ms`

| | |
| --- | --- |
| Type | integer > 0 |
| Default | `180000` (3 minutes) |

Budget for one request to the server before a reply starts. Waiting for the reply is not cut off by it while the reply makes progress; see the settings below.

### Waiting for a reply

A streamed reply is waited for as long as chunks keep arriving, not for a fixed time. Each case that ends the wait raises an error, and the agent retries it: first in the same conversation, then in a new conversation that carries a summary of the task (`reply_retries` in `.crit/settings.json`).

| Key | Default | What it does |
| --- | --- | --- |
| `reply_start_ms` | `60000` | After a request, no first chunk for this long: the server is not answering. A large model may need 120 s or more to load. |
| `reply_stall_ms` | `90000` | A reply started, then no chunk for this long: it stalled. |
| `reply_max_ms` | `1200000` | Upper limit for one reply that keeps making progress. The larger of this and `timeout_ms` applies. |

### `job_timeout_seconds`

| | |
| --- | --- |
| Type | number ≥ 0 |
| Default | `0` (auto: `timeout_ms × 2 + 60s`) |

Wall-clock ceiling for one queued job. If a job overruns, the worker marks it failed so a waiting `submit` (and the CI job behind it) stops blocking. It bounds the *waiting*, not the work; the worker reopens the model session afterwards.

When files are staged across turns, the auto ceiling becomes `(staged files + 2) × timeout_ms + 60s` so instruction + ACK + patch turns are not killed at the single-paste 420s default.

---

## Input caps

These protect the model's context from huge patches. Values above the absolute max are clamped (with a warning).

| Key | Default | Absolute max | Meaning |
| --- | --- | --- | --- |
| `max_prompt_chars` | `120000` | `400000` | Cap for **one** paste. If template + HEAD files + patch would exceed this, the worker sends instructions, then files, then the patch as separate turns |
| `max_file_chars` | `32000` | `200000` | Per attached file, after read |
| `max_files` | `80` | `400` | How many changed-file bodies are read from the checkout and sent (inlined or one per turn, after instructions and before the patch) |
| `max_read_bytes` | `16000000` | `64000000` | Bytes read from each path before decode |

Oversized / binary files are truncated or omitted and a short note is added to the prompt. Raise these only if the model's context window can hold that much.

When changed-file bodies plus the patch fit in `max_prompt_chars`, the worker (or local one-shot) still sends **one** paste. When they would not, the same conversation gets a short prime message, then each file one per turn (`ACK` only), then the review template and patch. Each file is pasted as soon as the previous ACK reply is complete. Markdown/RST bodies are skipped (their diffs are already in the patch). Original file bodies are always sent when they exist in the checkout. If a file turn gets no assistant reply, remaining file sends are dropped and the review prompt is still sent. Intermediate replies are discarded; only the last reply is `review.md`.

### `turn_pause_seconds`

| | |
| --- | --- |
| Type | number ≥ 0 |
| Default | `0` |

Pause after an ACK before the next paste in the same job. `0` (default) sends the next file as soon as the model acknowledges. This is not `min_interval_seconds` (that spaces **jobs**).

---

## Queue (worker + `submit`)

Relative `queue_dir` is resolved **next to `config.json`**.

### `queue_dir`

| | |
| --- | --- |
| Type | string |
| Env | `CRIT_QUEUE_DIR` |
| Default | `.critique-queue` beside the config file |

Worker and every GitLab job **must** share this directory. Layout: `inbox/`, `processing/`, `results/<job-id>/`, `worker.lock`, `worker.heartbeat`.

Inbox files are named `{timestamp-ms}-{label}-{serial}.json`. `label` is `group-app-mr42` (GitLab), a CI job id, or `local`. The worker claims the **oldest** inbox files first. Up to `max_parallel_tabs` reviews run at once (default **1**). Each `submit` waits only for the job id it just created; it does not look up reviews by MR.

CI recommendation: `"queue_dir": "/opt/crit/.critique-queue"` (Windows: `C:\\crit\\.critique-queue`).

### `min_interval_seconds`

| | |
| --- | --- |
| Type | number ≥ 0 |
| Default | `30` |

Minimum pause between **starting** sends. With one session this is the gap after a review finishes before the next starts (if the review was shorter than this). With several sessions, starts are staggered so N conversations are not opened in the same second. `0` disables spacing.

### `interval_jitter_seconds`

| | |
| --- | --- |
| Type | number ≥ 0 |
| Default | `5` |

Extra random delay in `[0, jitter]` added to the interval, so traffic is less metronomic.

### `max_parallel_tabs`

| | |
| --- | --- |
| Type | integer 1–8 |
| Env | `CRIT_MAX_PARALLEL_TABS` |
| Default | `1` |

How many reviews the worker may run at once, each in its own conversation with the model server. Set it no higher than the server's parallel slots (`llama-server --parallel`). `3` means up to three MRs in flight; new sends still wait `min_interval_seconds`. Values above 8 are clamped to 8. The name is kept from the web-page backend.

CI recommendation: start at `1`.

### `max_attempts`

| | |
| --- | --- |
| Type | integer 1–20 |
| Default | `3` |

How many times one job may be handed back to the inbox after a recoverable model-server error (the server restarted or went away) before it is failed for good. Without a ceiling, a server that is permanently down would requeue the same job forever while the heartbeat stayed healthy, so every `submit` would burn its full `--wait-timeout`.

A job that runs out of attempts gets a `status.json` with `"gave up after N attempt(s)"`, which is what `queue-status` and `submit` report.

### `result_retention`

| | |
| --- | --- |
| Type | integer > 0 |
| Default | `200` |

How many finished job folders to keep under `results/`. The oldest are removed at worker start and after each job. Each folder holds `job.json`, `status.json`, and the review, so an unbounded queue directory fills the disk on a busy runner.

---

## `gitlab` (object, optional)

Used when reviewing a merge request: crit loads title, ticket IDs, description, commit messages, and changed file/line ranges into the SYSTEM prompt, and `gitlab-post` uses the same instance URL.

| Key | Meaning |
| --- | --- |
| `base_url` | GitLab origin only, e.g. `https://gitlab.example.com`. API root is `{base_url}/api/v4`. Env: `CRIT_GITLAB_URL`. In CI, `CI_SERVER_URL` / `CI_API_V4_URL` also work |

Do **not** put `project_id`, `mr_iid`, or `mr_url` here. Those change per pipeline and are read from GitLab CI (`CI_PROJECT_ID`, `CI_MERGE_REQUEST_IID`, `CI_MERGE_REQUEST_URL`) or from `gitlab-post --project-id` / `--mr-iid` / `--mr-url`.

The merge-request endpoint is:

`{base_url}/api/v4/projects/{project_id}/merge_requests/{mr_iid}`

Posting needs a token: `CRIT_GITLAB_TOKEN` in CI (see [`gitlab-ci.md`](gitlab-ci.md)), or on your own machine the
personal access token you set with `crit config --gitlab-token`.

### `gitlab.token`: the projects crit may use

There is no list of allowed projects to keep. **The token decides:** crit asks GitLab which projects the
token's user is a member of (`/projects?membership=true`, cached for 10 minutes) and uses only those:

- **Reviews and `gitlab-post`** refuse a merge request in any other project.
- **Agent commands:** `git clone`, `fetch`, `pull`, `push`, and `ls-remote` to those projects run even under
  `"egress": "strict"`, which blocks every other network command. A command is let through only when it is one
  plain git command (no `;`, `&&`, pipes, or substitutions). Its remote, after git's own `insteadOf`
  rewriting, must be on the `gitlab.base_url` host and in the token's projects, and it must use no option that
  runs another program (`-c`, `--upload-pack`, `--recurse-submodules`, ...). crit adds its own `-c` settings
  (plain ssh, no credential helper from the repository, no submodule recursion) and, over https, sends the token
  as an `Authorization` header scoped to the GitLab host. Pushes still ask first in every mode but auto.

Scopes: `read_api` and `read_repository` to review and clone; add `api` to post review comments and
`write_repository` to push. Rules for the token:

- It is read only from your own `~/.crit/config.json` (set with `crit config --gitlab-token`), `CRIT_GITLAB_TOKEN`,
  or `GITLAB_TOKEN`, never from a project or a shared config file.
- It is redacted from everything crit sends or logs.
- `crit config` shows only whether it is set.

---

## `jira` (object, optional)

Read-only Jira. Issue keys in a task (`CAR-123`) or in a merge request (title, branch, commits) are read and put
next to the task or the review: summary, status, priority, assignee, labels, links, description, and the last
comments. The agent's `jira` tool reads one issue or a JQL search. crit never changes an issue.

| Key | Meaning |
| --- | --- |
| `base_url` | `https://jira.example.com` (Server/Data Center) or `https://x.atlassian.net` (Cloud). Env: `CRIT_JIRA_URL`. A config file locks it like `gitlab.base_url` |
| `email` | Jira Cloud only: the account email that goes with the API token. Env: `CRIT_JIRA_EMAIL` |
| `token` | your user config only (`crit config --jira-token`), or `CRIT_JIRA_TOKEN` / `JIRA_API_TOKEN`. Server/Data Center: a personal access token, sent as `Bearer`. Cloud: an API token, sent with `email` as Basic |

The Jira host is reachable by crit's Jira client under `"egress": "strict"`, like the GitLab host.

---

## Environment override summary

| Env | Config key |
| --- | --- |
| `CRIT_URL` | `url` |
| `CRIT_MODEL` | `model` |
| `CRIT_QUEUE_DIR` | `queue_dir` |
| `CRIT_MAX_PARALLEL_TABS` | `max_parallel_tabs` |
| `CRIT_GITLAB_URL` | `gitlab.base_url` |
| `CRIT_GITLAB_TOKEN`, `GITLAB_TOKEN` | `gitlab.token` |
| `CRIT_JIRA_URL` | `jira.base_url` |
| `CRIT_JIRA_EMAIL` | `jira.email` |
| `CRIT_JIRA_TOKEN`, `JIRA_API_TOKEN` | `jira.token` |
| `CRIT_REDACT_TERMS` | added to `redact_terms` (comma-separated) |
| `CRIT_API_KEY` | `local.api_key` |
| `CRIT_API_KEY_URL` | another server the API key may be sent to (see `local.api_key`) |

The older `CRITIQUE_*` names (for example `CRITIQUE_CHAT_URL` for `CRIT_URL`) still work.

`--model` overrides env and file. GitLab comment posting uses `CRIT_GITLAB_TOKEN` (not this file); see [`gitlab-ci.md`](gitlab-ci.md).

---

## Suggested CI `config.json`

Adjust `url` and `model` to your server. Keep paths absolute.

```json
{
  "backend": "local",
  "url": "http://192.168.1.50:8080",
  "allowed_hosts": ["192.168.1.50"],
  "model": "",
  "local": { "num_ctx": 32768 },
  "timeout_ms": 180000,
  "reply_start_ms": 120000,
  "max_attempts": 3,
  "result_retention": 200,
  "max_prompt_chars": 60000,
  "max_file_chars": 16000,
  "max_files": 40,
  "max_read_bytes": 16000000,
  "queue_dir": "/opt/crit/.critique-queue",
  "min_interval_seconds": 0,
  "interval_jitter_seconds": 0,
  "turn_pause_seconds": 0,
  "max_parallel_tabs": 1,
  "gitlab": {
    "base_url": "https://gitlab.example.com"
  }
}
```

## Validation the loader enforces

- File exists and is a JSON object.
- If `backend` is set, it must be `local` (or `llama.cpp` / `llama-server` / `lmstudio` / `vllm` / `openai-compatible`). `browser` and its aliases, or a `selectors` object, fail with a message saying how to switch.
- `url` is an http(s) address on this PC (or a host listed in `allowed_hosts`), without a user name or password; `local.api` is `openai` when set; `local.num_ctx` is > 0 when set (leave it out to read it from the server).
- `redact_terms` is a list of strings, each with at least 3 letters or digits and at most 200 characters; `redact_pii` is `true` or `false`.
- Integer/float fields: `timeout_ms`, `result_retention`, and the `max_*` keys must be > 0; interval fields, `turn_pause_seconds`, and `job_timeout_seconds` must be ≥ 0.

A one-shot `crit ask` prompt is the check the loader cannot do: the server answers, the model is loaded, and a real reply comes back. `crit config --check` and `crit doctor model` check the server without a full prompt.
