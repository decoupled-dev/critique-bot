# SWE agents, agent-computer interfaces, and the SWE-bench family

Notes compiled 2026-11-27. Each finding is tagged **[peer-reviewed]**, **[preprint]** (arXiv, not yet confirmed at a venue) or **[vendor]** (a model card, blog or leaderboard claim from the system's own makers). Items marked **(unverified this session)** come from prior knowledge, with the primary link given. They were not re-fetched, so a writer should treat their numbers as tentative.

## Q1. SWE-agent (ACI) and mini-SWE-agent: which interface choices mattered, and by how much?

### Takeaway
In the 2024 ablations, the interface was worth more than the model. Of the components ablated, a dedicated edit command had the biggest effect (-7.7 pts without it). Next came summarized search (-6.0 with iterative search), a 100-line windowed viewer (-5.3 for the full file, -3.7 for 30 lines), linting on edit (-3.0 without it) and truncating history to the last 5 observations (-3.0 with full history). By 2025-26 frontier models had absorbed most of that need, so a ~100-line bash-only loop (mini-SWE-agent) reaches >74% on Verified. For small models the ACI lessons still apply.

### Cited Findings
- SWE-agent with GPT-4 Turbo scored 12.47% on full SWE-bench ($1.59 per instance) and 18.00% on Lite. With Claude 3 Opus it scored 10.46% (full) and 13.00% (Lite). RAG baselines scored 1.31-4.33%. A shell-only agent with GPT-4 Turbo scored 11.00% on Lite, or 7.33% without a demonstration. [preprint, arXiv v3 Nov 2024; widely reported as NeurIPS 2024, but the venue was not confirmed on the page] — [SWE-agent paper](https://arxiv.org/html/2405.15793v3)
- Ablations on SWE-bench Lite with GPT-4 Turbo (default = 18.0%) — [SWE-agent paper](https://arxiv.org/html/2405.15793v3):
  - Editor: edit with linting 18.0; **edit without linting 15.0 (-3.0)**; **no edit command 10.3 (-7.7)**
  - Search: **summarized 18.0**; **iterative (paged, grep-like next/prev) 12.0 (-6.0)**; no search 15.7 (-2.3). Iterative search did worse than no search.
  - File viewer: **100 lines 18.0**; **30 lines 14.3 (-3.7)**; **full file 12.7 (-5.3)**
  - Context: **last 5 observations, older ones collapsed, 18.0**; **full history 15.0 (-3.0)**; no demonstration 16.3 (-1.7)
- The "empty-output message" idea (telling the model "your command ran successfully and did not produce any output" instead of returning nothing) is one of the paper's ACI design principles. The ablation table has no separate number for it. — [SWE-agent paper](https://arxiv.org/html/2405.15793v3)
- mini-SWE-agent's design: bash is the only tool, and it does not use the model's tool-calling API, so it works with "literally any model". It keeps a linear message history, so the trajectory equals the prompt. Each action runs as an independent `subprocess.run`, with no persistent shell, which makes it easy to swap in `docker exec` for sandboxing. The agent class is about 100 lines of Python. It claims >74% on SWE-bench Verified with a frontier model. [vendor/repo] — [mini-SWE-agent repo](https://github.com/SWE-agent/mini-swe-agent)
- swebench.com runs a "Bash Only" leaderboard view, where every model uses the same mini-SWE-agent scaffold. This lets the site compare models with the scaffold held fixed. — [swebench.com](https://www.swebench.com/)

### Inferences
- What to copy for a CLI: (a) an edit tool that lints or syntax-checks and rejects broken edits; (b) search tools that return a compact summary (files plus match counts, capped) instead of paged raw output; (c) a bounded file view, not a full-file dump, for small models; (d) collapsing or truncating old observations; (e) never returning empty output, always a confirmation string.
- What to avoid: paged, iterative search interfaces. They were worse than giving the agent no search tool at all.
- The two results, the 2024 ablations and mini-SWE-agent's >74%, point the same way. Scaffold complexity matters more the weaker the model. A harness aimed at ~30B local models should keep the ACI guardrails, while the core loop can stay minimal and bash-centric.

### Gaps
- No ablation was found that isolates the empty-output message.
- No re-run of the SWE-agent ablations on 2025-26 models was found, so it is unknown which guardrails still help strong models.
- The live Bash-Only leaderboard rows could not be extracted, because the page was truncated in fetch.

## Q2. OpenHands / CodeAct: findings and current architecture

### Takeaway
CodeAct (ICML 2024) found that executable Python as the action space beat JSON or text tool calls by up to 20% in success rate across 17 LLMs. OpenHands grew out of that idea. In late 2025 it was rebuilt as the "Software Agent SDK" (MLSys 2026), built around an event-sourced state, sandboxed and portable runtimes, and pluggable tools and memory.

### Cited Findings
- CodeAct uses executable Python code as a unified action space and reaches "up to 20% higher success rate" than JSON or text actions. The authors evaluated 17 LLMs on API-Bank and a newly curated benchmark (M3ToolEval in the paper). [peer-reviewed, ICML 2024] — [CodeAct](https://arxiv.org/abs/2402.01030)
- The OpenHands Software Agent SDK is "a complete architectural redesign of the agent components" of OpenHands. Its features are sandboxed execution, local-to-remote execution portability, REST/WebSocket services, lifecycle control, model-agnostic multi-LLM routing, built-in security analysis and extensible tools and memory. It reports "negligible event-sourcing overhead". It also reports that production data shows V1 substantially reduces system-attributable failures compared with V0. [peer-reviewed, MLSys 2026] — [OpenHands SDK paper](https://arxiv.org/abs/2511.03690)
- When Nebius ran Qwen3-Coder-30B-A3B under OpenHands, it needed tool-call post-processing, because the 30B model struggled to format OpenHands tool calls and the 480B model did not. [vendor/blog] — [Nebius](https://nebius.com/blog/posts/openhands-trajectories-with-qwen3-coder-480b)

### Inferences
- Event-sourcing (an append-only event log that holds all state) gives a CLI replay, resume, forking and audit for free. It is worth copying.
- The CodeAct result and the Nebius tool-format failures point the same way: structured JSON tool calling is a weak point for small models. A harness should either accept free-text or code actions or repair malformed tool calls.

### Gaps
- No specific benchmark numbers from the OpenHands SDK paper were extracted. Only its abstract was read.
- The condenser and memory design was not detailed in the material read.

## Q3. Agentless and the "do we need an agent loop?" question

### Takeaway
A fixed localize, repair, validate pipeline matched or beat 2024 agents at a fraction of the cost (32.0% on Lite for $0.70). Kimi-Dev later showed that Agentless-style training gives open models strong skill priors (60.4% on Verified), and that those priors transfer to agent mode with little fine-tuning.

### Cited Findings
- Agentless scored 32.00% (96 of 300) on SWE-bench Lite at $0.70 per issue. The paper called this the highest performance and lowest cost among open-source agents at the time. It uses three phases: localization (hierarchical, from file to function to edit location), repair (sampling candidate diffs) and patch validation (generated reproduction tests plus regression tests, then reranking). The LLM never decides future actions or operates complex tools. [preprint, arXiv Oct 2024] — [Agentless](https://arxiv.org/abs/2407.01489)
- The Agentless authors manually classified the Lite issues and removed those that contained an exact ground-truth patch or had insufficient or misleading descriptions. What remained became SWE-bench Lite-S. — [Agentless](https://arxiv.org/abs/2407.01489)
- Kimi-Dev-72B (base model Qwen2.5-72B, released June 16 2025) scored 60.4% on SWE-bench Verified with an Agentless-style workflow, the top workflow-based result at the time. Training stages: mid-training, cold-start, RL and test-time self-play. After SFT on 5k public trajectories it reached 48.6% pass@1 as a SWE-agent, roughly matching Claude 3.5 Sonnet (241022). [peer-reviewed, ICLR 2026 poster] — [Kimi-Dev paper](https://arxiv.org/abs/2509.23045), [repo](https://github.com/MoonshotAI/Kimi-Dev), [ICLR](https://iclr.cc/virtual/2026/poster/10006967)
- SWE-RL (Meta, Wei et al. 2025) used rule-based RL with a patch-similarity reward on GitHub PR data to train Llama3-SWE-RL-70B, which scored about 41.0% on Verified using an Agentless-mini scaffold **(unverified this session)** — [SWE-RL](https://arxiv.org/abs/2502.18449)

### Inferences
- When the task is "fix this issue, tests exist", a deterministic pipeline is cheaper and more predictable, and it suits small models because each step is a narrow, single-turn prompt. Agent loops pay off when the environment needs exploration: building, running, debugging, unknown repo layout or terminal tasks (see Terminal-Bench).
- A CLI could offer a "pipeline mode" (localize, propose N patches, run tests, rerank) next to the open agent loop. This is especially useful for ~30B local models.

### Gaps
- No direct 2026 head-to-head was found comparing Agentless and agent loops for the same small model.

## Q4. Other research systems and open-model training (AutoCodeRover, SpecRover, Moatless, CodeR, SWE-Gym, SWE-smith, Devstral, OpenHands LM, Qwen)

### Takeaway
Two lines of work stand out. One adds structure-aware retrieval (AST search, SBFL, specification inference) to cut cost and improve localization. The other adds synthetic task environments (SWE-Gym, SWE-smith) plus RL, and this is what took open 24-32B models from about 20% (2024) to about 40% (mid-2025) and about 68-77% (vendor claims, Dec 2025 to Apr 2026) on Verified.

### Cited Findings
- **AutoCodeRover** offers AST-level code search APIs (search_class, search_method_in_class and others), plus optional spectrum-based fault localization (SBFL) when tests are available. Reported results vary by paper version: 22.33% Lite / 15.95% full (v2); 19% Lite with a 4-minute limit at about $0.43 per issue (v3). Using SBFL to set context raised results from 16% to 20% on Lite in a single run. [peer-reviewed, ISSTA 2024; numbers differ across arXiv versions] — [AutoCodeRover](https://arxiv.org/abs/2404.05427v3)
- **SpecRover** builds on AutoCodeRover and adds specification (intent) inference plus a reviewer agent. It reports 19.3% on full SWE-bench and 31% on Lite at $0.65 per issue, with more than 50% relative improvement over AutoCodeRover on full. [preprint] — [SpecRover](https://arxiv.org/abs/2408.02232v2)
- **CodeR** is a multi-agent system with task graphs. It reported about 28.3% on Lite in mid-2024 **(unverified this session)** — [CodeR](https://arxiv.org/abs/2406.01304)
- **Moatless Tools** is a lean, search-and-edit-focused, non-agentic-loop toolset known for low cost per issue on Lite **(unverified this session)** — [repo](https://github.com/aorwall/moatless-tools)
- **SWE-Gym** provides real Python task environments. Fine-tuning 32B models on SWE-Gym trajectories, then adding a trained verifier for best-of-n, reached 32.0% on Verified (+11.4 pts absolute) and 26.0% on Lite. The paper presented this as open-weight state of the art at the time. [peer-reviewed, ICML 2025 per prior knowledge; venue not re-checked] — [SWE-Gym](https://arxiv.org/html/2412.21139v2), [verifier model](https://huggingface.co/SWE-Gym/OpenHands-32B-Verifier)
- **SWE-smith** generated 50k task instances from 128 repos, an order of magnitude more than earlier datasets, at hundreds to thousands of instances per codebase. SWE-agent-LM-32B scored 40.2% pass@1 on Verified, state of the art among open models at release. [preprint, Apr 2025] — [SWE-smith](https://arxiv.org/abs/2504.21798)
- **OpenHands LM 32B v0.1** is fine-tuned from Qwen2.5-Coder-32B-Instruct using SWE-Gym-style RL and scored 37.2% on Verified. [vendor] — [model card](https://huggingface.co/OpenHands/openhands-lm-32b-v0.1)
- **Devstral Small 2 (24B, Apache 2.0, 256K context)** scored 68.0% on Verified, and the larger Devstral 2 scored 72.2% (Mistral, Dec 9 2025, launched with the Mistral Vibe CLI). No independent evaluation was found. [vendor] — [Mistral](https://mistral.ai/news/devstral-2-vibe-cli/); there is also a Devstral fine-tuning report — [arXiv 2509.25193](https://arxiv.org/html/2509.25193v1)
- **Qwen3-Coder-30B-A3B**: Nebius measured 50.0% Pass@1 under OpenHands v0.54.0 with 500 max turns, on a 484-issue Verified subset. Its fine-tune (SWE-rebench-openhands-Qwen3-30B-A3B) scored 50.3%. An aggregator lists 60.4%, with no scaffold stated. A third-party fine-tune, "Open-SWE-Agent", claims 61.7%. [vendor/third party] — [Nebius](https://nebius.com/blog/posts/openhands-trajectories-with-qwen3-coder-480b), [Nebius model](https://hf-cn0.pages.dev/nebius/SWE-rebench-openhands-Qwen3-30B-A3B), [Qwen3-Coder blog](https://qwenlm.github.io/blog/qwen3-coder/)
- **Qwen3.6-27B (dense, Apr 22 2026)**, per its official card: SWE-bench Verified 77.2, SWE-bench Pro 53.5 (on a Qwen-refined public set), SWE-bench Multilingual 71.3, Terminal-Bench 2.0 59.3. The SWE-bench runs used "an internal agent scaffold with bash and file-edit tools", temperature 1.0, top_p 0.95 and 200K context. Terminal-Bench used Harbor/Terminus-2 with a 3-hour timeout, 256K context, averaged over 5 runs. [vendor] — [Qwen3.6-27B card](https://huggingface.co/Qwen/Qwen3.6-27B)
- **Qwen3.6-35B-A3B (MoE, 3B active, Apr 2026)**: reported 73.4 on Verified and 51.5 on Terminal-Bench 2.0. These numbers come from third-party coverage and mirrors, not checked against the official card. [vendor via third party] — [NYU Shanghai RITS](https://rits.shanghai.nyu.edu/ai/qwen3-6-35b-a3b-alibaba-open-sources-a-frontier-class-agentic-coder/), [Alibaba Cloud blog](https://www.alibabacloud.com/blog/603043)

### Inferences
- **Scores of ~20-35B open models by scaffold (Verified):** SWE-Gym 32B with OpenHands plus a verifier, 32.0% (2024-25). OpenHands LM 32B with OpenHands, 37.2%. SWE-agent-LM-32B with SWE-agent, 40.2%. Qwen3-Coder-30B-A3B with OpenHands, about 50%. Devstral Small 2 (24B), 68% (vendor). Qwen3.6-35B-A3B, 73.4% (vendor). Qwen3.6-27B with an internal bash plus file-edit scaffold, 77.2% (vendor). Every 2026 number is vendor-reported, on a benchmark OpenAI now considers contaminated (see Q5).
- **Scaffolds that suit small models:** (1) the scaffold the model was trained on. SWE-agent-LM was trained on SWE-agent trajectories, OpenHands LM on OpenHands, Devstral on OpenHands and Mistral Vibe, Kimi-Dev on Agentless. A model run in a different scaffold usually loses points. (2) A minimal bash plus file-edit tool set, which Qwen uses and mini-SWE-agent shows to work. (3) Tolerant tool-call parsing and repair. (4) Best-of-n with a verifier or tests (SWE-Gym, +11.4 pts).
- For a CLI targeting local ~27-35B models, the cheapest large win is to make the tool schema match what the target model was RL-trained on (str_replace-style editor plus bash), and to add a verifier or test-rerank loop.

### Gaps
- No independent (non-vendor) Verified or Pro numbers were found for Devstral Small 2 or Qwen3.6 under a common scaffold.
- Moatless Tools, CodeR and SWE-RL numbers were not re-verified.
- The current top open-weight entries on the official swebench.com leaderboard could not be extracted, because the page was truncated.

## Q5. SWE-bench variants and contamination and quality critiques

### Takeaway
SWE-bench Verified is now widely considered saturated and contaminated. OpenAI stopped reporting it in Feb 2026. SWE-bench Pro (Scale) and Terminal-Bench 2.0 are the current headline benchmarks, but each has its own quality critiques. Scores depend heavily on the harness: the same model differs by up to about 8 pts across scaffolds on Terminal-Bench.

### Cited Findings
- **SWE-bench+ (Aleithan et al., Oct 2024):** 32.67% of SWE-Agent+GPT-4's "successful" patches were solution leakage, with the fix present in the issue or its comments. 31.08% passed only because of weak tests. After filtering, the resolution rate fell from 12.47% to 3.97%. [preprint] — [SWE-bench+](https://arxiv.org/abs/2410.06992)
- **OpenAI, "Why we no longer evaluate SWE-bench Verified" (Feb 23 2026):** OpenAI audited 138 problems that o3 failed to solve consistently and found that 59.4% had material problems. Of those, 35.5% had overly strict tests that reject correct solutions, 18.8% tested unspecified functionality and 5.1% had other issues. Every frontier model tested could reproduce gold patches or verbatim problem details for some tasks. GPT-5.2 solved 31 "nearly impossible" tasks, and its chain of thought recalled release notes. The state of the art moved only from 74.9% to 80.9% in six months. OpenAI recommends reporting SWE-bench Pro (public) instead. [vendor] — [OpenAI](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/)
- **SWE-bench Pro (Scale AI, Sep 2025):** The public set has 731 instances drawn from copyleft (for example, GPL) repos as a legal deterrent to training on them. A held-out set and a commercial set from private startup codebases are also kept. At launch, GPT-5 scored 23.3% and Claude Opus 4.1 scored 23.1%, against more than 70% on Verified. The commercial set topped out at 17.8% or below. [preprint/vendor] — [SWE-bench Pro paper](https://arxiv.org/html/2509.16941v2), [leaderboard](https://scale.com/leaderboard/swe_bench_pro_public), [blog](https://scale.com/blog/swe-bench-pro)
- **The critique of Pro:** Epoch AI rates SWE-bench Pro "Flawed". It cites audits estimating that 30% or more of tasks are broken, including one where 83 of 100 sampled public tasks had issues. Separately, Qwen "corrected some problematic tasks" in the public Pro set before reporting. — [Epoch AI](https://epoch.ai/benchmarks/swe-bench-pro/review), [Qwen3.6-27B card](https://huggingface.co/Qwen/Qwen3.6-27B)
- **Terminal-Bench 2.0 (Jan 2026 paper):** 89 tasks, each verified by three human reviewers. The authors built Terminus 2 as a neutral harness. At publication, frontier systems solved less than 65%. [preprint] — [Terminal-Bench 2.0](https://arxiv.org/abs/2601.11868v1)
- **Terminal-Bench harness sensitivity:** Claude Opus 4.6 scored about 74.9% under Terminus-KIRA and 66.5% under another harness (an analysis of 27 submissions, Feb 2026). Vals.ai archived TB2 as saturated by June 2026, with GPT 5.5 on Terminus 2 at 73.20%. — [Simon Willison gist](https://gist.github.com/simonw/3bff274abcbbbf8766e9437a542db248), [Vals.ai](https://www.vals.ai/benchmarks/terminal-bench-2), [Snorkel leaderboard](https://snorkel.ai/leaderboard/terminal-bench-2-0/)
- **Other variants (unverified this session):**
  - SWE-bench Multimodal: JS and visual issues; agents tuned for Python transferred poorly. — [arXiv 2410.03859](https://arxiv.org/abs/2410.03859)
  - SWE-bench-Live: continuously refreshed, post-cutoff issues to resist contamination. — [arXiv 2505.23419](https://arxiv.org/abs/2505.23419)
  - SWE-bench-java. — [arXiv 2408.14354](https://arxiv.org/abs/2408.14354)
  - Multi-SWE-bench (ByteDance; Java, TS, JS, Go, Rust, C, C++). — [arXiv 2504.02605](https://arxiv.org/abs/2504.02605)
  - SWE-PolyBench (Amazon; Java, JS, TS, Python). — [arXiv 2504.08703](https://arxiv.org/abs/2504.08703)
  - SWE-bench Multilingual appears on swebench.com, and Qwen reports 71.3 on it. — [swebench.com](https://www.swebench.com/)
- **Original SWE-bench Lite and Full:** the Agentless authors found Lite issues with leaked solutions or insufficient specs, and built Lite-S without them. — [Agentless](https://arxiv.org/abs/2407.01489)

### Inferences
- For evaluating a CLI in late 2026: report SWE-bench Pro public (noting the known broken tasks), Terminal-Bench 2.0 on your own harness compared against Terminus-2 with the same model, and a fresh-issue set (SWE-bench-Live or similar). Verified is still useful as a cheap regression check, not as a headline claim.
- Harness deltas of 5-8 pts on the same model mean a harness builder can show real value on Terminal-Bench by holding the model fixed and swapping scaffolds.
- Weak tests and leakage mean any internal eval should include hidden or regression tests, and should check for patches copied from the issue text.

### Gaps
- Exact per-variant numbers for Multimodal, Live, Java, Multi-SWE-bench and PolyBench were not verified this session.
- The current Scale SWE-bench Pro leaderboard (late 2026) was not fetched, so the latest top scores are unknown.
- The official tbench.ai leaderboard was not checked directly. The Snorkel listing includes model names that could not be verified.
