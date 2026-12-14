# LLM-Based Debugging, Fault Localization, and Automated Program Repair for Coding Agents

Scope note: compiled 2026-11-27. "Peer-reviewed" means published at a named venue; "preprint" means arXiv only. Every number is the authors' self-reported benchmark result unless marked otherwise. Items marked (abstract-level, not re-fetched) come from the paper's well-known abstract claims. The arXiv link is given, but the exact figure was not checked again this session, so verify it before quoting.

## 1. Self-debugging and feedback loops: when does self-repair help, and what feedback matters?

### Takeaway
Self-repair helps when the loop has an external, executable signal (a failing test, a traceback, an execution trace). It helps much less when the model only critiques its own code. Once compute is counted, repair beats fresh sampling only modestly. The bottleneck is the quality of the feedback, not the number of repair rounds. A harness should spend budget on diverse first attempts plus test-grounded feedback, and only a few repair rounds.

### Cited Findings
- **Is Self-Repair a Silver Bullet? (Olausson et al., ICLR 2024, peer-reviewed).** Models tested: Code Llama, GPT-3.5 and GPT-4, on HumanEval and APPS. Once the cost of repair is counted, gains are "often modest, vary a lot between subsets of the data, and are sometimes not present at all." Self-repair helps more when more of the budget goes to a diverse set of initial programs than to extensive repair. The bottleneck is the model's ability to critique its own code: feedback from a stronger model gives substantially larger gains, and human feedback beat GPT-4's self-feedback. The February 2024 revision corrected a data error in the Code Llama numbers. [arXiv 2306.09896](https://arxiv.org/abs/2306.09896); [ICLR proceedings](https://proceedings.iclr.cc/paper_files/paper/2024/hash/9ddc141bdbf9d1db510cefff56c586ad-Abstract-Conference.html); [code](https://github.com/theoxo/self-repair)
- **LDB, "Debug like a Human" (Zhong, Wang, Shang, Findings of ACL 2024, peer-reviewed).** Method: split the program into basic blocks using the control-flow graph, run a failing visible test, and record intermediate variable values after each block. The LLM then judges each block against the task and regenerates. Gains: up to 9.8% over baselines on HumanEval, MBPP and TransCoder. With GPT-4o as the debugger on Reflexion seeds, HumanEval rose from 91.5 to 98.2. Gains are larger with stronger reasoners. [arXiv 2402.16906](https://arxiv.org/abs/2402.16906); [ACL Anthology](https://aclanthology.org/2024.findings-acl.49)
- **Self-Debugging (Chen, Lin, Schärli, Zhou, ICLR 2024)** (abstract-level, not re-fetched). The model explains its own code line by line ("rubber-duck debugging") and uses execution results. Reported gains: up to about 12% on TransCoder and MBPP. On problems without unit tests, the explanation-only variant still helped. It matched or beat baselines that sample more than 10x as many candidates. [arXiv 2304.05128](https://arxiv.org/abs/2304.05128)
- **Reflexion (Shinn et al., NeurIPS 2023)** (abstract-level, not re-fetched). The agent writes verbal "lessons" into an episodic memory after each failure, using self-generated unit tests. Reported HumanEval pass@1: 91% vs 80% for GPT-4 at the time. Later critiques note that the self-generated tests can be wrong. [arXiv 2303.11366](https://arxiv.org/abs/2303.11366)
- **Self-Refine (Madaan et al., NeurIPS 2023)** (abstract-level, not re-fetched). Generate, then self-feedback, then refine, with no external signal. Reported about 20% average absolute improvement across 7 tasks, including code optimization and readability. Correctness gains on code were weak without execution feedback. [arXiv 2303.17651](https://arxiv.org/abs/2303.17651)
- **CodeT (Chen et al., ICLR 2023)** (abstract-level, not re-fetched). The model generates both code samples and test cases, then ranks code by "dual execution agreement": consensus between code clusters and the tests they pass. Reported HumanEval pass@1 with code-davinci-002: 65.8%, +18.8 points absolute. This is the ancestor of later "vote with generated tests" selectors such as CodeMonkeys. [arXiv 2207.10397](https://arxiv.org/abs/2207.10397)

### Inferences
- **Feedback quality.** The ranking, from most to least useful: (a) an execution trace or intermediate state at the failure (LDB, debuggers); (b) a failing test with its traceback and assertion diff; (c) a natural-language explanation of the code (Self-Debugging); (d) pure self-critique (Self-Refine). Olausson suggests (d) is the weakest link. A stronger "critic" model, or a human, is the biggest lever.
- **Harness design.**
  - Cap repair rounds at about 2–3.
  - Prefer N diverse first attempts, then repair the best one.
  - Always feed the actual stdout, stderr and traceback back to the model, never a summary.
  - Optionally route critique to a stronger or different model.

### Gaps
- No re-verified 2025–2026 replication of Olausson's cost-normalized result on repo-level (SWE-bench-style) tasks was found. The function-level conclusions may not transfer directly to agentic, multi-file repair.

## 2. Fault localization with LLMs

### Takeaway
Localization is a real bottleneck, and graph- or structure-aware navigation helps. LocAgent reports 92.7% file-level accuracy with a fine-tuned 32B model, and CoSIL reports about 43–45% function-level Top-1 with a 32B model. However, a 2026 study found that better FL accuracy does not reliably raise end-to-end agentic repair success. Its main payoff is fewer tokens and faster convergence. Bug-cause descriptions helped more than bare locations.

### Cited Findings
- **Agentless (Xia et al., 2024; FSE 2025)** (abstract-level, not re-fetched). A fixed three-phase pipeline with no agent loop:
  1. Hierarchical localization: repo tree, then files, then classes and functions, then edit lines.
  2. Sampled repairs.
  3. Patch validation with reproduction tests plus regression tests.

  Reported 32.0% on SWE-bench Lite at about $0.70 per issue. This showed that a simple scaffold can match complex agents. [arXiv 2407.01489](https://arxiv.org/abs/2407.01489)
- **LocAgent (ACL 2025, peer-reviewed).** Parses the repository into a directed heterogeneous graph of files, classes and functions, with import, invoke and inherit edges. The agent searches and traverses the graph, including code the issue never names. Results:
  - 92.7% file-level accuracy with a fine-tuned Qwen-2.5-Coder-Instruct-32B, comparable to proprietary SOTA.
  - About 86% cost reduction.
  - +12% downstream issue resolution (Pass@10).

  [arXiv 2503.09089](https://arxiv.org/abs/2503.09089); [ACL Anthology](https://preview.aclanthology.org/setup/2025.acl-long.426)
- **CoSIL (arXiv 2503.22424; ASE 2025 version).** The LLM builds module and function call graphs on the fly and iteratively searches them, with pruning and reflection. Function-level Top-1: 43% / 43.3% on SWE-bench Lite and 44.6% on Verified (Qwen2.5-Coder-32B). It beat Agentless, OrcaLoca and LocAgent under the same model. The size of the improvement is framed differently across versions ("8.6–98.2%" vs "96.04% average"). [arXiv 2503.22424](https://arxiv.org/abs/2503.22424v2)
- **OrcaLoca (ICML 2025, PMLR v267).** Uses priority-based scheduling of LLM actions, action decomposition with relevance scoring, and distance-aware context pruning. Self-reports a 65.33% function match rate on SWE-bench Lite. This metric differs from CoSIL's Top-1, so the two are not directly comparable. [arXiv 2502.00350](https://arxiv.org/html/2502.00350v2); [PMLR](https://proceedings.mlr.press/v267/yu25x.html)
- **AgentFL (arXiv 2403.16362).** A multi-agent design with stages: comprehension, navigation, confirmation. On Defects4J v1.2.0 it localizes 157 of 395 bugs at Top-1, at about $0.074 and 97 s per bug (GPT-3.5). [arXiv 2403.16362](https://arxiv.org/pdf/2403.16362)
- **FlexFL (arXiv 2411.10714).** A two-stage design that works with open models (Llama3-8B) and accepts flexible inputs: bug report, test, or SBFL list. It localizes 42 and 63 more bugs than AutoFL and AgentFL (both GPT-3.5). Top-1, -3 and -5 gains over AutoFL: +12.3%, +18.9%, +21.6%. [arXiv 2411.10714](https://arxiv.org/abs/2411.10714v2)
- **AutoFL (Kang et al., 2023/2024)** (abstract-level, not re-fetched). The LLM uses function-call tools (get covered classes or methods, get code snippet) starting from a failing test, and produces explanations as well as locations. It was the baseline that AgentFL and FlexFL compare against. [arXiv 2308.05487](https://arxiv.org/abs/2308.05487)
- **LLM4FL (arXiv 2409.13642).** Multi-agent FL that combines graph-based retrieval with SBFL ordering and reflexion. +18.55–19.27% Top-1 over AutoFL on Defects4J v2.0.0 (675 faults); the figure varies between paper versions. [arXiv 2409.13642](https://arxiv.org/html/2409.13642v2)
- **"From Finding to Fixing: How Useful is FL for Agentic Program Repair?" (Shi, Yang, Chen, arXiv 2610.25826, Oct 2026, preprint).** Six FL methods were tested on SWE-bench Verified and Defects4J with 3 LLMs, across 16,248 trajectories. Findings:
  - FL did **not** consistently improve repair success, and higher FL accuracy did not consistently translate into larger gains.
  - FL helped agents reach relevant code earlier.
  - Accurate locations cut repair tokens by up to 39.2%, but current FL methods often cost more tokens than they saved.
  - Bug-cause descriptions improved success beyond locations alone.
  - A single reference patch does not capture all valid fix locations.

  [arXiv 2610.25826](https://arxiv.org/abs/2610.25826)
- Benchmark-version caveat: AgentFL, FlexFL and LLM4FL use different Defects4J versions (v1.2 with 395 bugs, v2.0 with 675, v3.0.1 with 854), so their Top-1 numbers are not comparable across papers. [FlexFL/AgentFL search summary, arXiv 2411.10714](https://arxiv.org/abs/2411.10714v2)

### Inferences
- **What to copy.**
  - Cheap structural navigation tools: a repo tree, a symbol or call graph with "who calls X / what does X import", and search by symbol.
  - A coarse-to-fine localization step (file, then symbol, then lines) like Agentless.
  - When a failing test exists, seed localization from its stack trace and coverage. This is SBFL-lite.
  - Expose FL as a *tool the agent can call*, not a mandatory pre-pass. The 2026 study suggests a forced pre-pass wastes tokens and does not raise success with strong models.
  - Have the localizer output a *hypothesized cause*, not just file and line.
- For a large C++/Java codebase such as AOSP, a prebuilt symbol or call index (ctags, clangd, or a LocAgent-style graph) is likely more valuable than for small Python repos. This is inference; no AOSP-scale FL evaluation was found.

### Gaps
- No head-to-head comparison of LocAgent, OrcaLoca and CoSIL on identical metrics was found, apart from CoSIL's own comparison.
- No FL evaluations on C/C++ systems code or Android were found at repo scale.

## 3. Reproduction-test generation before fixing

### Takeaway
Generating an issue-reproducing (fail-to-pass) test is hard: about 23–33% success on current benchmarks. Even so, such tests are valuable as a *patch filter*: SWT-bench reports they roughly double SWE-agent's precision. A harness should try to write a reproduction test first and use it as a gate. When the test can't be made to fail on the original code, the harness should fall back rather than trust it.

### Cited Findings
- **SWT-Bench (Mündler et al., NeurIPS 2024, peer-reviewed).** Turns SWE-bench into a test-generation benchmark. A test "reproduces" the issue if it fails before the golden patch and passes after (F→P).
  - Code agents (SWE-agent) beat non-agent test-generation methods.
  - The SWE-Agent+ variant with execution feedback did much better than plain SWE-agent.
  - Filtering patches to those that make a self-generated failing test pass **doubles SWE-agent's precision**.

  [arXiv 2406.12952](https://arxiv.org/abs/2406.12952v2); [NeurIPS proceedings](https://proceedings.neurips.cc/paper_files/paper/2024/hash/94f093b41fc2666376fb1f667fe282f3-Abstract.html)
- **TDD-Bench Verified (IBM, arXiv 2412.02883).** 449 issues derived from SWE-bench Verified. A test must fail on the old code, pass on the new code, and cover the changed code. Best fail-to-pass rate: GPT-4o at 23.6% (Auto-TDD). [arXiv 2412.02883](https://arxiv.org/abs/2412.02883)
- **Otter / Otter++ (IBM, arXiv 2502.05368).** Generates tests from the issue text before any fix exists. Its tests can be used to trade precision for recall on SWE-bench Verified leaderboard submissions. Its exact F→P figures were not retrieved. [arXiv 2502.05368](https://arxiv.org/html/2502.05368v2)
- **Issue2Test (arXiv 2503.16320).** Steps: gather context, including project test guidelines; generate a test; iteratively refine it using the failure *reason* (does it fail for the issue's reason?). Reproduces 32.9% of SWT-bench-lite issues, 16.3% relative over the best prior method. [arXiv 2503.16320](https://arxiv.org/html/2503.16320v2)
- **Agentless** (abstract-level, not re-fetched) generates reproduction tests and uses them, plus existing regression tests, to filter and rank sampled patches. [arXiv 2407.01489](https://arxiv.org/abs/2407.01489)
- **SWE-agent (Yang et al., NeurIPS 2024)** (abstract-level, not re-fetched). Its agent-computer interface prompts the agent to first create a script that reproduces the bug, then fix it, then rerun the script. It introduced the ACI ideas: a windowed file viewer, a linting edit command that rejects syntax errors, and concise search output. [arXiv 2405.15793](https://arxiv.org/abs/2405.15793)

### Inferences
- **Harness pattern.**
  1. Write `repro_<issue>` as a test or script.
  2. *Run it on unmodified code and require that it fails* for the stated reason (check the assertion or error message, as Issue2Test does).
  3. Only then edit.
  4. After the edit, require that repro passes and the existing tests still pass.

  If step 2 fails after k attempts, mark the repro as untrusted and do not use it as a gate.
- Since F→P success is only about 25–33%, repro tests should be a *ranking signal* when many candidates exist, not a hard requirement.

### Gaps
- No clean ablation quantifying "repro-first vs no-repro" on end-to-end resolve rate for a single agent, with the same model and budget, was found this session.

## 4. Patch validation and selection; test-time scaling

### Takeaway
Sampling many candidates raises coverage far above single-shot success (CodeMonkeys: 69.8% oracle vs 57.4% selected). Selection is now the main lever. The strongest selectors are *hybrid*: execution-based signals (generated tests, regression tests) combined with execution-free LLM judging. R2E-Gym reports that hybrid verification beats either alone (about 42–43% each vs 51%). Tree search (SWE-Search) gives about 23% relative improvement.

### Cited Findings
- **CodeMonkeys (Ehrlich et al., Stanford, arXiv 2501.14723, Jan 2025, preprint).** Scales compute serially (more iterations per trajectory) and in parallel (more trajectories).
  - Resolves 57.4% of SWE-bench Verified for about $2,300 total.
  - Coverage: 69.8% (oracle) vs 45.8% random selection, so selection closes about half the gap.
  - The selector combines voting over model-written tests with a final multi-turn selection trajectory.
  - Selecting over an ensemble of top leaderboard submissions reached 66.2%.

  [arXiv 2501.14723](https://arxiv.org/abs/2501.14723); [blog](https://scalingintelligence.stanford.edu/blogs/codemonkeys)
- **R2E-Gym (Jain et al., arXiv 2504.07164; listed at NeurIPS 2025 and COLM 2025 per sources).** Compares execution-based verifiers (generated tests) with execution-free ones (an LLM scoring trajectories).
  - Test-based verifiers have low distinguishability; execution-free verifiers are biased toward stylistic features.
  - Each alone plateaus at about 42–43%; the hybrid reaches 51% on SWE-bench Verified with an open-weight 32B agent. Its base pass@1 was 34.4%.

  [arXiv 2504.07164](https://arxiv.org/abs/2504.07164v1); [GitHub](https://github.com/ServiceNow/R2E-Gym)
- **SWE-Search (Antoniades et al., ICLR 2025, peer-reviewed).** MCTS over agent actions, with a Value Agent (numeric plus qualitative feedback) and a Discriminator Agent (multi-agent debate for the final pick). Reports a 23% relative improvement across five models vs agents without MCTS on SWE-bench (Lite in some versions), with gains increasing with deeper search. [arXiv 2410.20285](https://arxiv.org/abs/2410.20285); [ICLR](https://proceedings.iclr.cc/paper_files/paper/2025/hash/a1e6783e4d739196cad3336f12d402bf-Abstract-Conference.html); [code: moatless-tree-search](https://github.com/aorwall/moatless-tree-search)
- **SWT-Bench:** self-generated failing tests used as a filter double SWE-agent's precision (see §3). [arXiv 2406.12952](https://arxiv.org/abs/2406.12952v2)
- **CodeT:** code–test dual agreement as a ranking signal (see §1). [arXiv 2207.10397](https://arxiv.org/abs/2207.10397)

### Inferences
- **Harness design: an optional "best-of-N" mode.**
  1. Run N independent rollouts, possibly at different temperatures or with different models.
  2. Dedupe patches by normalized diff.
  3. Run the regression tests and any repro test.
  4. Cluster candidates by test behavior and vote.
  5. Break ties with an LLM-judge that sees the diff and the test results.

  Keep a cost meter: CodeMonkeys-scale budgets (about $2,300 for 500 issues, roughly $4.60 per issue) are far above the single-shot cost.
- Don't rely on an execution-free judge alone; it rewards style. Don't rely on generated tests alone; they often fail to tell candidates apart.
- For a local-model setup (Qwen 27B class), parallel sampling plus a hybrid verifier is the most proven way to close the gap to frontier models (R2E-Gym's 32B result).

### Gaps
- No found study quantifies LLM-as-judge patch accuracy against human review on non-Python or systems code.
- How these selection methods behave when no test suite exists (common in AOSP-style builds) is not covered.

## 5. Debugging with real tools: debuggers, logs, crash triage, Android

### Takeaway
Giving agents pdb helps strong models on hard, real repo tasks. In debug-gym, Claude 3.7 Sonnet went from 37.2% to 48.4–52.1% on SWE-bench Lite, and o1-preview from 10.7% to 30.2%. It does not help, and can hurt, on simple tasks or with weak models, which issue pdb commands "without a clear strategy." Delaying debugger access until after a few failed attempts (debug(5)) was often best. On mobile crashes, runtime logs are a measurable signal: removing the log agent dropped root-cause accuracy from 65.7% to 52.1% in one industrial study.

### Cited Findings
- **debug-gym (Microsoft Research, arXiv 2503.21557, Mar 2025, preprint; open source).**
  - Tools: `eval` (run the entrypoint or tests), `view`, `pdb`, `rewrite` (line-range replace), `listdir`.
  - Benchmarks: Aider (133 exercises), Mini-nightmare (10 hand-crafted buggy files), SWE-bench Lite (300).
  - SWE-bench Lite success, rewrite → debug → debug(5):

    | Model | rewrite | debug | debug(5) |
    |---|---|---|---|
    | Claude 3.7 Sonnet | 37.2 | 48.4 | 52.1 |
    | o1-preview | 10.7 | 30.2 | 30.8 |
    | o3-mini | 8.5 | 22.1 | 19.8 |
    | GPT-4o | 19.1 | 17.2 | 23.6 |
    | Llama-3.3-70B | 2.4 | 4.0 | 4.8 |

  - On Aider the debugger gave no gain or a slight loss; for example, GPT-4o went from 76.4 to 69.7.
  - Authors' diagnosis: models "lack necessary knowledge of how to properly use the interactive debugging tools," issue pdb commands "without a clear strategy," and there is scarce training data for sequential decision-making.

  [arXiv HTML](https://arxiv.org/html/2503.21557); [MSR blog](https://www.microsoft.com/en-us/research/blog/debug-gym-an-environment-for-ai-coding-tools-to-learn-how-to-debug-code-like-programmers); [Simon Willison summary](https://simonwillison.net/2025/Mar/31/debug-gym/)
- **LDB** (see §1) is effectively an automated "breakpoint at every basic block" trace. It shows that intermediate variable state is an effective feedback signal at function level. [arXiv 2402.16906](https://arxiv.org/abs/2402.16906)
- **Crash Report Enhancement with LLMs (arXiv 2509.13535, Sept 2025, preprint).** 492 Java crash reports. LLM-enhanced reports raise Top-1 problem localization from 10.6% to 40.2–43.1%. The agentic call-graph-walking variant gave slightly better root-cause analysis (35.16% vs 34.35%) and repair suggestions (30.28% vs 27.24%) than single-shot. [arXiv 2509.13535](https://arxiv.org/abs/2509.13535v1)
- **Holmes (arXiv 2606.21963, 2026, preprint).** Multimodal multi-agent diagnosis of mixed-language mobile crashes at industrial scale. Reports 87.6% function accuracy and 65.7% root-cause accuracy on 73 cases. Removing the log agent drops root cause to 52.1%. The dataset is small. [arXiv 2606.21963](https://arxiv.org/pdf/2606.21963)
- **CrashTracker (arXiv 2408.12070, 2024).** Static analysis plus an LLM for Android *framework-specific* crash fault localization; MRR 0.91. [arXiv 2408.12070](https://www.arxiv.org/pdf/2408.12070)
- **"Blueprint First, Model Second" (arXiv 2508.02721, preprint).** A production Android crash-triage workflow. A deterministic blueprint orchestrates an LLM root-cause step, then suspect-commit ranking. A guard refuses to emit a draft when blame ranking finds no candidate commit, to prevent invented causes. [arXiv 2508.02721](https://arxiv.org/pdf/2508.02721)
- **Exploring LLMs on environment-related crash bugs (arXiv 2312.10448)** covers localizing and repairing crashes caused by the environment or configuration rather than code. [arXiv 2312.10448](https://arxiv.org/pdf/2312.10448)

### Inferences
- **What to copy.**
  - Make the debugger an *optional, gated* tool, offered after k failed edit-and-test cycles (debug(5) pattern), not from turn 1.
  - Wrap pdb, gdb or lldb in a non-interactive, batch-style tool: "set breakpoint at file:line, run the command, dump locals and stack," returning bounded text. This avoids aimless step-by-step use.
  - Include a short "debugging playbook" in the tool description, since the authors blame missing know-how.
  - For logs: provide filtered retrieval (by tag, PID or time window around the crash; logcat `-b crash`, tombstones, ANR traces) rather than dumping raw logs.
- For AAOS/Android, the strongest evidence-backed pattern is a deterministic triage pipeline (collect logs, extract the stack, map frames to source and commits) with an LLM at the reasoning steps, plus a refusal guard when the evidence is missing (Blueprint First). No end-to-end benchmark of logcat-driven automatic patching was found.

### Gaps
- No peer-reviewed benchmark of gdb or lldb use by agents on C/C++ was found. debug-gym is Python and pdb only.
- No benchmark was found for AOSP or system-level (native, HAL, SELinux) agentic debugging.
- The 2025–2026 follow-ups to debug-gym, such as training models on debugging trajectories, were not retrieved this session.

## 6. Classic LLM-era APR context (ChatRepair, RepairAgent, ITER) and what carried over

### Takeaway
Pre-SWE-bench APR established the core loop that today's agents use: conversational repair with test-failure feedback (ChatRepair), an autonomous agent with FL, search and validation tools (RepairAgent), and iterative repair with re-localization (ITER). The main carry-over is that test-failure feedback is the strongest signal. A further one is that multi-line and multi-file bugs need agentic exploration, while single-line bugs suit cheap conversational loops.

### Cited Findings
- **RepairAgent (Bouzenia, Devanbu, Pradel; arXiv 2403.17134; ICSE 2025).** An autonomous GPT-3.5 agent with tools for reading code, searching, FL info, running tests, and a finite-state machine guiding its phases.
  - Fixes 164 Defects4J bugs (74 on v1.2, 90 on v2.0), 39 of them not fixed by prior work.
  - About 270K tokens, or about $0.14 per bug at the GPT-3.5 pricing of the time.
  - Successful fixes used about 21K tokens vs about 315K for failures (secondary summary).
  - ChatRepair is better on single-line bugs; RepairAgent is better on multi-line and multi-file bugs.

  [arXiv 2403.17134](https://arxiv.org/abs/2403.17134v2); [GitHub](https://github.com/sola-st/RepairAgent)
- **ChatRepair (Xia & Zhang, ISSTA 2024)** (abstract-level, not re-fetched). A conversational loop that feeds failing-test names and error messages back to the model, and reuses plausible patches to ask for alternatives. Reported 162 of 337 Defects4J bugs fixed at about $0.42 per bug; RepairAgent's README lists ChatRepair at 162. [arXiv 2304.00385](https://arxiv.org/abs/2304.00385); [RepairAgent README](https://github.com/sola-st/RepairAgent)
- **ITER (Ye & Monperrus, ICSE 2024)** (abstract-level, not re-fetched). Iterative neural repair that re-runs fault localization and repair on partial patches, so multi-location bugs can be fixed step by step. [arXiv 2304.12015](https://arxiv.org/abs/2304.12015)
- **HAFixAgent (arXiv 2511.01047, Nov 2025, preprint)** adds history-awareness: git blame and commit history as context for repair agents. Its numbers were not retrieved. [arXiv 2511.01047](https://arxiv.org/html/2511.01047v1)

### Inferences
- **Carry-overs for a CLI harness.**
  1. Always return failing test names, assertion messages and tracebacks to the model verbatim.
  2. Track "plausible but rejected" patches, so the model is asked for genuinely different alternatives instead of re-proposing them.
  3. Use cost asymmetry as a signal: RepairAgent's failures used about 15x more tokens than its successes. An early-stop or step-budget heuristic, such as stopping after X tokens with no test progress, saves money.
  4. Offer git history and blame tools (HAFixAgent, Blueprint First), which are cheap and relevant for regressions.
- Defects4J results (Java, function-level, mostly single-hunk) overstate how ready these methods are for large multi-module repos.

### Gaps
- The cost and success numbers for ChatRepair and ITER were not re-verified this session.
- The current (2026) SOTA on Defects4J for agentic systems was not retrieved.
