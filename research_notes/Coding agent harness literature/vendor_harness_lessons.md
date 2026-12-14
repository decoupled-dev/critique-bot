# Vendor and practitioner engineering lessons on coding-agent harnesses and evals

Scope: engineering write-ups from vendors and practitioners on building and evaluating coding-agent harnesses, read for lessons that apply to an open-source CLI (an opencode competitor) that must also run on local ~27-32B open-weight models. Research date: 2026-11-27. Unless marked otherwise, every source below was fetched in this session. Items marked "(not re-fetched)" are cited from well-known URLs whose content I did not re-verify here.

## Q1. Anthropic: minimal scaffolds, tool design, long-running harnesses, evals

### Takeaway
Anthropic's consistent message is to keep the scaffold minimal and spend the effort on the tool interface. In practice that means a prompt, a bash tool and a single-match string-replace edit tool, with descriptions refined by testing. For long-running tasks, keep state outside the context window: a JSON feature list, a progress file, git commits and an init.sh script. Have the agent work on one feature per session and verify end-to-end before marking it done.

### Cited Findings
- **Raising the bar on SWE-bench Verified (2025-01-06).** The scaffold had only a prompt, a Bash tool and an Edit tool (`str_replace_editor`: view/create/str_replace/insert/undo_edit). The model loops until it decides it is done or hits its 200k context. Scores with the same scaffold: Claude 3.5 Sonnet (new) 49%, previous SOTA 45%, old 3.5 Sonnet 33%, Claude 3 Opus 22%. — [Anthropic](https://www.anthropic.com/engineering/swe-bench-sonnet)
  - Edit tool details. Paths are absolute: tools were "error-proofed" after the model broke relative paths once it left the root directory. `str_replace` only applies on exactly one match, and zero or multiple matches return an error so the model can retry. The post says "much more attention should go into designing tool interfaces for models." — [Anthropic](https://www.anthropic.com/engineering/swe-bench-sonnet)
  - Failure modes:
    - The model "thinks" it succeeded because it cannot see the hidden tests.
    - Some fixes were bandaids at the wrong level of abstraction.
    - Some failures were environment or grading bugs.
    - The model could not view images, which hurt Matplotlib tasks.
    - Many successful runs took hundreds of turns and more than 100k tokens. Some runs used up the whole context without submitting. — [Anthropic](https://www.anthropic.com/engineering/swe-bench-sonnet)
- **Writing effective tools for agents, with agents (2025-09-11).** The workflow is prototype, then eval on realistic tasks with verifiable outcomes, then read transcripts and have Claude Code refactor the tools. Metrics tracked: accuracy, runtime per call and per task, number of tool calls, total tokens, tool error rate. Many redundant calls point to pagination or limit problems. Many invalid-parameter errors point to weak descriptions or missing examples. — [Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)
  - Don't just wrap API endpoints. Consolidate workflows instead (e.g. `search_logs` rather than separate list and read tools), because "More tools don't always lead to better outcomes." Namespace tools (`asana_search`), and note that prefix vs suffix naming measurably changes results. — [Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)
  - Return human-meaningful names, not UUIDs; this reduced hallucination. Offer a `response_format` enum (concise/detailed); the concise Slack example used about one-third of the tokens (72 vs 206). Claude Code caps tool responses at **25,000 tokens** by default. Error messages should suggest a fix. Use unambiguous parameter names (`user_id`, not `user`). Hold out a test set so the tools aren't overfit to one eval. — [Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)
- **Effective harnesses for long-running agents (2025-11-26, Justin Young).** Two failure modes: the agent tries "to do too much at once", and it later declares victory prematurely. The fix is split into two roles. — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
  - The initializer session writes `init.sh`, a progress log, the first git commit, and a feature list (more than 200 items in the claude.ai-clone example), with every item marked failing. JSON beat Markdown because the model is less likely to corrupt it. Coding sessions may only flip `passes`, and the prompt says "It is unacceptable to remove or edit tests." — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
  - Each session starts the same way: run pwd, read the git log and progress notes, read the feature list, run `init.sh`, and do a basic end-to-end check before starting new work. Working on one feature at a time "turned out to be critical." Telling the agent to test "as a human user would" with browser automation clearly helped, because unit tests or curl checks alone led to features being marked done too early. — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
  - Open question in the post: whether one generalist agent beats a multi-agent setup with separate QA or testing agents. — [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- **Demystifying evals for AI agents (2026-01-09).** Summarized in Q5 below. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- **Building effective agents (2024-12, not re-fetched).** It distinguishes workflows from agents and recommends the simplest pattern that works. It introduces the "agent-computer interface (ACI)" and poka-yoke tool design (e.g. requiring absolute paths), and says the team spent more time optimizing tools than the overall prompt for SWE-bench. — [Anthropic](https://www.anthropic.com/engineering/building-effective-agents)
- **Claude Code best practices (2025, not re-fetched).** The main practices are a CLAUDE.md memory file, an explore, plan, code, commit workflow, TDD loops, and headless mode for automation. — [Anthropic](https://www.anthropic.com/engineering/claude-code-best-practices)

### Inferences
- The core tool set to copy: bash or shell, read, list or glob, grep (ripgrep), and a single-match str_replace edit that returns a fix-suggesting error on zero or multiple matches, plus a plan/todo tool. Require absolute paths, or normalize paths in the harness.
- A per-tool output cap is essential for local models with 32-64k effective context. 25k tokens (Claude Code) is too large for them, and OpenAI's ~10k head+tail truncation (Q2) is a better default.
- Offer a "long task" mode with feature-list.json, progress.md and git checkpoints. It is cheap to build and helps small models even more, because they lose track sooner.

### Gaps
- I did not re-fetch the Claude Agent SDK posts ("Building agents with the Claude Agent SDK"), "Effective context engineering for AI agents", or the full Claude Code best-practices text, so I have no verified numbers from them.

## Q2. OpenAI: the Codex agent loop, prompting guides, compaction, AGENTS.md

### Takeaway
Codex CLI is a stateless loop over the Responses API. It depends on exact-prefix prompt caching, so the tool list and sandbox message must never change mid-session. It compacts through a server endpoint, merges AGENTS.md files from the repo root down to the working directory, caps tool output at about 10k tokens using head+tail truncation, and treats the exact `apply_patch` tool format as a major performance lever.

### Cited Findings
- **Unrolling the Codex agent loop (2026-01-23, Michael Bolin).** A turn loops sample, tool, append output, resample until the model returns an assistant message instead of a tool call. With `--oss`, Codex defaults to a local endpoint on port 11434 (ollama 0.13.4+ or LM Studio 0.3.39+). — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/)
  - The prompt is built from: instructions; tools (shell, `update_plan`, web search, MCP); a developer message describing the sandbox; optional `developer_instructions` from config.toml; AGENTS.md content, capped at **32 KiB** by default; and an environment message with the cwd and shell. — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/)
  - It does not use `previous_response_id`, so every request is stateless (which also supports Zero Data Retention). Each request resends the full history, and prompt caching makes sampling "linear rather than quadratic." — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/)
  - The cache misses when the tools change mid-conversation, when the model changes, or when the sandbox, approval mode or cwd changes. Codex therefore records such changes by appending messages rather than editing earlier ones. An MCP bug that returned tools in inconsistent order caused cache misses. — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/)
  - Past `auto_compact_limit`, Codex calls `/responses/compact`, which returns a shorter item list that includes an encrypted compaction item. This replaced an older manual `/compact` that produced a text summary. — [OpenAI](https://openai.com/index/unrolling-the-codex-agent-loop/)
- **Codex prompting guide (cookbook, undated; targets gpt-5.3-codex).** — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - Use the exact `apply_patch` implementation, which the guide calls a "major lever." Use a string-typed `shell_command` with a `workdir` parameter and avoid `cd`. Dedicated tools should mirror the underlying CLI's names, arguments and outputs. Name tools precisely ("semantic_search", not "search"). — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - Turn on `parallel_tool_calls`, and order the items as all calls first, then all outputs. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - Cap tool output at **about 10k tokens (bytes/4)**, keep the head and tail, and mark the middle as truncated. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - On autonomy, bias toward action and end each turn with an edit or an explicit blocker. Stop looping when re-reading or re-editing the same files makes no progress. For pre-5.3 models, remove upfront-plan and preamble instructions, because they cause early stopping. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - Persist the `phase` field (commentary or final_answer) on assistant items when sending history back; dropping it causes "significant performance degradation." — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - AGENTS.md files load from `~/.codex` and then from each directory between the repo root and the cwd. Each becomes its own user message, ordered root to leaf, so deeper files override. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
  - To fix overthinking, ask the model itself how to shorten time-to-first-tool-call ("metaprompting"), then validate its suggestions with evals. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)

### Inferences
- With local llama.cpp or vLLM servers, the prefix-cache discipline matters even more: a KV-cache miss on a 27B model means seconds of prefill. Keep the system prompt, tool list order and environment block byte-stable, and append changes at the end instead.
- Support the AGENTS.md hierarchy for interoperability with Codex and other agents. The 32 KiB cap is a sensible default, and it should be smaller for local models.
- Compaction on local models has to be a text summary, since there is no encrypted server item. Cognition's warning (Q3) applies: summarization is hard to get right.
- Edit format depends on the model. OpenAI models want apply_patch (V4A), Claude wants str_replace, and Qwen3-Coder is trained in Qwen Code (a Gemini-CLI fork) with its own tools. Make the edit tool pluggable per model profile (Factory does the same, see Q4).

### Gaps
- I did not fetch the GPT-4.1 or GPT-5 prompting guides, the Codex cloud launch post, or the AGENTS.md spec site, so their specific numbers are unverified here.

## Q3. Cognition, Amp/Thorsten Ball, Cursor: architecture minimalism and context retrieval

### Takeaway
Start with a single-threaded agent. Share full traces rather than handing off messages, and use subagents only for narrow read-only questions that keep the main context clean. A working agent is about 300 lines: the value lies in polishing the tools. For retrieval, semantic search plus grep beats grep alone, and the gain is largest on big repos.

### Cited Findings
- **Don't Build Multi-Agents (Cognition, 2025-06-12, Walden Yan).** Two principles: "Share context, and share full agent traces, not just individual messages," and "actions carry implicit decisions," so parallel agents make conflicting choices. Example: in a Flappy Bird task, the subagents built a Mario-style background and a mismatched bird. Claude Code's subagents only answer narrow questions and don't work in parallel with the main agent; their benefit is keeping investigation out of the main history. For long tasks, compress history with a separate model. Cognition fine-tuned a smaller model for this and calls it hard. Separate "apply models" from 2024 often made wrong edits from ambiguous instructions. — [Cognition](https://cognition.com/blog/dont-build-multi-agents)
- **How to Build an Agent / "The Emperor Has No Clothes" (Amp, 2025-04-15, Thorsten Ball).** About 90 lines for the chat loop, about 190 with read_file and list_files, and "300 lines of code and three tools" with edit_file. "It's an LLM, a loop, and enough tokens." edit_file is a str_replace that rejects identical old and new strings, creates the file if it is missing, and returns "OK". Ball notes that "Claude 3.7 loves replacing strings." — [Amp](https://ampcode.com/how-to-build-an-agent)
- **Cursor semantic search (2025-11-06).** On Cursor Context Bench, semantic search improved answer accuracy by **12.5% on average (6.5% to 23.5% depending on the model)**. In A/B tests, retention of agent-written code rose **0.3% overall and 2.6% on repos with 1,000+ files**, and dissatisfied follow-ups rose **2.2%** without semantic search. The best results came from grep and semantic search together. Caveats: this is a vendor benchmark, with no sample sizes or significance reported. — [Cursor](https://cursor.com/blog/semsearch)

### Inferences
- Default to one agent. Offer a read-only "explore" subagent whose summary returns to the main thread; on a local 27B model this is mostly a way to save context.
- Ship ripgrep first. Add an optional local embedding index for large repos (AOSP-scale), since the measured benefit grows with repo size.

### Gaps
- I did not fetch Cognition's SWE-grep or SWE-1.5 posts, Cursor's Composer or fast-apply posts, Windsurf posts, Augment or Warp SWE-bench posts, the OpenHands blog, Mistral's Devstral posts, or the Kimi K2 posts. I have no verified numbers from those sources.

## Q4. Factory, Terminal-Bench, and harness-vs-model effects

### Takeaway
The harness alone swings Terminal-Bench by double digits with the same model family. Factory's Droid at 58.8% vs Claude Code with Opus at 43.2% shows this. The levers that mattered were short default timeouts, an environment bootstrap shown as shell output, a minimal toolset with simplified schemas, per-model edit formats, and a plan tool whose status stays near the end of the context.

### Cited Findings
- **Factory Droid, Terminal-Bench (2025-09-25).** Results on Terminal-Bench Core v0.1.1 (80 Docker tasks), five runs per model, all runs submitted:
  - Droid + Opus 4.1: 58.8%
  - Droid + GPT-5 (medium): 52.5%
  - Droid + Sonnet 4: 50.5%
  - Claude Code + Opus: 43.2%
  - Codex CLI + GPT-5: 42.8%

  Factory: "Droid with Sonnet outperforms all other agents using Opus." — [Factory](https://factory.com/news/terminal-bench)
  - Design levers:
    - A plan tool where completing one step marks the next in progress, so current status stays near the end of the context.
    - A minimal toolset with simplified input schemas. Lower per-call error rates produced larger gains in end-to-end completion.
    - Model-specific edit formats (FIND_AND_REPLACE vs V4A) and path conventions (relative vs absolute).
    - "Counterintuitively, using short default timeouts led to better average performance." Commands that need longer must request it explicitly.
    - Opt-in background processes, with every spawned process tracked for cleanup.
    - Session bootstrap with languages, git state, environment variables and running processes, presented as shell output, which cut redundant commands.
    - Tool runtimes shown to the model only above a threshold. Ripgrep for search.
    - Three prompt tiers: tool descriptions, system prompt, and system notifications. — [Factory](https://factory.com/news/terminal-bench)
- **Droid 1.0 (late 2026).** Secondary sources only, with conflicting figures: programmatic tool calling where the model writes JS that runs many tools, base prompt cut 37%, 98% of input tokens from cache, 17% fewer tokens than Claude Code, and 65.2% on Terminal-Bench "4" with Opus 5.5. I could not confirm any of this against a Factory primary post. — [FourWeekMBA](https://fourweekmba.com/ai-factory-says-droid-beats-claude-code-using-17-fewer-tokens/); [AlphaSignal](https://alphasignal.ai/news/factory-s-droid-1-0-beats-openai-and-anthropic-agents-while-cutting-costs-51x)

### Inferences
- Copy these directly: short default shell timeouts with an explicit `timeout` argument, background-process registry and cleanup, an environment snapshot injected at session start, and per-model edit and path profiles.
- When you report your own Terminal-Bench numbers, run at least five times and report all runs, as Factory did.

### Gaps
- I did not fetch the tbench.ai leaderboard or the Terminal-Bench 2.0 paper, so I have no current leaderboard ranking.

## Q5. Eval methodology for harnesses

### Takeaway
Start with 20 to 50 tasks taken from real failures. Grade outcomes with code-based graders first and add calibrated LLM judges. Run multiple trials, report pass@k and pass^k, isolate each trial's environment, read transcripts, and audit low scores for grader bugs. Promote saturated capability evals into a regression suite that should sit near 100%.

### Cited Findings
- **Demystifying evals (Anthropic, 2026-01-09).** — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Task set.** "20-50 simple tasks drawn from real failures is a great start." Balance positive and negative cases, so you don't get an agent that searches for everything. Every task needs a reference solution that passes its graders. 0% across many trials usually means the task is broken. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Graders.** Code-based graders are fast, objective and brittle. Model-based graders are flexible but need human calibration, an "Unknown" option, and one judge per dimension. Grade outcomes rather than exact paths, and give partial credit. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Metrics.** pass@k means at least one success in k trials. pass^k means all k trials succeed, e.g. 0.75³ ≈ 42%. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Capability vs regression evals.** Capability evals start low and give the team something to improve. Regression evals should sit near 100%. SWE-bench Verified went from about 40% to over 80% in a year, which shows how evals saturate. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Isolation.** Shared state skews results: in one internal eval, Claude could see git history from earlier trials. — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Grader bugs.** Opus 4.5 scored 42% on CORE-Bench until grader bugs were fixed, after which it scored 95%. One cause was rejecting "96.12" against "96.124991…". — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - **Transcripts.** "Failures should seem fair." — [Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- **Tool-level eval metrics.** Tool calls per task, tokens, runtime and error rate. Use held-out sets. — [Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)
- **Prompt regression testing.** Validate metaprompted prompt changes with evals. — [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide)
- **Multiple runs.** Factory ran five runs per model on Terminal-Bench. — [Factory](https://factory.com/news/terminal-bench)
- **Online metrics.** Cursor uses code retention and dissatisfied follow-ups as online signals, alongside an offline retrieval benchmark. — [Cursor](https://cursor.com/blog/semsearch)

### Inferences
- A concrete plan for the CLI:
  1. Build a 30 to 50 task suite from real sessions, including AAOS/AOSP tasks, each with a hidden verifier script.
  2. Run every task in a fresh container or worktree, with no `.git` history from earlier trials.
  3. Run each task at least three times and report pass@1, pass^3, tokens, wall time, tool error rate, and malformed-tool-call rate.
  4. Gate harness and prompt PRs on the regression subset.

  The malformed-tool-call rate matters especially for local models; see Q6.

### Gaps
- I did not fetch the tau-bench paper itself; the pass^k definition is cited via Anthropic. I found no vendor write-up on statistical significance or confidence intervals for small agent eval sets.

## Q6. Running agents on local and open models

### Takeaway
On harness-agnostic edit benchmarks, open models in the ~30B class lagged badly until 2026: Aider polyglot gives Qwen3-32B 40.0% and Qwen2.5-Coder-32B 16.4%, against GPT-5 at 88%. Qwen3.6-27B (Apr 2026) reports 77.2 on SWE-bench Verified and 59.3 on Terminal-Bench 2.0. The practical failure point is less the model's ability than tool-call parsing at the server layer (XML vs JSON formats, streaming bugs). The harness should therefore validate and repair tool-call arguments and use the officially recommended sampling settings.

### Cited Findings
- **Aider polyglot leaderboard** (current page; percent correct, cost, edit format, percent well-formed edits):

  | Model | Correct | Cost | Format | Well-formed |
  |---|---|---|---|---|
  | gpt-5 (high) | 88.0% | | | |
  | DeepSeek-V3.2-Exp Reasoner | 74.2% | $1.30 | diff | 97.3% |
  | Qwen3-235B-A22B no-think | 59.6% | | diff | |
  | Kimi K2 | 59.1% | | diff | |
  | gpt-oss-120b high | 41.8% | | diff | 79.1% |
  | Qwen3-32B | 40.0% | $0.76 | diff | 83.6% |
  | QwQ-32B | 20.9% | | diff | 67.6% |
  | Qwen2.5-Coder-32B | 16.4% | | whole | 99.6% |
  | Gemma 3 27B | 4.9% | | whole | |

  Devstral and GLM are not listed. — [Aider](https://aider.chat/docs/leaderboards/)
- **Qwen3-Coder (2025-07-22).** Qwen3-Coder-480B-A35B, 256K native context (1M with YaRN), agent RL across 20,000 parallel environments. It ships with the Qwen Code CLI, a fork of Gemini CLI with "an enhanced parser" and a custom function-calling protocol. The blog gives no sampling settings and no SWE-bench number. — [Qwen](https://qwenlm.github.io/blog/qwen3-coder/)
- **Qwen3.6-27B model card (about April 2026).** — [Hugging Face, Qwen](https://huggingface.co/Qwen/Qwen3.6-27B)
  - Recommended sampling (all modes use top_k=20, min_p=0, repetition_penalty=1.0):

    | Mode | temperature | top_p | presence_penalty |
    |---|---|---|---|
    | Thinking, general | 1.0 | 0.95 | 0 |
    | Thinking, precise coding | 0.6 | 0.95 | 0 |
    | Non-thinking | 0.7 | 0.8 | 1.5 |

    — [Hugging Face, Qwen](https://huggingface.co/Qwen/Qwen3.6-27B)
  - 262,144 native context. Static YaRN can hurt short-text quality, so enable it only for long contexts. Recommended output length is 32,768 tokens, or 81,920 for hard coding benchmarks. — [Hugging Face, Qwen](https://huggingface.co/Qwen/Qwen3.6-27B)
  - Serve with `--tool-call-parser qwen3_coder` and `--reasoning-parser qwen3` in vLLM or SGLang. `preserve_thinking=True` in `chat_template_kwargs` keeps earlier-turn reasoning, which "helps agent workflows" and improves KV-cache use. — [Hugging Face, Qwen](https://huggingface.co/Qwen/Qwen3.6-27B)
  - Reported scores: SWE-bench Verified 77.2 (Qwen3.5-27B: 75.0), Terminal-Bench 2.0 59.3 (Qwen3.5-27B: 41.6). These are vendor-reported. — [Hugging Face, Qwen](https://huggingface.co/Qwen/Qwen3.6-27B)
- **llama.cpp issue #19382 (closed 2026-02-20 via #19765).** Qwen3-Coder-Next in opencode produced invalid JSON for the `write` tool: a duplicate `filePath` key, then a JSON parse error, then an endless retry of the same failing call. It reproduced across quants (MXFP4, IQ4, Q8_0, Q3/Q4_K_XL) and temperatures. Root cause: the model sometimes emits duplicate `<parameter=filePath>` tags, and the streaming XML parser overwrote values, which corrupted the streamed deltas. Workarounds were the autoparser branch (PR #18675) or turning off streaming on the client. — [GitHub llama.cpp #19382](https://github.com/ggml-org/llama.cpp/issues/19382)
- **Other parser reports.**
  - Tool calls landing in `reasoning_content` instead of `tool_calls` (Qwen3-Instruct-2507). — [llama.cpp #20809](https://github.com/ggml-org/llama.cpp/issues/20809)
  - Tool calling that degrades as context grows. — [llama.cpp #20164](https://github.com/ggml-org/llama.cpp/issues/20164)
  - Conflicting advice on whether `qwen3_xml` or `qwen3_coder` works with OpenCode. — [NVIDIA forum](https://forums.developer.nvidia.com/t/qwen3-5-tool-calling-finally-fixed-possibly/366451)
  - Similar issues reported for Roo Code and opencode. — [Roo-Code #10541](https://github.com/RooCodeInc/Roo-Code/issues/10541); [opencode #20995](https://github.com/anomalyco/opencode/issues/20995)

  These are search-summary-level findings; I only read #19382 in full.
- **Practitioner reports on Qwen3.6-27B with OpenCode or Pi on llama.cpp.**
  - One community benchmark has Pi at about 49% and OpenCode at about 45%. — [Tom Tunguz](https://tomtunguz.com/local-coding-models/index.md)
  - A guide that serves a Q4_K_M GGUF with `--ctx-size 16384`. — [DEV](https://dev.to/purpledoubled/how-to-run-qwen36-27b-locally-the-dense-27b-that-beats-the-35b-moe-on-coding-172e)
  - NVIDIA's playbook for running OpenCode against a local model. — [NVIDIA](https://build.nvidia.com/playbooks/cli-coding-agent/opencode)

  These are unverified, community-quality sources.

### Inferences
- The harness should parse tool calls defensively:
  - Accept tool calls in `content` or `reasoning_content` as well as in `tool_calls`.
  - Repair duplicate keys and trailing garbage in the JSON arguments.
  - When a repeated call is identical and malformed, stop retrying it and return a fix-suggesting error. The opencode loop in #19382 is the anti-pattern.
  - Offer a non-streaming fallback.
- Ship per-model profiles: sampling defaults from the model card, edit format, a `preserve_thinking` toggle, and a context budget. Practitioners often run 16k to 64k context locally even when the model supports 256k, so compaction thresholds and tool-output caps must scale with the configured context, not the model's maximum.
- Aider data shows that weak models produce malformed diffs: 67.6% well-formed for QwQ-32B and 79% for gpt-oss-120b, against about 99% for "whole" format. A fallback to whole-file writes for small files, triggered after N failed edits, is a cheap way to make weak models more robust.

### Gaps
- I found no reliable controlled study of quantization effects (Q4 vs Q8 vs FP16) on agentic coding success; the reports are anecdotal.
- No Devstral, GLM-4.x or Kimi numbers were verified from primary posts in this session.
- Aider leaderboard dates per entry weren't extracted, and newer 2026 open models (Qwen3.5/3.6) do not appear in the fetched table.
