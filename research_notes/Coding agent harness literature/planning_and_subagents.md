# Planning, Plan Mode, Task Decomposition and Sub-agents for Coding Agents

Notes compiled 2026-11-27. Sources marked **[fetched]** were read this session. Sources marked **[recalled]** are well-known arXiv papers whose abstracts I did not re-fetch, so the report writer should treat their numbers as "from the abstract, check before quoting." Each entry gives the key finding, what a harness should copy, and a link.

## 1. Research on plan-then-execute vs ReAct vs interleaved planning (with coding-specific evidence)

### Takeaway
Explicit planning helps most when it is **adaptive**, meaning the plan is revised or decomposed further only when execution fails (ADaPT, CodePlan). It also helps when the plan is **grounded in repository structure** such as dependency or impact analysis (CodePlan). Rigid up-front plans mainly buy efficiency (ReWOO, LLMCompiler) and do not reliably improve accuracy. On coding, the strongest evidence comes from function-level generation (Self-Planning) and repo-wide migrations (CodePlan). I found no strong head-to-head study on SWE-bench-style issue fixing.

### Cited Findings
- **ReAct (Yao et al., Oct 2022) [recalled].** Interleaves reasoning traces with actions, so the model plans one step at a time from observations. It is the baseline loop that almost every coding CLI implements. *Copy:* keep the think, act, observe loop as the core and add planning on top of it, not instead of it. — [arXiv 2210.03629](https://arxiv.org/abs/2210.03629)
- **Plan-and-Solve prompting (Wang et al., May 2023) [recalled].** A zero-shot "first devise a plan, then carry it out" prompt reduces missing-step errors compared with zero-shot CoT on reasoning tasks. *Copy:* a cheap planning preamble in the system prompt for multi-step tasks. — [arXiv 2305.04091](https://arxiv.org/abs/2305.04091)
- **ReWOO (Xu et al., May 2023) [recalled].** Separates the planner from the observations. The planner writes the full tool plan with variable placeholders, workers execute it, and a solver combines the results. The abstract reports about 5x token efficiency and a small accuracy gain on HotpotQA. The weakness is that the plan cannot react to surprising observations. *Copy:* use this only for deterministic batches of independent reads, not for edit loops. — [arXiv 2305.18323](https://arxiv.org/abs/2305.18323)
- **LLMCompiler (Kim et al., Dec 2023) [recalled].** The planner emits a DAG of function calls, which are then executed in parallel. The abstract reports latency speedups of up to 3.7x, cost savings of up to 6.7x, and accuracy gains of up to about 9% over ReAct. *Copy:* parallel tool calls for independent reads and searches. Modern models do this natively when the harness allows several tool calls per turn. — [arXiv 2312.04511](https://arxiv.org/abs/2312.04511)
- **ADaPT, as-needed decomposition (Prasad et al., Nov 2023; NAACL 2024 Findings) [fetched].** Decomposes a sub-task only when the executor LLM fails at it, and does so recursively, so decomposition depth adapts to both task complexity and model capability. It reports success rates up to 28.3% higher on ALFWorld, 27% higher on WebShop and 33% higher on TextCraft than strong baselines. *Copy:* do not force a plan for every task. Try directly first, and decompose or escalate to plan mode on failure or detected complexity. — [arXiv 2311.05772](https://arxiv.org/abs/2311.05772)
- **Self-Planning code generation (Jiang et al., Mar 2023; v5 Oct 2025) [fetched].** Has two phases: the LLM first writes "concise and formatted planning steps" from the intent, then implements them step by step. It reports Pass@1 up to 25.4% higher than direct generation and up to 11.9% higher than CoT code generation. *Copy:* for greenfield functions or files, ask for a short numbered plan before the code. — [arXiv 2303.06689](https://arxiv.org/abs/2303.06689)
- **CodePlan (Microsoft, Bairi et al., Sep 2023; FSE 2024) [fetched].** Frames repo-level editing (C# package migration, Python temporal edits) as planning. It combines incremental dependency analysis, change may-impact analysis and an adaptive planning algorithm, with each step calling the LLM on one location using repo context, prior edits and instructions. **5 of 6 repos passed validity checks** (build, correct edits); baselines with the same context but no planning passed **0**. *Copy:* after each edit, use static analysis or LSP references to find affected call sites and push them onto the plan or todo list. This is a deterministic "may-impact" step a harness can provide. — [arXiv 2309.12499](https://arxiv.org/abs/2309.12499)
- **Survey: "Understanding the planning of LLM agents" (Huang et al., Feb 2024) [recalled].** Sorts planning approaches into task decomposition, multi-plan selection, external-planner-aided, reflection and refinement, and memory-augmented planning. It is useful as a framing taxonomy. — [arXiv 2402.02716](https://arxiv.org/abs/2402.02716)
- **Counterpoint: Agentless (Xia et al., Jul 2024) [recalled].** A fixed localize, repair, validate pipeline with no agent autonomy. On SWE-bench Lite it was competitive with the agentic systems of its time at low cost (abstract: about 27% at about $0.34 per issue). This shows that a hand-designed procedural "plan" can rival free-form planning. — [arXiv 2407.01489](https://arxiv.org/abs/2407.01489)

### Inferences
- The best-supported pattern for a coding CLI is: ReAct core, plus optional explicit planning that is triggered by complexity or failure (ADaPT), plus deterministic impact analysis feeding the plan (CodePlan).
- Static plan-then-execute (ReWOO-style) is an efficiency trick, not an accuracy trick. Its value in coding is mainly parallel read-only exploration.

### Gaps
- I found no controlled 2025–2026 study comparing "plan mode on" vs "plan mode off" for frontier models on SWE-bench Verified or a similar benchmark. Vendor claims (see section 3) are qualitative.
- The numbers for ReAct, Plan-and-Solve, ReWOO, LLMCompiler and Agentless were not re-verified this session.

## 2. Multi-agent coding systems, and when multiple agents beat a single agent

### Takeaway
Role-play multi-agent systems (MetaGPT, ChatDev) and pipeline multi-agent systems (AgentCoder, MapCoder, CodeR, MASAI, HyperAgent) posted strong benchmark numbers in 2023–2024. Later careful studies find that the gains are often minimal, or come from extra compute and verification rather than from "agents" as such. MAST catalogues 14 failure modes, and 2026 papers show that a single agent can simulate homogeneous workflows (Rethinking, 2601.12307). Agents that split a coding task suffer about 30% lower success (CooperBench). Multiple agents win for parallel, read-heavy, separable work and for independent verification (test generation, review). They lose when agents must make interdependent writes.

### Cited Findings
- **MetaGPT (Hong et al., Aug 2023) [recalled].** Encodes SOPs as roles (PM, architect, engineer, QA) that exchange structured documents (PRDs, designs) instead of free chat. *Copy:* if agents hand off work, hand off structured artifacts such as a plan file or spec, not chat transcripts. — [arXiv 2308.00352](https://arxiv.org/abs/2308.00352)
- **ChatDev (Qian et al., Jul 2023) [recalled].** A "chat chain" of role pairs (CEO/CTO/programmer/reviewer/tester) for waterfall-style software creation. Its evaluation is mostly on small greenfield apps. — [arXiv 2307.07924](https://arxiv.org/abs/2307.07924)
- **AgentCoder (Huang et al., Dec 2023) [recalled].** Uses a programmer agent, a test-designer agent and a test-executor agent. Separating test generation from the code writer avoids tests that are biased toward the code (abstract: HumanEval 96.3% / MBPP 91.8% with GPT-4). *Copy:* an independent test-writer or verifier subagent that cannot see the implementation's reasoning. — [arXiv 2312.13010](https://arxiv.org/abs/2312.13010)
- **MapCoder (Islam et al., May 2024; ACL 2024) [recalled].** Has recall, plan, code and debug agents for competitive programming (abstract: HumanEval 93.9%, MBPP 83.1%). The plan agent produces several plans with confidence scores, and the debugger falls back to the next plan. — [arXiv 2405.11403](https://arxiv.org/abs/2405.11403)
- **CodeR (Chen et al., Jun 2024) [recalled].** A multi-agent system with task graphs for GitHub issue resolution (abstract: 28.33% on SWE-bench Lite). — [arXiv 2406.01304](https://arxiv.org/abs/2406.01304)
- **MASAI (Arora et al., Jun 2024) [recalled].** A modular architecture of sub-agents (test template generator, issue reproducer, edit localizer, fixer, ranker), each with its own strategy (abstract: 28.33% on SWE-bench Lite). *Copy:* the modules worth stealing are "reproduce first" and "rank candidate patches with tests." — [arXiv 2406.11638](https://arxiv.org/abs/2406.11638)
- **HyperAgent (Phan et al., Sep 2024) [recalled].** Uses Planner, Navigator, Code Editor and Executor agents across SWE-bench, RepoExec and Defects4J. The planner delegates read-heavy navigation to a cheaper navigator. *Copy:* a cheap read-only "navigator/explore" subagent. — [arXiv 2409.16299](https://arxiv.org/abs/2409.16299)
- **MAST, "Why Do Multi-Agent LLM Systems Fail?" (Cemri et al., Mar 2025; v3 Oct 2025) [fetched].** Defines **14 failure modes in 3 categories**: system design issues, inter-agent misalignment and task verification. The data is 1,600+ annotated traces (MAST-Data) across 7 popular MAS frameworks; the taxonomy was derived from 150 traces, with inter-annotator kappa = 0.88. Models covered include GPT-4, Claude 3, Qwen2.5 and CodeLlama, and tasks include coding and math. The authors conclude that "performance gains from multi-agent systems on popular benchmarks are often minimal." *Copy:* invest in verification and termination checks (the task-verification category), and log traces so failures can be classified. — [arXiv 2503.13657](https://arxiv.org/abs/2503.13657)
- **"Rethinking the Value of Multi-Agent Workflow: A Strong Single Agent Baseline" (Jan 2026) [fetched].** A single LLM running multi-turn can simulate homogeneous multi-agent workflows and match them across 7 benchmarks, including coding, with an efficiency advantage from KV-cache reuse. It can also match an automatically optimized heterogeneous workflow. The limit is that it cannot reproduce workflows that mix different models. — [arXiv 2601.12307](https://arxiv.org/abs/2601.12307)
- **CooperBench (Jan 2026) [fetched].** Covers 600+ collaborative coding tasks from 12 libraries in 4 languages. Paired agents succeed about **30% less often** than one agent doing both tasks, which the authors call the "curse of coordination." The search snippet said GPT-5 and Sonnet 4.5 pairs reach about 25%, around 50% below solo; that figure came from a snippet and was not verified on the abstract page. The causes are vague or mistimed messages, agents breaking their own commitments, and wrong assumptions about the partner's plan. — [arXiv 2601.13295](https://arxiv.org/abs/2601.13295)
- **Empirical evaluation of agent frameworks on code tasks (Nov 2025) [search snippet only].** Multi-agent systems scored higher on completeness, while single-agent systems produced more executable code and repaired better across all 12 repos. — [arXiv 2511.00872](https://arxiv.org/html/2511.00872v1)
- **Anthropic's own position (Jun 2025) [fetched].** Multi-agent is a poor fit for "most coding tasks," which "involve fewer truly parallelizable tasks than research," and for domains where all agents must share the same context or have many dependencies. — [Anthropic Engineering](https://www.anthropic.com/engineering/multi-agent-research-system)

### Inferences
- When multi-agent wins in coding:
  - parallel **read-only** exploration and search (context isolation);
  - an **independent verifier** that writes tests or reviews without inheriting the author's biases (AgentCoder, MASAI's ranker, Amp's Oracle);
  - a **heterogeneous model** split, where a strong planner is paired with a cheap executor or applier (Aider architect, HyperAgent navigator). Rethinking 2601.12307 notes that a single model cannot reproduce this split.
- When it loses: several writers on interdependent code (CooperBench, Cognition's Flappy Bird example).

### Gaps
- No 2025–2026 SWE-bench Verified leaderboard analysis isolating the effect of multi-agent design was found this session.
- The numbers for MetaGPT, ChatDev, AgentCoder, MapCoder, CodeR, MASAI and HyperAgent come from memory of their abstracts and were not re-fetched.

## 3. Vendor and practitioner positions and production implementations

### Takeaway
Production tools have converged on one design. There is **one primary agent that holds context and does all writes**, a **read-only plan mode** gated by human approval, and **subagents used mainly for context isolation**: read-only explore or research, review or oracle, and sometimes isolated tasks in a worktree. Subagents return a summary, not their full trace. The only vendor benchmark number found is Aider's architect/editor result.

### Cited Findings
- **Cognition, "Don't Build Multi-Agents" (Walden Yan, Jun 12, 2025) [fetched].**
  - Principles: (1) "Share context, and share full agent traces, not just individual messages"; (2) "Actions carry implicit decisions," so parallel agents with conflicting assumptions produce inconsistent results.
  - The Flappy Bird example: one subagent built a Mario-style background, another built a mismatched bird.
  - Recommends a single-threaded linear agent, plus a context-compression model for long tasks (Cognition fine-tuned smaller models for this).
  - Notes that Claude Code subagents never run in parallel with the main agent and mostly answer well-defined questions rather than write code, which keeps investigation out of the main history. The post describes this as a purposefully simple design. (The "never in parallel" detail is as of June 2025; Claude Code now has background subagents, see below.)
  - Says 2024-era edit-apply models (big model describes, small model rewrites) were fragile, and that by 2025 single models typically did both.
  - *Copy:* by default, subagents should be read-only question-answerers, and edits should stay single-threaded.
  - [Cognition blog](https://cognition.com/blog/dont-build-multi-agents)
- **Anthropic, "How we built our multi-agent research system" (Jun 13, 2025) [fetched].**
  - Setup and result: an Opus 4 lead with Sonnet 4 subagents beat single-agent Opus 4 by **90.2%** on an internal research eval.
  - Cost drivers: on BrowseComp, token usage explained **80%** of performance variance (about 95% with tool calls and model choice). Agents use about **4x** the tokens of chat, and multi-agent systems about **15x**. Parallelism cut research time by up to 90%.
  - Delegation lessons: each subagent needs an objective, output format, tool and source guidance, and boundaries, because vague delegation caused duplicated work. Scale effort to complexity: 1 agent with 3–10 calls for simple tasks, 2–4 subagents for comparisons, 10+ for complex work. Add guardrails against spawning too many agents. Rewriting tool descriptions cut task time by 40%.
  - Evaluation lessons: start with about 20 queries, use an LLM judge on outcomes rather than paths, and evaluate end state for stateful tasks.
  - *Copy:* a delegation template (objective, format, tools, scope), effort-scaling rules in the prompt, and a cap on the number of subagents.
  - [Anthropic Engineering](https://www.anthropic.com/engineering/multi-agent-research-system)
- **Claude Code subagents and plan mode (current docs, fetched 2026-11-27) [fetched].**
  - Definition: subagents are Markdown files with YAML frontmatter. Required fields are `name` and `description`; optional ones include `tools`/`disallowedTools`, `model` (or `inherit`), `permissionMode` (including `plan`), `maxTurns`, `skills`, `mcpServers`, `hooks`, `memory`, `effort` and `isolation: worktree`.
  - Context: each subagent has its own context window and does not see the parent's history. It gets its system prompt, the delegation message, CLAUDE.md, a git status snapshot and preloaded skills, and it returns a summary.
  - Delegation: Claude delegates automatically by matching the `description` ("use proactively" helps), or the user invokes one with @-mention or `claude --agent`.
  - Built-ins: **Explore** (read-only, fast, with a thoroughness level, skips CLAUDE.md), **Plan** (a read-only research agent used during plan mode so exploration stays out of the main thread), and **general-purpose**.
  - Limits: nesting up to 3 levels by default (`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`) and 20 concurrent subagents by default. Foreground and background modes both exist, and subagents can be resumed via `SendMessage`.
  - Plan mode interaction: plan mode forces subagents into plan mode, and `ExitPlanMode` is the approval gate.
  - *Copy:* declarative agent files, tool allowlists, a read-only plan permission mode enforced by the harness rather than the prompt, a depth and concurrency cap, and summary-only returns.
  - [Claude Code docs: sub-agents](https://code.claude.com/docs/en/sub-agents)
- **opencode agents [fetched].**
  - Primary agents: **build** (the default, full tools) and **plan** (no edits to normal project files, though it may write plan files; shell is permission-controlled).
  - Subagents: **general** (broad tools, cannot spawn further subagents) and **explore** (read and search only). They are launched through a `subagent` tool into child sessions with fresh context, run in the background, and report when idle.
  - Config: `mode` (`primary`/`subagent`/`all`), ordered `permissions` rules (allow/ask/deny, "last matching rule wins"), `model` (inherited by subagents), and `steps` (a maximum; on the final step tools are removed and the model must summarize). `temperature` is listed as a legacy field.
  - The fetched page did not describe Tab switching or @mentions.
  - *Copy:* a `steps` cap with a forced final summary, and plan mode expressed as a permission profile rather than a separate code path.
  - [opencode docs: agents](https://opencode.ai/docs/agents/)
- **Cline Plan/Act [fetched].**
  - Plan can read and search but cannot modify files or run commands ("intentional"). Act keeps the full planning context, and switching modes keeps history.
  - Optional separate models per mode ("Use different models for Plan and Act"), suggested as a strong reasoning model for planning and a faster one for acting.
  - Guidance by task size: small tasks go straight to Act, medium tasks go Plan then Act, and large tasks use `/deep-planning`.
  - *Copy:* one conversation with mode-dependent tool sets, a per-mode model, and task-size heuristics.
  - [Cline docs: Plan & Act](https://docs.cline.bot/core-workflows/plan-and-act)
- **Aider architect/editor mode (Sep 26, 2024) [fetched].** The Architect model describes the solution and the Editor model turns it into concrete edits. This helps reasoning models such as o1 that are good at solving but poor at edit formats. On aider's code-editing benchmark:

  | Configuration | Edit format | Pass rate |
  | --- | --- | --- |
  | o1-preview architect + DeepSeek or o1-mini editor | whole | 85.0% (SOTA at the time) |
  | Claude 3.5 Sonnet as both architect and editor | diff | 80.5% |
  | Claude 3.5 Sonnet solo | — | 77.4% |

  *Copy:* an optional two-model "architect, then editor" mode is worthwhile for local or open models that are weak at strict edit formats. Cognition (2025) argues that it is less needed with frontier models.
  [aider blog](https://aider.chat/2024/09/26/architect.html)
- **Cursor plan mode (Oct 7, 2025) [fetched].**
  - Workflow: Shift+Tab, then the agent researches the codebase, asks clarifying questions and writes an **editable Markdown plan** with file paths, code references and to-dos that can be saved to the repo. Cursor auto-suggests plan mode for complex tasks.
  - Claims: "Most new features at Cursor now begin with Agent writing a plan" and this "significantly improve[s] the code generated," but no numbers are given.
  - Later additions (from search results): Mermaid diagrams in 2.2, `/plan` / `--mode=plan` in the CLI, and "Build in Cloud" handoff of plan execution.
  - *Copy:* the plan as a file on disk that the user can edit before execution, clarifying questions, and auto-suggestion of plan mode.
  - [Cursor blog: plan mode](https://cursor.com/blog/plan-mode); [Cursor docs: modes](https://cursor.com/docs/agent/modes)
- **Amp (Sourcegraph/Amp) [fetched, current docs].**
  - **Task** subagents carry out delegated work end to end (they can edit and run commands, and they have read-only skills for search, research, review and planning) and return only a final summary. They use the same model and effort as the parent. They can be given follow-up tasks with their context kept, can be steered mid-run, and are auto-compacted.
  - **Oracle** (the `@amp/oracle` plugin) "reviews code and advises on hard decisions, and it never edits files." Its model is configurable, and the docs do not name a default.
  - **Librarian** clones external repos into /tmp to explain their code. **Finder** handles search.
  - *Copy:* a read-only "second-opinion" tool backed by a stronger or different model.
  - [Amp docs: models & subagents](https://ampcode.com/docs/models-and-subagents)
- **OpenAI Agents SDK handoffs [fetched].**
  - Mechanism: handoffs appear to the model as `transfer_to_<agent>` tools and **transfer control**. By default the next agent sees the full history.
  - Controls: `input_filter` (for example `remove_all_tools`) trims history, and `nest_handoff_history` (opt-in beta) compacts prior history into summaries. `Agent.as_tool()` is the alternative when a specialist should answer without taking over the conversation.
  - *Copy:* distinguish "agent-as-tool" (returns a result, which is what coding CLIs want) from "handoff" (transfers the conversation, suited to triage or routing).
  - [OpenAI Agents SDK: handoffs](https://openai.github.io/openai-agents-python/handoffs/)

### Inferences
- Plan mode should be a **permission profile**: read-only tools, plus writing only a plan file, plus an explicit exit or approval tool. The harness should enforce this, not the prompt. Claude Code, opencode and Cline all work this way.
- Subagents should default to **read-only, fresh context, summary return, a depth cap of 1–3, and a concurrency cap**. Any write-capable subagent should run in an isolated worktree (Claude Code `isolation: worktree`) to avoid the CooperBench and Flappy Bird conflicts.
- The heterogeneous-model split (planner or oracle vs executor) is the one multi-agent pattern with benchmark support in coding (Aider). It is especially relevant for an open-source CLI running local models.

### Gaps
- The full Claude Code plan-mode docs page (the `ExitPlanMode` UX and plan file location) and the opencode Tab/@-mention UX were not fetched.
- Codex CLI's planning tool (`update_plan`) was not verified this session.

## 4. Todo lists and scratchpads as planning aids, and human-in-the-loop plan approval

### Takeaway
Todo lists are widely used: Manus todo.md recitation, Cursor plan to-dos, and Claude Code's todo tool. The rationale is attention ("recite objectives to the end of context"), backed by practitioner experience rather than controlled studies. I found no peer-reviewed study on the developer experience of plan review or approval.

### Cited Findings
- **Manus, "Context Engineering for AI Agents" (Yichao "Peak" Ji, Jul 18, 2025) [fetched].**
  - Todo recitation: a typical task takes about 50 tool calls. The agent writes a todo.md and rewrites it while checking items off, which "recit[es] its objectives into the end of the context," countering lost-in-the-middle drift without architectural changes.
  - Related lessons:
    - optimize for KV-cache hit rate with stable prefixes, append-only context and deterministic serialization (cached tokens cost about 10x less on Sonnet);
    - keep failed actions and errors in context;
    - use the filesystem as external memory with reversible compression (keep URLs and paths);
    - mask tool logits instead of adding or removing tools mid-task, aided by consistent name prefixes.
  - *Copy:* a todo tool whose current state is re-emitted near the end of context, and a stable tool list.
  - [Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
- **Cursor plan mode [fetched].** Plans contain to-dos that users can add or remove before building. The claimed quality improvement is not quantified. — [Cursor blog](https://cursor.com/blog/plan-mode)
- **Anthropic research system [fetched].** Uses extended thinking as a planning scratchpad for the lead agent, and interleaved thinking after tool results for subagents. It saves the plan to memory because context beyond 200K tokens gets truncated. — [Anthropic Engineering](https://www.anthropic.com/engineering/multi-agent-research-system)
- **Cline [fetched].** Recommends that users go back to Plan mode when complexity surprises them, so the human re-enters the planning loop mid-task. — [Cline docs](https://docs.cline.bot/core-workflows/plan-and-act)

### Inferences
- For a coding CLI, the planning artifact should be one structured todo or plan state. It should be visible in the UI, persisted to disk so it survives compaction, re-injected near the end of context, and editable by the user at approval time.
- Approval gates are best placed at the plan level, then auto-execute with a todo list. This matches Cursor, Cline and Claude Code, and it fits the "auto = full control" direction when the user skips approval.

### Gaps
- No primary Anthropic source was fetched for Claude Code's TodoWrite tool or its claimed benefits.
- No controlled study was found that measures the benefit of todo lists for coding agents.
- No empirical HCI study was found on developer experience with reviewing or approving agent plans. Vendor claims are qualitative (Cursor: "significantly improve[s] the code").
