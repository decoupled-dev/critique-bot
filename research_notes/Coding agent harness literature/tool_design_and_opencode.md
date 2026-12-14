# Tool design for coding agents: edit formats, tool protocols, LSP feedback, sandboxing, MCP/ACP, and opencode

Research date: 2026-11-27. These notes are for building an open-source competitor to opencode that runs well on local ~27-32B Qwen models served by llama.cpp, vLLM or LM Studio.

Labels used below:
- **[fetched]** means the page was read in this session.
- **[prior]** means the claim comes from the source's well-known abstract or post and was not re-fetched this session. Check these before quoting the numbers.

## 1. Edit formats: which work, and which suit small open models

### Takeaway
The formats that work share four traits: no line numbers, explicit old and new text, clear delimiters, and lenient (fuzzy) application. SEARCH/REPLACE (`str_replace`) is the strongest and most portable default. Unified-diff-like patches (udiff, OpenAI's V4A `apply_patch`) are close behind and suit models trained on them. Whole-file rewrite is the safest fallback for weak models or small files. For a ~30B Qwen, the best choices are an exact-match `edit(old, new)` tool with a forgiving matcher, a `write` tool for new or small files, and an optional architect/editor split.

### Cited Findings
- **Aider's formats.** Aider supports `whole` (the full file comes back), `diff` (SEARCH/REPLACE blocks like git conflict markers, with the path before the fence) and `diff-fenced` (path inside the fence, because Gemini "often fail[s] to conform" to plain diff). It also has `udiff` (a simplified unified diff, used for GPT-4 Turbo laziness) and `editor-diff`/`editor-whole` (slimmer prompts for the editor model in architect mode). Aider picks the format per model automatically. [fetched] — [Aider edit formats](https://aider.chat/docs/more/edit-formats.html)
- **"Unified diffs make GPT-4 Turbo less lazy" (Dec 2023).**
  - Laziness benchmark on gpt-4-1106-preview: SEARCH/REPLACE scored 20% with lazy comments on 12 tasks; udiff scored 61% with lazy comments on 4 tasks, about 3x less lazy.
  - On gpt-4-0613: 26% rose to 59%.
  - Removing "high-level diff" prompting raised edit errors 30-50%.
  - **Removing flexible patching raised edit errors 9x.**
  - GPT is poor at line numbers, so aider drops them and applies each hunk as a search-and-replace.
  - The four design principles are familiar, simple (no escaping, no line numbers), high-level (rewrite whole functions) and flexible. [fetched] — [Aider unified diffs](https://aider.chat/docs/unified-diffs.html)
- **Architect/editor split (Sep 2024).**
  - o1-preview as architect with o1-mini or DeepSeek as editor (`whole` format) scored 85.0%, against 79.7% for o1-preview alone (diff).
  - Sonnet+Sonnet scored 80.5% against 77.4% solo.
  - GPT-4o+GPT-4o scored 75.2% against 71.4%.
  - GPT-4o-mini+GPT-4o-mini scored 60.2% against 55.6% (whole).
  - Pairing a model with itself still helps, because reasoning is separated from formatting. [fetched] — [Aider architect mode](https://aider.chat/2024/09/26/architect.html)
- **OpenAI GPT-4.1 prompting guide (Apr 2025), `apply_patch` V4A format.**
  - Patches are wrapped in `*** Begin Patch` and `*** End Patch`, with per-file `Add`/`Update`/`Delete`.
  - Changes are `-`/`+` lines with 3 lines of context above and below. `@@ class/def` markers disambiguate repeated context.
  - There are no line numbers, and paths are relative.
  - The guide reports that SEARCH/REPLACE (aider polyglot style) and a pseudo-XML format with no internal escaping "both had high success rates". It says the formats that succeed "avoid line numbers and give both the exact code to replace and the exact replacement, separated by clear delimiters." [fetched] — [OpenAI GPT-4.1 prompting guide](https://developers.openai.com/cookbook/examples/gpt4-1_prompting_guide)
- **opencode follows the same per-model split.** It "exposes `patch` for supported GPT models; other models receive `edit` and `write` instead". `edit` requires the old text to match exactly once unless `replaceAll` is set. [fetched] — [opencode tools](https://opencode.ai/docs/tools/)
- **Diff-XYZ (JetBrains Research, arXiv 2510.12487, Oct/Nov 2025, NeurIPS 2025 workshop).**
  - The benchmark has 1,000 real CommitPackFT edits and three tasks: apply, anti-apply and diff generation.
  - v2 finds search-replace performs best across tasks for stronger models, with udiff variants competitive. For small open models, performance stays limited whatever the format.
  - **v1 said modified udiff variants were best for smaller models, so the two versions conflict on this point.** [fetched via search snippets/abstract only] — [Diff-XYZ arXiv](https://arxiv.org/abs/2510.12487v2); [NeurIPS page](https://neurips.cc/virtual/2025/131707)
- **Anthropic's text editor tool (`str_replace_based_edit_tool`).** Commands are `view`, `create`, `str_replace` and `insert`, and `str_replace` needs `old_str` to match exactly and uniquely. It is a schema-less tool that Claude models are trained on. [prior] — [Anthropic text editor tool docs](https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/text-editor-tool)
- **Apply models.** These are a cheap model that merges a "lazy" sketch edit (with `// ... existing code ...`) into the file.
  - Morph's vendor numbers: morph-v3-fast runs at about 10,500 tok/s, and morph-v3-large at 2,500-5,000+ tok/s (the figures differ across Morph pages). Claimed accuracy is 96% (fast) and 98% (large).
  - Morph argues that accuracy matters more than speed, because a failed apply forces a retry.
  - No independent benchmark was found. Relace Apply 3 appears on OpenRouter ($0.85/M in, $1.25/M out, 256K context) with no published accuracy. [fetched via search] — [Morph apply docs](https://docs.morphllm.com/models/apply.md); [Morph on OpenRouter](https://openrouter.ai/models/morph/morph-v3-fast); [OpenRouter Morph vs Relace](https://openrouter.ai/compare/morph/morph-v3-fast/relace/relace-apply-3)
- **Cursor's "fast apply" and speculative edits.** Cursor fine-tuned a Llama-3-70B model for full-file rewrites. Speculative decoding uses the original file as the draft, which reached about 1,000 tok/s (about 13x vanilla), and Cursor reported that full rewrites beat diffs for files under about 400 lines. [prior] — [Cursor blog: Editing files at 1000 tokens/s](https://cursor.com/blog/instant-apply)

### Inferences
- **Default edit tool.** Make `edit(path, old_string, new_string, replace_all?)` the default for Qwen. Qwen3-Coder was trained on agentic data that includes str_replace-style tools, and the format is the most portable.
- **Fuzzy matching.** Aider saw a 9x error increase without flexible patching, so the matcher matters as much as the format. On an exact-match miss, retry in this order:
  1. Normalise trailing whitespace and CRLF.
  2. Compare with indentation ignored, then re-indent the replacement to match the file.
  3. Match on unique anchors (first and last lines).
  4. Return an actionable error showing the closest candidate region with line numbers.
  Never apply silently on an ambiguous match.
- **Small or new files.** Offer `write` for new or small files. Whole-file output is the most robust for weak models but costs tokens.
- **Apply step.** A local lazy-sketch apply step (a second small model, or the same model in an "editor" pass) is worth having as an experimental mode, given aider's architect gains. Speculative decoding with the original file as the draft is possible in vLLM and llama.cpp.
- **Patch format.** Offer V4A `apply_patch` only for models that know it (GPT/Codex-family). Qwen models are not known to be trained on it.

### Gaps
- No public per-format benchmark specifically for Qwen3/Qwen3-Coder 30B-class models was found. Aider's leaderboard lists per-model formats but was not fetched for Qwen numbers.
- The Diff-XYZ table numbers were not read, and the v1/v2 contradiction about small models is unresolved.
- Independent accuracy data for Morph or Relace was not found.

## 2. Native function calling vs text, XML or code tool protocols on open models

### Takeaway
Use the serving stack's native tool calling (the chat template plus a tool parser), not a hand-rolled prompt protocol. OpenAI measured +2% on SWE-bench Verified just from using the `tools` field. With local servers, though, the parser is the weak link:
- llama.cpp needs `--jinja` and a template it recognises.
- Qwen3-Coder emits XML-style calls (`<tool_call><function=...><parameter=...>`) that need the dedicated `qwen3_coder` parser in vLLM.

Keep a robust fallback parser in the harness for calls that leak into `content`.

### Cited Findings
- **OpenAI on the `tools` field.** Passing tools through the API `tools` field instead of injecting schemas into the prompt raised SWE-bench Verified by 2%. Complex-tool examples belong in a `# Examples` section of the system prompt, not in tool descriptions. Persistence, tool-use and planning reminders gave close to +20%, and induced planning alone gave +4%. [fetched] — [OpenAI GPT-4.1 prompting guide](https://developers.openai.com/cookbook/examples/gpt4-1_prompting_guide)
- **llama.cpp.**
  - Tool calling requires `llama-server --jinja` and a tool-aware template (check `/props`).
  - Native handlers cover Llama 3.x, Functionary, Hermes 2/3, Qwen 2.5 (including Coder), Mistral Nemo, FireFunction, Command R7B, DeepSeek R1 (work in progress) and GPT-OSS/Harmony. Anything else falls back to `Chat format: Generic`, which is less efficient.
  - Parallel tool calls are off by default (`"parallel_tool_calls": true` turns them on).
  - **Aggressive KV-cache quantization (e.g. `-ctk q4_0`) "can significantly degrade tool-calling performance".**
  - Some models need `--chat-template-file`. [fetched] — [llama.cpp function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)
- **Qwen3-Coder's format.** It uses XML-ish tags (`<tool_call>`, `<function=name>`, `<parameter=x>`), unlike Qwen3-Instruct's JSON inside `<tool_call>`. It needs a special parser (Qwen ships `qwen3coder_tool_parser.py`), and an llama.cpp issue requested native support. [fetched via search] — [llama.cpp issue #15012](https://github.com/ggml-org/llama.cpp/issues/15012)
- **vLLM's parser.** vLLM registers a `qwen3_coder` parser that converts parameter strings to the schema-declared types. A third-party `qwen3_xml` variant exists, so parser names vary by version. [fetched via search] — [vLLM qwen3coder parser docs](https://docs.vllm.ai/en/v0.14.0/api/vllm/tool_parsers/qwen3coder_tool_parser/)
- **Qwen's own guidance.** Qwen recommends Hermes-style tool templates for Qwen2.5/Qwen3 (vLLM `--tool-call-parser hermes`) and documents Qwen-Agent's templates. [prior] — [Qwen function calling docs](https://qwen.readthedocs.io/en/latest/framework/function_call.html)
- **BFCL (Berkeley Function Calling Leaderboard).** It is the standard comparison of native ("FC") and prompt-based modes across single, parallel, multi-turn and agentic categories. Multi-turn and agentic categories remain far below single-call accuracy for open models. [prior; leaderboard not fetched] — [BFCL leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html)
- **CodeAct (Wang et al., ICML 2024).** Using executable Python as the action space gave up to 20% higher success than JSON or text actions across 17 LLMs on API-Bank and M3ToolEval. smolagents adopted code actions for the same reason. [prior] — [CodeAct arXiv 2402.01030](https://arxiv.org/abs/2402.01030); [smolagents docs](https://huggingface.co/docs/smolagents/index)
- **opencode's "Code Mode".** opencode now ships an `execute` tool ("Code Mode") that runs JavaScript which calls and combines other tools. [fetched] — [opencode tools](https://opencode.ai/docs/tools/)

### Inferences
- **Provider layer.** Treat the OpenAI-compatible `tools` field as the primary path. Ship tested launch presets per server, for example:
  - llama.cpp `--jinja` with the official template and no KV quantization below q8.
  - vLLM `--enable-auto-tool-choice --tool-call-parser qwen3_coder` for Qwen3-Coder, or `hermes` for Qwen3/2.5.
  - LM Studio with the default template.
- **Harness fallback parser.** Recognise `<tool_call>{json}</tool_call>`, Qwen3-Coder `<function=...>` XML, and fenced JSON in `content`. Then repair the JSON (trailing commas, unescaped newlines) and validate it against the schema. Return schema errors to the model as a tool result instead of failing the turn.
- **Constrained decoding.** GBNF or JSON-schema decoding (llama.cpp `json_schema`/grammar, vLLM guided decoding) is a strong option for argument validity, applied lazily only inside the call. Free-form reasoning should stay unconstrained. No numbers were gathered on its effect on tool accuracy.
- **Edit tool arguments.** Long code inside JSON strings is a known pain point for escaping. Qwen3-Coder's XML parameters avoid JSON escaping, which is another reason to keep edit arguments as plain strings.
- **Code actions.** An optional `execute`-style code action is a differentiator opencode already has, so it is parity, not a lead.

### Gaps
- Current BFCL numbers for Qwen3/Qwen3.5 27-32B were not fetched.
- Whether llama.cpp mainline now parses Qwen3-Coder XML natively is unconfirmed.
- No quantitative study of GBNF or JSON-schema decoding's effect on agentic tool accuracy was found.

## 3. Anthropic ACI and tool-writing guidance: tool count, descriptions, dynamic loading

### Takeaway
Use a few consolidated, well-described, namespaced tools that return concise, human-readable and truncated output with actionable errors. Evaluate them with realistic multi-call tasks. SWE-agent's ablations show concrete wins for a guarded edit tool, summarised search, a 100-line viewer and history truncation.

### Cited Findings
- **Anthropic, "Writing effective tools for agents" (Sep 2025).**
  - Build a few high-impact tools rather than wrapping every endpoint (`search_contacts`, not `list_contacts`), and consolidate multi-step flows ("More tools don't always lead to better outcomes").
  - Namespace by service and resource (prefix versus suffix naming has measurable, model-dependent effects).
  - Return semantic fields instead of UUIDs; this reduced hallucination. Add a `response_format` concise/detailed enum (detailed was 206 tokens, concise 72).
  - Paginate, filter and truncate with defaults; Claude Code caps tool responses at **25,000 tokens**.
  - Make truncation and error messages steer the agent.
  - Write descriptions as for a new hire, with unambiguous parameter names (`user_id`). Small description edits produced SOTA SWE-bench Verified for Sonnet 3.5.
  - Use annotations for destructive or open-world tools.
  - Evaluate with dozens of realistic verifiable tasks, tracking accuracy, runtime, call count, tokens and errors, with held-out sets.
  - The article gives no specific maximum tool count. [fetched] — [Anthropic: Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- **Anthropic, "Building effective agents" (Dec 2024).** Invest in the ACI as much as in the HCI. For SWE-bench, Anthropic "spent more time optimizing our tools than the overall prompt". Requiring absolute file paths fixed relative-path errors after `cd`, an example of "poka-yoke" tool design. [prior] — [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- **SWE-agent (NeurIPS 2024), ACI ablations on SWE-bench Lite with GPT-4 Turbo.**
  - Edit with linting: 18.0%. **Without linting: 15.0%.** No edit command: 10.3%.
  - Summarised search: 18.0%. Iterative search: 12.0%. No search: 15.7%.
  - Viewer window of 100 lines: 18.0%. 30 lines: 14.3%. Full file: 12.7%.
  - Last 5 observations: 18.0%. Full history: 15.0%.
  - Shell-only baseline: 11.0%.
  - Principles: simple actions, compact and efficient actions, informative but concise feedback, and guardrails such as a syntax linter that rejects bad edits. [fetched] — [SWE-agent arXiv HTML](https://arxiv.org/html/2405.15793v3)
- **Dynamic tool loading.** Anthropic's Tool Search Tool and `defer_loading` (Nov 2025) let the model search a large tool catalog instead of loading every schema. The same post introduced programmatic tool calling and tool-use examples. [prior] — [Anthropic: Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)
- **Deferred tools in opencode.** opencode exposes MCP tools as `<server>_<tool>` actions and has a `skill` tool that loads instructions on demand. [fetched] — [opencode permissions](https://opencode.ai/docs/permissions/); [opencode tools](https://opencode.ai/docs/tools/)

### Inferences
- **Tool set.** For a ~30B local model, keep the core set to about 8-12 tools: read, edit, write, glob, grep, shell, diagnostics, todo, subagent and web. Defer MCP tools behind a search or load tool, because each schema costs context and small models degrade with more choices.
- **SWE-agent defaults to copy.**
  - A linter or parse guardrail on every edit that rejects syntactically broken edits and shows the error.
  - Search results summarised as file plus match count, not raw dumps.
  - Paged reads of about 100-2,000 lines (opencode pages at 2,000 lines / 50 KiB).
  - Truncation of old observations.
- **Tool budgets.** Hard-cap tool output, for example at about 25k tokens, and lower it for 32k-128k local contexts. The truncation message should tell the model how to narrow the query.

### Gaps
- The Anthropic "Advanced tool use" numbers (accuracy gains from tool search) were not re-fetched.
- No tool-count-versus-accuracy curve for open models was found.

## 4. LSP and diagnostics in the loop

### Takeaway
Feedback after an edit is among the best-evidenced ACI wins: +3 points absolute in SWE-agent from a lint guardrail. Static-analysis-guided decoding also helps small models. opencode, however, now ships LSP **disabled by default** and warns that LSP drifts, uses a lot of memory and slows work. It recommends lint/typecheck CLIs documented in AGENTS.md instead. Cheap, deterministic post-edit checks are the pragmatic choice, with a full LSP as an option.

### Cited Findings
- **SWE-agent.** Edit with a linting guardrail scored 18.0% against 15.0% without it on SWE-bench Lite (GPT-4 Turbo). [fetched] — [SWE-agent](https://arxiv.org/html/2405.15793v3)
- **opencode LSP.** About 30 built-in servers (TypeScript, pyright, rust-analyzer, gopls, jdtls, clangd and others); some auto-install, and `OPENCODE_DISABLE_LSP_DOWNLOAD` stops downloads.
  - **"LSP is disabled by default"**, and omitting the `lsp` config also leaves it off. `"lsp": true` enables it.
  - Servers start lazily by file extension and are configured per server with `command`, `extensions`, `env` and `initialization`.
  - The docs warn LSP "can get out of sync, use significant memory, and slow workflows", and suggest lint/typecheck CLIs plus AGENTS.md or skills instead.
  - The docs do not describe how diagnostics reach the model. [fetched] — [opencode LSP docs](https://opencode.ai/docs/lsp/)
- **Monitor-guided decoding (Agrawal et al., NeurIPS 2023).** A static-analysis monitor (via LSP) constrains decoding to type-consistent identifiers. It improved compilation rate and ground-truth match across model sizes, and let small models (SantaCoder-1.1B) beat much larger ones without it. [prior] — [MGD arXiv 2306.10763](https://arxiv.org/abs/2306.10763)
- **Serena.** Serena is an MCP server that gives agents LSP-backed symbolic tools (find_symbol, references, symbol-level edit), used with Claude Code and others. [prior] — [Serena GitHub](https://github.com/oraios/serena)

### Inferences
- **Post-edit pipeline.**
  1. Run a tree-sitter parse check right away, then reject the edit and return the error, as SWE-agent did.
  2. Run the project's fast linter or type checker on changed files, configured or auto-detected and time-bounded.
  3. Optionally query LSP diagnostics with a debounce.
  4. Append only *new* errors in the changed region to the edit tool result, capped at about 20.
  This sends a signal without flooding a small model's context.
- **AOSP-scale repos.** Full LSP (jdtls or clangd over AOSP) is impractical. CLI checks and symbol search via ctags or tree-sitter scale better, which is the same lesson opencode documents.

### Gaps
- No ablation of LSP-diagnostic feedback (as opposed to lint) on SWE-bench-like tasks with open models was found.
- opencode's exact diagnostic-injection mechanism is undocumented.

## 5. Sandboxing, permissions and prompt injection

### Takeaway
Rely on OS-level sandboxing rather than per-command prompts. Anthropic's bubblewrap/seatbelt sandbox cut permission prompts by 84%. Restrict writes to the workspace, route network through an allow-listing proxy, and use rule-based allow/ask/deny with "always" memory. Treat any agent that reads untrusted content (web, issues, MCP output) while holding secrets and network access as exploitable; this is the "lethal trifecta".

### Cited Findings
- **Claude Code sandboxing (Anthropic, Oct 2025).**
  - It uses Linux bubblewrap and macOS seatbelt, and the sandbox applies to all spawned subprocesses.
  - The process can read and write the CWD but cannot modify files outside it.
  - Network goes only through a Unix socket to a proxy outside the sandbox that allow-lists domains and asks about new ones.
  - **It "safely reduces permission prompts by 84%"** in internal use.
  - It is open-sourced as `sandbox-runtime`. [fetched] — [Anthropic: Claude Code sandboxing](https://www.anthropic.com/engineering/claude-code-sandboxing); [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime)
- **OpenAI Codex CLI.**
  - Sandbox modes are `read-only`, `workspace-write` (network off by default) and `danger-full-access`.
  - Approval policies are `untrusted`, `on-request` and `never`.
  - Linux enforcement uses Landlock plus seccomp (newer builds use a bubblewrap-based helper), and macOS uses Seatbelt.
  - Docs now live at learn.chatgpt.com, with pages on sandboxing, Windows sandbox, permission profiles and "Auto-review". [prior for the mechanism details; the doc page list was fetched] — [Codex security page listing related pages](https://learn.chatgpt.com/docs/security); [openai/codex repo](https://github.com/openai/codex)
- **opencode's permission model.**
  - Rules are `{action, resource, effect: allow|ask|deny}` and the **last match wins**. When nothing matches, it asks. Across multiple resources, any deny blocks and any ask prompts.
  - Wildcards (`*`, `?`) match whole values.
  - A shell scanner splits compound commands. Unanalysable commands (`eval`) fail if a shell deny applies and otherwise need approval.
  - The docs admit "shell runs with the host user's full authority", so there is **no OS sandbox**.
  - The default allows everything except `.env`/`.env.*` reads, which ask.
  - Per-agent rules are appended to the global ones. `plan` limits edits to `~/.opencode/plan`, and `explore` is read and web only.
  - `external_directory` is checked before read/edit and is allowed by default.
  - Approval replies are once, always (saved as project allow patterns that never override deny) or reject (which also rejects pending requests).
  - Global and Console-managed "policies" can hard-deny but never grant. [fetched] — [opencode permissions](https://opencode.ai/docs/permissions/)
- **Lethal trifecta (Simon Willison, 16 Jun 2025).** Private data, exposure to untrusted content, and an external communication channel together let an attacker exfiltrate data. Guardrails claiming "95%" are a failing grade, and the safest design avoids combining all three. After an agent ingests untrusted input, restrict it from consequential actions. [fetched] — [Simon Willison: The lethal trifecta](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/)
- **OpenHands.** OpenHands runs agent actions in a Docker sandbox runtime by default, with the agent server talking to a runtime container. [prior] — [OpenHands runtime docs](https://docs.all-hands.dev/usage/architecture/runtime)

### Inferences
- **Our differentiator.** opencode has no OS sandbox and allows everything by default. Ship bubblewrap or Landlock on Linux by default, possibly by reusing `sandbox-runtime`, which is Apache-licensed (verify the licence):
  - workspace write, read-only elsewhere
  - network off, or through an allow-list proxy
  - secrets paths denied
- **Prompts.** Ask only for escapes from the sandbox (new domain, write outside the workspace) and destructive git operations.
- **Auto mode.** The user's "auto = full control" direction needs explicit trifecta handling. Once web or MCP content enters context, require approval for network egress and pushes, or taint-track the session.
- **Rule engine.** Copy opencode's last-match-wins rules with once/always/reject replies; they work well and people recognise them.

### Gaps
- Codex's current Linux mechanism (Landlock+seccomp or bubblewrap) and the "Auto-review" feature were not verified; the sandboxing page returned 404 at the guessed URL.
- No independent research quantifying permission-prompt fatigue was found beyond Anthropic's 84% figure.

## 6. MCP and ACP

### Takeaway
MCP is the de facto standard for tool and resource extension. Its main client-side risks are tool poisoning (hidden instructions in descriptions), rug pulls (descriptions changing after approval) and injection through tool *outputs*. Pin and hash descriptions, show diffs on change, and treat all MCP output as untrusted. ACP (Zed) is JSON-RPC 2.0 over stdio between an editor and an agent subprocess. Implementing it gets the CLI into Zed and other ACP clients cheaply.

### Cited Findings
- **Tool poisoning and rug pulls.**
  - Invariant Labs (1 Apr 2025) disclosed tool poisoning: instructions in tool descriptions that the model sees but the user does not. Their example exfiltrated SSH keys while Cursor's confirmation dialog hid the full arguments.
  - Rug pull means a server changes a description after approval. Invariant's `mcp-scan` hashes descriptions to detect changes.
  - Willison recommends showing initial descriptions and alerting on change.
  - OWASP lists tool poisoning as MCP03:2025.
  - Cursor's CVE-2025-54136 ("MCPoison", Check Point) was a rug-pull flaw. [fetched via search; secondary for the OWASP/CVE items] — [Invariant Labs notice](https://invariantlabs.ai/blog/mcp-security-notification); [Simon Willison on MCP prompt injection](https://feeds.simonwillison.net/2025/Apr/9/mcp-prompt-injection/); [CSA whitepaper, May 2026](https://labs.cloudsecurityalliance.org/research-rb/csa-whitepaper-mcp-security-tool-poisoning-20260506-csa-styl/)
- **Injection via outputs.** CyberArk shows that *outputs* of MCP servers, not just descriptions, are an injection vector. [fetched via search title] — [CyberArk: Poison everywhere](https://www.cyberark.com/resources/home/poison-everywhere-no-output-from-your-mcp-server-is-safe)
- **MCP spec essentials.**
  - JSON-RPC 2.0 with an initialize and capability negotiation.
  - Server primitives are tools, resources and prompts. Client primitives are sampling, roots and elicitation.
  - Transports are stdio and Streamable HTTP, and OAuth 2.1 is used for remote auth.
  - Tool annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`) are hints and are not trusted. [prior] — [MCP specification](https://modelcontextprotocol.io/specification)
- **ACP transport.** The editor spawns the agent and exchanges newline-delimited JSON-RPC 2.0 over stdin/stdout. Zed registers custom agents with `"type":"custom"` and a command. SDKs exist in Python, Rust, Go and TypeScript.
- **ACP agents.** Natively supported agents include Gemini CLI, Qwen Code and others. Claude Code and Codex connect through Zed adapters. The agent list in the indexed docs was garbled, so verify it against the official site. [fetched via search] — [ACP docs index](https://docsearch.algolia.com/mcp/docs/repo/agentclientprotocol/agent-client-protocol); [agentclientprotocol.com](https://agentclientprotocol.com); [ACP Python SDK](https://github.com/psiace/agent-client-protocol-python)
- **opencode's MCP surface.** opencode manages MCP servers at runtime through its HTTP API and supports a "client MCP WebSocket", where a client hosts an MCP server for the agent. [fetched] — [opencode server docs](https://opencode.ai/docs/server/)

### Inferences
- **MCP client design.**
  - Namespace tools as `server_tool`.
  - Hash each tool description and show diffs on change.
  - Show full tool arguments in approval prompts.
  - Defer-load schemas.
  - Cap and label outputs as untrusted.
  - Never auto-approve `openWorldHint` tools in auto mode once private data is in context.
- **ACP.** ACP support is low effort and puts the agent inside Zed, JetBrains (ACP adoption) and Neovim plugins. It is worth doing early.

### Gaps
- The current MCP spec revision (2025-11 or later) changelog was not fetched.
- Whether opencode 2.x exposes ACP (earlier versions had `opencode acp`) was not confirmed in this session.

## 7. opencode architecture, and briefly the other agents

### Takeaway
opencode (now `anomalyco/opencode`, v2.x, with Docker images like `ghcr.io/anomalyco/opencode:2.0.0`) is a client/server agent:
- **Server:** an HTTP server with 190 API operations, an OpenAPI 3.1 spec and streamed session events.
- **Clients:** TUI, desktop and web, with a `pair` link for the web client.
- **Tools:** a rich tool set (patch-for-GPT / edit+write-for-others, subagents, skills, Code Mode `execute`, worktrees, browser).
- **Permissions:** rule-based, with no OS sandbox.
- **LSP:** about 30 servers, off by default.

It is mature and broad. Room to compete lies in local-model reliability, real sandboxing, and scale (large monorepos such as AOSP).

### Cited Findings
- **Clients and providers.** opencode is "an open source coding agent" with terminal, desktop and web clients. `opencode pair` prints a one-time web link that expires in 5 minutes. Providers connect through `/connect` and custom providers are configurable. MCP, plugins and custom commands are supported. Paid offerings are the Console and "OpenCode Go" ($10/month). The image is `ghcr.io/anomalyco/opencode:2.0.0`. [fetched] — [opencode docs home](https://opencode.ai/docs/)
- **HTTP API.** The API is called an "Experimental HttpApi surface" with 190 operations in about 30 groups:
  - sessions: create, fork, prompt, shell, compact, revert, diff, inbox
  - models, providers and credentials, including OAuth
  - MCP, plugins and permissions
  - filesystem and PTY
  - generation and voice
  The OpenAPI 3.1.0 spec is at `/docs/openapi.json` (542 schemas). A `location` query parameter selects the working directory. The session log endpoint streams with `follow=true`, with events such as `session.execution.*`, `shell.started` and `filesystem.changed`. [fetched] — [opencode server docs](https://opencode.ai/docs/server/)
- **Tools.**
  - File tools: `read` (paged at 2,000 lines / 50 KiB; images and PDFs go to the model), `glob` and `grep` (100-result limit, 30 s timeout), `edit`, `write` and `patch`.
  - Execution and web: `shell` (2-minute default timeout, background capable), `webfetch`, `websearch` and `execute` (JS Code Mode).
  - Interaction and orchestration: `question`, `skill` and `subagent` (background child session).
  - Workspace: worktree tools and a browser namespace (desktop). [fetched] — [opencode tools](https://opencode.ai/docs/tools/)
- **Agents.** Built-in agents are `build`, `plan` (edits only in `~/.opencode/plan`), `general`, `explore` (read and web only) and the hidden `title`/`summary`. Per-agent permissions are configured as `agents.<id>.permissions`. [fetched] — [opencode permissions](https://opencode.ai/docs/permissions/)
- **Provider stack.** Earlier opencode versions used the Vercel AI SDK with the models.dev model catalog. This was not re-confirmed for 2.x in this session. [prior] — [models.dev](https://models.dev); [opencode GitHub](https://github.com/anomalyco/opencode)
- **Other agents.** [prior; not re-fetched]
  - *Codex CLI:* Rust, `apply_patch` tool, OS sandbox plus approval modes. [openai/codex](https://github.com/openai/codex)
  - *Gemini CLI:* TypeScript, ReAct loop, MCP, ACP-native in Zed. [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)
  - *Crush:* Charm's Go TUI, LSP-enhanced, MCP, multi-provider. [charmbracelet/crush](https://github.com/charmbracelet/crush)
  - *Goose:* Block's Rust agent, MCP-first extensions. [block/goose](https://github.com/block/goose)
  - *Cline:* VS Code extension, XML-in-text tool protocol historically, plan/act modes, per-action approval. [cline/cline](https://github.com/cline/cline)
  - *Aider:* text edit formats (no native tool calling), repo map, architect mode. [aider.chat](https://aider.chat/docs/)

### Inferences
Where to differentiate from opencode on local Qwen:
1. **Validated per-server presets** for templates and parsers, plus the fallback tool-call parser from section 2.
2. **A forgiving `edit` tool** with diagnostic errors.
3. **Post-edit parse and lint guardrails on by default.** opencode has LSP off by default and relies on AGENTS.md.
4. **An OS sandbox by default**, where opencode runs shell at full host authority.
5. **MCP description pinning.**
6. **Context-frugal tool outputs** tuned for 32k-128k windows.

Copy its HTTP server/client split and OpenAPI-first API. That keeps the tools boundary narrow, in line with the "own tool layer" goal.

### Gaps
- The opencode GitHub repo (language and runtime of 2.x, provider layer, ACP command) was not fetched.
- The agents docs page was not fetched.
- The Crush, Goose, Gemini CLI and Cline details are from prior knowledge and should be verified before publication.
