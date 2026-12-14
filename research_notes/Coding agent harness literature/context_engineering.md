# Context Engineering for Long-Horizon Coding Agents

Scope: repo maps and code retrieval, context rot, compaction and summarization, memory files, and prompt caching. The aim is lessons for an open-source coding-agent CLI that runs on local ~27-32B open-weight models with 32k-128k context and targets very large repos (AOSP-scale). Research date: 2026-11-27. Sources are dated where known. A few items marked "(not re-fetched)" are well-known papers cited from their arXiv IDs without re-reading them in this session.

## 1. Repo maps and code retrieval: structural maps, graph indexes, agentic search vs embedding RAG

### Takeaway
The strongest production evidence favors **agentic search (grep/glob/read) as the default**, with a **small, ranked structural map** (Aider-style) for orientation. Graph indexes (RepoGraph, LocAgent) give measurable localization gains, especially for weaker or open models. Embedding search helps mainly on large repos (Cursor reports +12.5% accuracy, larger gains at 1,000+ files), so it should be added on top of grep, never used instead of it. For AOSP scale, a cheap symbol/graph index is close to mandatory, because raw grep over hundreds of GB is slow and floods the context.

### Cited Findings
**Aider repo map**
- Aider sends a "repo map" with each request: a list of files plus key symbols, with "the critical lines of code for each definition" (class, method and function signatures). — [Aider docs: Repository map](https://aider.chat/docs/repomap.html)
- The map is ranked with "a graph ranking algorithm, computed on a graph where each source file is a node and edges connect files which have dependencies." Only the most-referenced identifiers are shown. — [Aider docs](https://aider.chat/docs/repomap.html)
- Token budget: `--map-tokens` defaults to **1k tokens**. The map "can grow well beyond" that when no files have been added to the chat, because aider then needs to understand the whole repo. — [Aider docs](https://aider.chat/docs/repomap.html)
- Since Oct 2023 the map has been built with tree-sitter (via py-tree-sitter-languages) instead of ctags. Tree-sitter's ASTs give definitions and references and carry full signatures, and no separate universal-ctags install is needed. Aider ships modified `tags.scm` queries per language. — [Aider blog, "Building a better repository map with tree sitter" (2023-10-22)](https://aider.chat/2023/10/22/repomap.html)
- (Implementation detail commonly attributed to aider's `repomap.py`: PageRank via networkx, personalized toward files and identifiers mentioned in the chat. The pages I fetched do not name PageRank, so verify this in the source code before citing it.)

**Graph-based indexing papers**
- **RepoGraph** (ICLR 2025): a plug-in that builds a line-level graph of the repo by parsing code lines. Plugging it into four systems (including Agentless, AutoCodeRover and SWE-agent) "substantially boosted the performance of all systems" on SWE-bench and set a new open-source SOTA at the time. It also transfers to CrossCodeEval. — [arXiv 2410.14684](https://arxiv.org/abs/2410.14684); [ICLR slides](https://www.iclr.cc/media/iclr-2025/Slides/28957.pdf)
- **CodexGraph** (Aug 2024): static analysis extracts a code graph into a graph database with a task-agnostic node/edge schema. The agent writes graph-query-language queries to locate code. Evaluated on CrossCodeEval, SWE-bench and EvoCodeBench. — [arXiv 2408.03910](https://arxiv.org/abs/2408.03910)
- **LocAgent** (ACL 2025): builds a directed heterogeneous graph of files, classes and functions, with import, invoke and contain edges. Indexing takes "only seconds per repository" with minimal storage. Multi-hop traversal finds code that the issue text never names. A fine-tuned **Qwen2.5-Coder-Instruct-32B** matches SOTA proprietary models on localization at about **86% lower cost**, and Pass@10 issue resolution improves by **12%**. Introduces Loc-Bench (560 samples) because SWE-bench has contamination risk and is mostly bug fixes. — [arXiv 2503.09089](https://arxiv.org/abs/2503.09089)
- On an independent code and non-code localization benchmark, LocAgent with Claude 3.5 was the best overall: 35.2% Acc@5 at file level and about 20% at class and function level. That is still low in absolute terms. — [arXiv 2509.25242](https://arxiv.org/pdf/2509.25242)
- **RepoCoder** (2023): iterative retrieve-then-generate for repo-level completion, using the model's draft as the next retrieval query. It beat in-file baselines by more than 10% (not re-fetched). — [arXiv 2303.12570](https://arxiv.org/abs/2303.12570)

**Agentic search vs RAG: what the tool makers say**
- **Claude Code**: Boris Cherny (creator of Claude Code) said early versions used RAG with a local vector DB (Voyage embeddings), but agentic search ("really just glob and grep") worked better. The team tried local vector DBs and recursive model-based indexing, and the downsides included stale indexes and permission complexity. These quotes come from secondary summaries of Latent Space (May 2025) and Pragmatic Engineer interviews. — [Pragmatic Engineer](https://newsletter.pragmaticengineer.com/p/building-claude-code-with-boris-cherny?open=false); [Latent Space Cline/agents coverage](https://latent.space/p/cline)
- Anthropic describes Claude Code's approach as a **hybrid**: "CLAUDE.md files are naively dropped into context up front," while glob and grep fetch files just in time. The agent keeps "lightweight identifiers (file paths, stored queries, web links)" and loads content at runtime. The trade-off is that this is slower and needs good tool guidance. — [Anthropic, "Effective context engineering for AI agents" (2025-09-29)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **Cline** deliberately does not index codebases. It argues that indexing hurts code quality, security and reliability: embeddings go stale, and they are a "secondary representation of your most valuable IP." Cline reads files with ripgrep and tree-sitter on demand. — [Cline blog](https://cline.bot/blog/why-cline-doesnt-index-your-codebase-and-why-thats-a-good-thing); [Nik Pash, "Why I no longer recommend RAG for autonomous coding agents"](https://pashpashpash.substack.com/p/why-i-no-longer-recommend-rag-for)
- **Cursor** (2025-11-06), from A/B tests: semantic search improved Q&A accuracy by **12.5% on average** over grep alone, with a range of **6.5% to 23.5%** depending on the model. Code retention rose 0.3% overall and **2.6% on codebases with 1,000+ files**. Without semantic search, dissatisfied follow-up requests rose 2.2%. Conclusion: **grep plus semantic search together** is best. — [Cursor, "Improving agent with semantic search"](https://cursor.com/blog/semsearch)
- Critics of grep-only note that it burns more tokens and adds latency, and that it misses conceptual queries (asking about "rate limiting" won't find code named `throttleMiddleware`). A turbopuffer benchmark found that semantic search made Claude Code's context discovery more selective, but the recall gain depended on the task. — [ai.engineer talk listing](https://ai.engineer/talks/zKk7sDMGDEQ-benchmarking-semantic-code-retrieval-on-claude); [jxnl.co (2025-09-11)](https://jxnl.co/writing/2025/09/11/why-i-stopped-using-rag-for-coding-agents-and-you-should-too/)

### Inferences
- **What a harness should copy:**
  - Make grep/glob/read the primary tools, with output caps and pagination.
  - Add an Aider-style tree-sitter tag map: defs and refs, a file graph, and PageRank personalized to the files in context. Give it a hard budget of about 1-2k tokens at 32k context, scaling with the window.
  - Offer an optional **graph-query tool** (LocAgent/RepoGraph-style: "who calls X", "where is X defined", "what imports Y") built from the same tree-sitter tags. This gives multi-hop navigation without embeddings.
  - Treat embeddings as an optional add-on for large repos, refreshed on each file change.
- For **AOSP (~hundreds of GB, many languages)**:
  - Never build a whole-tree map. Scope maps per subproject (by repo manifest or `Android.bp` module).
  - Prefer prebuilt indexes over live parsing: `ripgrep` with ignore files, `ctags`/tree-sitter per module, or AOSP's own code search/Soong module graph.
  - Return file paths and line numbers first and content on demand, which is Anthropic's "lightweight identifiers" pattern.
- LocAgent's Qwen-32B result suggests that structured graph tools help mid-size open models more than they help frontier models. Weaker models need more scaffolding to localize.

### Gaps
- No primary source from **Sourcegraph/Amp** on its search-vs-embeddings position was found in this session. Sourcegraph historically argued for code-search plus graph over pure embeddings, but that is unverified here.
- I did not get exact SWE-bench numbers for RepoGraph or CodexGraph.
- I did not verify PageRank/networkx or binary-search budget fitting in Aider from an official page; they are in the source code, which I did not check.
- No AOSP-scale benchmark of any of these methods exists that I found.

## 2. Context rot and effective vs advertised context (especially for Qwen-class open models)

### Takeaway
Every model tested degrades as input grows, even on trivial tasks. Effective context is usually a fraction of the advertised window: RULER puts Qwen2-72B's at 32K of a claimed 128K, and NoLiMa finds 10 of 12 models at half their short-context performance by 32K. Qwen3 dense models are **natively 32K, with 128K only via YaRN**. A local 27-32B agent should therefore treat roughly **16-32K of live working context as the comfortable zone**, even if the server allows 128K.

### Cited Findings
- **Chroma "Context Rot"** (2025-07-14; Hong, Troynikov, Huber): tested 18 models, including **Qwen3-235B-A22B, Qwen3-32B and Qwen3-8B**. Performance becomes "increasingly unreliable as input length grows," even on simple tasks. — [Chroma research](https://www.trychroma.com/research/context-rot)
  - Low needle-question similarity degrades faster.
  - A single distractor hurts, and four hurt more.
  - **Shuffled haystacks beat coherent ones in all 18 models**, which the authors call counterintuitive.
  - LongMemEval: **focused inputs (~300 tokens) beat full inputs (~113k tokens) for every model**. Thinking modes narrow the gap but don't close it.
  - Repeated-words task: Qwen3-8B produced random output around 5,000 words.
- **"Lost in the Middle"** (Liu et al., 2023): accuracy follows a U-shaped curve. It is best when relevant information is at the start or end of the context and worst in the middle (not re-fetched). — [arXiv 2307.03172](https://arxiv.org/abs/2307.03172)
- **NoLiMa** (2025): needles with no literal lexical overlap with the question. Across 12 models claiming at least 128K, **10 of 12 fall to half their short-context score by 32K**. GPT-4o drops from 99.3% to 69.7%. — [arXiv 2502.05167](https://arxiv.org/abs/2502.05167)
- **RULER** (NVIDIA, 2024): of models claiming 32K or more, only four (GPT-4, Command-R, Yi-34B, Mixtral) held up at 32K in the original paper. On the leaderboard, **Qwen2-72B** has a claimed 128K and an effective 32K (94.1 at 32K, 53.7 at 128K). **Qwen3-4B** has a claimed 128K and an effective 64K (87.8 at 32K, 66.0 at 128K; the entry is marked provisional). — [arXiv 2404.06654](https://arxiv.org/abs/2404.06654); [RULER GitHub leaderboard](https://github.com/nvidia/RULER)
- Anthropic frames this as a finite "attention budget." Every token depletes it because of n² pairwise attention. Degradation is "a gradient, not a cliff." The goal is the "smallest possible set of high-signal tokens." — [Anthropic (2025-09-29)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- The Qwen3 technical report includes RULER results for Qwen3 models. Qwen3 dense models ship with 32K native context and 128K via YaRN rope scaling (values not extracted in this session). — [Qwen3 Technical Report, arXiv 2505.09388](https://arxiv.org/abs/2505.09388)

### Inferences
- **What a harness should copy:**
  - Set the **compaction trigger by effective context, not advertised context**. For a Qwen-32B-class model, compact or clear around 50-70% of a 32K native window, or around 40-60K if you run 128K with YaRN.
  - Put the goal and current plan **at the end** of the context (recitation, see section 3) and stable instructions at the start.
  - Avoid dumping large, semantically similar tool outputs. Distractors are the main failure mode, and log-heavy AAOS work (logcat, build output) is exactly the distractor-heavy case Chroma describes.
  - Filter or grep logs before they reach the model.
- Enabling static YaRN in llama.cpp/vLLM for 128K applies the scaling to every request. Qwen's guidance has been to enable it only when long context is actually needed; verify this against the current model card.

### Gaps
- I found no NoLiMa or Chroma numbers specific to Qwen3-32B by length bucket, and no RULER numbers specific to Qwen3-32B or Qwen3.5/27B-class models. Pull them from the Qwen3 tech report tables.
- No direct study measures context rot inside *agentic coding trajectories*, as opposed to retrieval tasks, for open models. The Complexity Trap (section 3) is the closest proxy.

## 3. Compaction and summarization: Claude Code, Codex, Manus, tool-result clearing, observation masking

### Takeaway
The cheapest technique is usually best: **observation masking** (replace old tool outputs with a placeholder and keep the last ~10 turns of observations). It halves cost and matches LLM summarization on SWE-bench, including with **Qwen3-32B**. Run LLM summarization rarely, as a second tier. Make compression **restorable** by keeping paths and URLs so content can be re-read. Recitation (todo/plan file) and keeping errors in context improve long-horizon behavior.

### Cited Findings
**Anthropic / Claude Code**
- Claude Code auto-compaction summarizes history near the context limit. The summary keeps "architectural decisions, unresolved bugs, and implementation details" and drops redundant tool outputs. The agent continues with the summary plus the **five most recently accessed files**. Tune summary prompts for recall first, then precision. — [Anthropic (2025-09-29)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **Tool result clearing** is "one of the safest lightest touch forms of compaction," because old raw tool outputs are rarely needed again. It launched as a Claude Developer Platform feature. — [same](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **Sub-agents** do deep work in clean windows of "tens of thousands of tokens or more" and return condensed results of "often 1,000-2,000 tokens." — [same](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- **Long-running harness** (2025-11-26): compaction alone was not enough. Anthropic's fix:
  - An **initializer agent** writes `init.sh`, `claude-progress.txt`, an initial git commit, and a **JSON feature list** (200+ features, all marked failing; agents may only flip `passes`; JSON was chosen because models corrupt it less than Markdown).
  - Coding agents then do **one feature per session**, commit with descriptive messages, and run a smoke test at session start.
  - Failure modes it addressed: building everything at once and running out of context mid-feature, declaring victory early, and marking features done without testing.
  - [Anthropic, "Effective harnesses for long-running agents"](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)

**OpenAI / Codex**
- The Responses API offers server-side compaction, enabled with `context_management` plus `compact_threshold`, and a standalone stateless `/responses/compact` endpoint whose compacted output is carried into the next turn. — [OpenAI compaction guide](https://developers.openai.com/api/docs/guides/compaction); [context management guide](https://developers.openai.com/api/docs/guides/context-management)
- A third-party reading of the Codex CLI source says auto-compact defaults to about **90% of the context window** and runs before the new user turn. — [gist (unofficial)](https://gist.github.com/sam-saffron-jarvis/30403c1bc5682bf9f69fa00933aad815). Users complained that a hardcoded ~220k threshold fired mid-task, and Codex CLI 0.40 added controls. — [openai/codex#4106](https://github.com/openai/codex/issues/4106)
- SentinelOne (malware-analysis agent) reported compaction cut input tokens by **86%** with the evaluation outcome preserved. — [SentinelOne Labs](https://www.sentinelone.com/labs/context-engineering-compaction-agent-memory-for-automated-malware-analysis)

**Manus** (2025-07-18, Yichao "Peak" Ji). Source for all bullets: [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- The input-to-output token ratio is about **100:1**, and a typical task averages about 50 tool calls. **KV-cache hit rate is "the most important metric."** Cached input on Claude Sonnet costs $0.30/MTok vs $3/MTok uncached (10x).
- Caching rules:
  - Keep the prefix stable (no second-precision timestamps at the top).
  - Keep context **append-only**.
  - Use deterministic JSON serialization (stable key order).
  - Place explicit cache breakpoints where needed.
- **Mask, don't remove, tools**: changing the tool list mid-task breaks the cache and confuses the model. Manus constrains decoding with logit masking and prefill modes (auto, required, specified). Consistent tool-name prefixes (`browser_`, `shell_`) allow group masking.
- **The file system as context**: compression must be **restorable**. Drop a page's body but keep its URL; drop a doc but keep its path.
- **Recitation**: a `todo.md` that is rewritten as work progresses pushes the goals to the end of the context, countering lost-in-the-middle drift.
- **Keep the wrong stuff in**: failed actions and stack traces stay in context so the model updates its beliefs.
- **Don't get few-shotted**: repetitive context makes the agent copy past patterns. Add controlled variation in serialization and phrasing.

**The Complexity Trap** (Lindenbauer et al., JetBrains; arXiv 2508.21433, v3 2025-10-27, DL4C workshop)
- Setup: SWE-agent on SWE-bench Verified (500 instances). Observation masking keeps a window of the last M=10 observations. LLM-Summary summarizes N=21 turns and keeps the last M=10. — [arXiv 2508.21433](https://arxiv.org/abs/2508.21433); [HTML v3](https://arxiv.org/html/2508.21433v3)
- Results (solve rate, cost per instance):

  | Model | Raw | Masking | LLM-Summary |
  |---|---|---|---|
  | **Qwen3-32B** | 17.0%, $1.12 | 15.0%, $0.55 | 16.0%, $0.50 |
  | Qwen3-32B thinking | 23.0%, $0.51 | 24.6%, $0.46 | 24.8%, $0.51 |
  | Qwen3-Coder-480B | 53.4%, $1.29 | 54.8%, $0.61 | 53.8%, $0.64 |
  | Gemini 2.5 Flash | 32.8%, $0.41 | 35.6%, $0.18 | 36.0%, $0.24 |
  | Gemini 2.5 Flash thinking | 40.4%, $0.56 | 36.4%, $0.24 | 31.4%, $0.25 |

  — [HTML v3, Table 1](https://arxiv.org/html/2508.21433v3)
- **Trajectory elongation**: summarization hides failure signals, so agents run longer. For Gemini Flash, LLM-Summary runs were 15% longer than masking runs. For Qwen3-Coder-480B, LLM-Summary runs were 15% longer than raw runs. **Exception: Qwen3-32B**, where masking lengthened runs by 13% and summary was more cost-efficient. — [HTML v3](https://arxiv.org/html/2508.21433v3)
- Summary generation is 0.65-7.2% of total cost. — [HTML v3](https://arxiv.org/html/2508.21433v3)
- **Hybrid** (masking plus a rare summary, N=43, M=10): +2.6pp solve rate over raw on Verified-50 with Qwen3-Coder-480B, and 7% cheaper than masking and 11% cheaper than summary alone. — [arXiv 2508.21433](https://arxiv.org/abs/2508.21433)

### Inferences
- **What a harness should copy**, as a tiered context manager:
  1. Cap and truncate tool output at the source (head and tail plus "N lines elided; re-run with offset").
  2. **Observation masking**: replace observations older than the last ~10 turns with `[output elided: <cmd>, <path>, <n lines>]`, which keeps the content restorable.
  3. A rare **LLM summary** when the context still exceeds the threshold. The summary keeps decisions, open bugs, modified files and the next steps, and the five most recently read files are re-injected afterward.
  4. Persist state to files (`todo.md`/progress file, JSON task list, git commits) so a new session can resume.
- Run masking in **batches**: elide many old observations at once, at a turn boundary, rather than one per turn. Each elision rewrites the middle of history and invalidates the prefix cache from that point (see section 5).
- For Qwen3-32B specifically, the paper shows masking alone can **cost solve rate (−2pp)** in non-thinking mode, while thinking mode benefits. Benchmark both on your own tasks, and default to thinking mode plus the hybrid.
- Keep errors and failed commands in context (in summarized form after compaction). Keep a recitation file and re-emit its contents near the end of the context every few turns.

### Gaps
- No public, official spec for Claude Code's exact auto-compact threshold was found in this session. Codex's 90% comes from an unofficial reading of the code.
- No head-to-head study of compaction strategies at 32K windows. The Complexity Trap's Qwen3-32B runs used its native context, and the paper doesn't report token-window pressure separately.

## 4. Memory: AGENTS.md / CLAUDE.md, notes files, memory tools, cross-session memory

### Takeaway
Memory files are now standard (AGENTS.md, CLAUDE.md, Anthropic's memory tool), but the only rigorous evaluation found is **skeptical**. LLM-generated AGENTS.md files tend to *hurt*, developer-written ones help slightly at best, and both add more than 20% inference cost. Keep memory files short, human-curated, and limited to non-obvious requirements and commands. Use structured progress or notes files for task state.

### Cited Findings
- **"Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?"** (Gloaguen, Mündler, Müller, Raychev, Vechev, ETH/LogicStar; arXiv 2602.11988, 2026-02-12; ICLR 2026). — [arXiv 2602.11988](https://arxiv.org/abs/2602.11988); [ICLR 2026 page](https://iclr.cc/virtual/2026/10021142)
  - Setup: SWE-bench with LLM-generated context files, plus a new **AGENTbench** of issues from smaller repos with real developer-written files (reported as 138 issues across 12 repos in secondary summaries).
  - LLM-generated files **tend to decrease** success, developer-written files **slightly improve** it, and both **raise inference cost by more than 20%**. Agents follow the instructions, which leads to broader exploration and more testing, and unnecessary requirements make tasks harder.
  - The ICLR abstract states "no improvement" overall. The two abstract versions differ.
  - Recommendation: human-written files should describe only *minimal requirements*.
- Anthropic: CLAUDE.md is loaded up front, a hybrid with just-in-time retrieval. **Structured note-taking** (to-do lists, NOTES.md) persists memory outside the window. Example: Claude playing Pokémon kept precise tallies across thousands of steps. A file-based **memory tool** went to public beta with Sonnet 4.5. — [Anthropic (2025-09-29)](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Anthropic's long-running harness uses `claude-progress.txt`, git history, and a JSON feature list as cross-session memory. JSON was chosen over Markdown because it is less likely to be corrupted. — [Anthropic (2025-11-26)](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Manus treats the file system as "unlimited, persistent" external memory, and its `todo.md` doubles as attention steering. — [Manus](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)

### Inferences
- **What a harness should copy:**
  - Read `AGENTS.md`, with `CLAUDE.md` as a fallback, hierarchically (repo root plus subdirectory files when the agent enters that directory). That keeps AOSP's per-module notes local rather than global.
  - Cap the injected size and **don't auto-generate** these files with `/init` by default. If you offer generation, prompt for brevity: build and test commands and gotchas only.
  - Give the agent a writable session notes/todo file and a cross-session progress file, and re-read both after compaction.
  - Write task state as structured JSON where corruption matters.
  - Memory costs tokens on every turn and every cache-miss prefill. On local hardware, prefill time is the real cost, so keep memory small and **at the very start of the prompt so it is cached** (section 5).

### Gaps
- I did not see the full-text numbers (per-agent deltas) for the AGENTS.md paper, so check the PDF.
- No rigorous evaluation of **cross-session auto-memory** (agent-written memories reused across tasks) for coding agents was found.
- Nothing was found on whether the agents.md standard site publishes adoption figures; agents.md was not fetched in this session.

## 5. Prompt caching and its effect on harness design (cloud and llama.cpp/vLLM)

### Takeaway
Agent workloads are about 100:1 input-to-output, so **prefix-cache hit rate dominates cost and latency**. On local GPUs, prefill of a 30-60K context is the main wait. Design the transcript as a **stable prefix plus an append-only log**: a fixed system prompt, a fixed tool list and deterministic serialization, with any context mutation (masking or compaction) done rarely and in batches. vLLM matches prefixes in 16-token blocks from the start. llama.cpp caches per slot and picks slots by similarity, so pin the slot.

### Cited Findings
- Manus: KV-cache hit rate is the most important production metric. A one-token change invalidates the cache from that point onward. Avoid timestamps in the prefix, keep history append-only, use deterministic JSON key ordering, and don't add or remove tools mid-task (mask them instead). Cached tokens are 10x cheaper on Claude. — [Manus (2025-07-18)](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- **vLLM Automatic Prefix Caching**: KV blocks are hashed with a chain that includes the parent block's hash. A match counts only from the prompt start and only in whole blocks (default block size 16 tokens). Eviction is LRU. Enable with `--enable-prefix-caching` (on by default in the V1 engine). `cache_salt` isolates tenants. — [vLLM docs: prefix caching design](https://docs.vllm.ai/en/latest/design/v1/prefix_caching/)
- **llama.cpp server**: `cache_prompt` is on by default and reuses a slot's KV for the common prefix. Slot selection is by prompt similarity (`-sps`, default 0.5), so it can choose a "good enough" slot rather than the best one. Pin with `id_slot`. A tutorial covers KV reuse, including `--cache-reuse` for chunk shifting. — [llama.cpp discussion #13606](https://github.com/ggml-org/llama.cpp/discussions/13606)
- A 2026 controlled study of serving engines found reuse gains are small at low sharing but large at the high sharing levels typical of agents. — [arXiv 2611.05991](https://arxiv.org/pdf/2611.05991)
- Anthropic's compaction and tool-result clearing, and Codex's compaction, all rewrite history. Each one costs a full re-prefill of everything after the change point. — inferred from [Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) and [vLLM docs](https://docs.vllm.ai/en/latest/design/v1/prefix_caching/)

### Inferences
- **What a harness should copy:**
  - Order the prompt as `[system prompt] [tool schemas, fixed order] [AGENTS.md/memory] [repo map]`, then append-only turns.
  - Keep the date, cwd and git status out of the system prompt, or put them in the first user turn.
  - Serialize tool calls deterministically.
  - Never reorder or edit old turns except during a deliberate compaction event.
  - Refresh the repo map only at compaction time (or append a delta), not every turn. Aider's per-request map regeneration is cache-hostile.
  - For llama.cpp, pin `id_slot` per session (`-np 1` for single-user) and size `--ctx-size` to the effective context.
  - For vLLM, keep prefix caching on and keep the system prompt identical across sessions so it stays cached.
- Masking, summarization and caching pull in different directions. The hybrid in section 3 (rare, batched compactions) is the cache-friendly way to manage context.
- Sub-agents with their own small contexts are attractive locally. Their contexts are short, so prefill is cheap, and the parent's cache is not disturbed because only a 1-2K token result is appended.

### Gaps
- I found no published measurement of agent KV-cache hit rate on llama.cpp or vLLM for coding-agent traces, and no measured prefill-time cost of compaction at 32-128K on consumer GPUs. Measure this in-house.
- I did not verify whether `--cache-reuse` (KV shifting) in llama.cpp preserves reuse after mid-history edits for Qwen's attention layout.
