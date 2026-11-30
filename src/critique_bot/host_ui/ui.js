// SPDX-License-Identifier: Apache-2.0
// The crit host page: projects, agents, and a conversation that reads like crit's terminal.
// Model and tool text is shown with textContent (md.js builds nodes), never as HTML.
"use strict";

const { render: renderMarkdown, codeView, copyButton, el: mk } = window.CritMD;
const $ = (id) => document.getElementById(id);
const MODES = ["ask", "edits", "auto", "plan"];
const SLASH = [
  ["/mode", "ask | edits | auto | plan", "set the permission mode"],
  ["/plan", "", "plan first, then approve (mode plan)"],
  ["/auto", "", "let edits and commands run (mode auto)"],
  ["/ask", "", "approve edits and commands (mode ask)"],
  ["/undo", "", "restore the files the last task changed"],
  ["/stop", "", "stop the running task"],
  ["/fork", "", "copy this conversation into a new agent"],
  ["/clear", "", "clear the view (the session keeps its history)"],
  ["/details", "", "show or hide tool details (Ctrl+O)"],
  ["/files", "", "open the file browser"],
  ["/changes", "", "open the project's changes"],
  ["/new", "", "a new agent"],
  ["/help", "", "the shortcuts"],
];

const state = {
  token: "", link: {}, health: {}, project: "", agent: "", info: null, stream: null,
  seen: new Set(), answered: new Set(), lastSeq: 0, details: localStorage.getItem("crit-details") === "1",
  task: null, todos: [], history: JSON.parse(localStorage.getItem("crit-history") || "[]"), historyAt: -1,
  usage: { prompt: 0, completion: 0, lastPrompt: 0 }, agents: [], panelTab: "todos", filesPath: "",
  suggest: { items: [], index: 0, kind: "", start: 0 }, replaying: false,
};

// ------------------------------------------------------------------ helpers

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const short = (text, n) => { const s = String(text || "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const kTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n || 0));
function ago(iso) {
  const t = Date.parse(iso || "");
  if (!t) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
function elapsed(ms) {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

// ------------------------------------------------------------------ the token and the API

function takeToken() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("token")) sessionStorage.setItem("crit-token", params.get("token"));
  state.link = { project: params.get("project") || "", agent: params.get("agent") || "" };
  state.token = sessionStorage.getItem("crit-token") || "";
  linkTo(state.link.project, state.link.agent);  // the token leaves the address bar
}

function linkTo(project, agent) {
  const keep = new URLSearchParams();
  if (project) keep.set("project", project);
  if (agent) keep.set("agent", agent);
  history.replaceState(null, "", location.pathname + (keep.toString() ? `#${keep}` : ""));
}

async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${state.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) { showLogin("The token was not accepted."); throw new Error("unauthorized"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data.error && data.error.message) || `HTTP ${response.status}`);
  return data;
}
const projectPath = (rest) => `/v1/projects/${encodeURIComponent(state.project)}${rest}`;
const agentPath = (rest) => projectPath(`/sessions/${state.agent}${rest}`);

function showLogin(message) {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message || "";
}
function setConn(text, kind) { $("conn").textContent = text; $("conn").className = `conn ${kind || ""}`; }

// ------------------------------------------------------------------ theme

function applyTheme() {
  const theme = localStorage.getItem("crit-theme") || "system";
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
  $("theme").title = `Theme: ${theme} (click to change)`;
}
function cycleTheme() {
  const order = ["system", "light", "dark"];
  const now = localStorage.getItem("crit-theme") || "system";
  localStorage.setItem("crit-theme", order[(order.indexOf(now) + 1) % order.length]);
  applyTheme();
}

// ------------------------------------------------------------------ projects and agents

async function loadProjects() {
  const data = await api("GET", "/v1/projects");
  const select = $("project");
  select.replaceChildren(...data.projects.map((p) => el("option", { value: p.name },
    p.agents_waiting ? `${p.name}  · needs you` : p.name)));
  if (!data.projects.length) select.append(el("option", { value: "" }, "(no projects yet)"));
  if (state.project) select.value = state.project;
  return data.projects;
}

async function selectProject(name) {
  if (!name) return;
  state.project = name;
  $("project").value = name;
  localStorage.setItem("crit-project", name);
  closeAgent();
  linkTo(name, "");
  state.filesPath = "";
  await loadAgents();
  refreshPanel();
}

function dotKind(row) {
  if (row.pending && row.pending.length) return "waiting";
  if (row.state === "running") return "running";
  if (row.live) return "idle";
  return "";
}

async function loadAgents() {
  if (!state.project) return;
  const data = await api("GET", projectPath("/sessions"));
  state.agents = data.sessions.filter((row) => row.live || row.turns);
  drawAgents();
  const current = state.agents.find((row) => row.id === state.agent);
  if (current) showAgentState(current);
}

function drawAgents() {
  const filter = $("agent-filter").value.trim().toLowerCase();
  const rows = state.agents.filter((row) => !filter || (row.title || row.id).toLowerCase().includes(filter));
  $("agents").replaceChildren(...rows.map((row) => el("li", {},
    el("button", { type: "button", "aria-current": row.id === state.agent ? "true" : "false", onclick: () => openAgent(row.id),
      title: row.pending && row.pending.length ? "waiting for your answer" : (row.live ? row.state : "closed") },
      el("span", { class: `dot ${dotKind(row)}` }),
      el("span", { class: "name" }, row.title || row.id.slice(0, 15)),
      el("span", { class: "when" }, ago(row.updated || row.created))))));
  if (!rows.length) $("agents").replaceChildren(el("li", { class: "muted" }, filter ? "No match." : "No agents yet."));
}

function showAgentState(row) {
  state.info = row;
  for (const button of $("modes").querySelectorAll("button")) {
    button.setAttribute("aria-checked", button.dataset.mode === row.mode ? "true" : "false");
  }
  $("agent-role").textContent = row.agent ? `· ${row.agent}` : "";
}

// ------------------------------------------------------------------ one agent

function closeAgent() {
  if (state.stream) state.stream.abort();
  state.stream = null;
  state.agent = "";
  state.info = null;
  finishTask(null);
  $("conversation").hidden = true;
  $("composer").hidden = true;
  $("chat-head").hidden = true;
  $("status").hidden = true;
  $("requests").replaceChildren();
  $("empty").hidden = false;
  drawAgents();
}

async function openAgent(id) {
  closeAgent();
  state.agent = id;
  state.seen = new Set();
  state.answered = new Set();
  state.lastSeq = 0;
  state.todos = [];
  state.usage = { prompt: 0, completion: 0, lastPrompt: 0 };
  $("log").replaceChildren();
  $("empty").hidden = true;
  $("conversation").hidden = false;
  $("composer").hidden = false;
  $("chat-head").hidden = false;
  linkTo(state.project, id);
  try {
    const info = await api("GET", agentPath(""));
    $("agent-name").textContent = info.title || id.slice(0, 15);
    showAgentState(info);
  } catch (err) {
    $("agent-name").textContent = id.slice(0, 15);
    if (String(err.message) === "unauthorized") return;
  }
  drawAgents();
  drawUsage();
  $("message").focus();
  follow(id);
}

async function follow(id) {
  const controller = new AbortController();
  state.stream = controller;
  while (state.agent === id && !controller.signal.aborted) {
    try {
      state.replaying = state.lastSeq === 0;
      const response = await fetch(agentPath(`/events?since=${state.lastSeq}`), {
        headers: { Authorization: `Bearer ${state.token}` }, signal: controller.signal,
      });
      if (response.status === 401) { showLogin("The token was not accepted."); return; }
      if (response.status === 404) {
        note("This agent is not in this project any more (it may belong to a project or container that was removed).", "bad");
        setConn("connected", "ok");
        linkTo(state.project, "");
        return;
      }
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      setConn("connected", "ok");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let quiet = setTimeout(endReplay, 400);  // the history arrives in one burst
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const data = frame.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
          if (data) { try { onEvent(JSON.parse(data)); } catch (err) { console.warn(err); } }
        }
        clearTimeout(quiet);
        quiet = setTimeout(endReplay, 400);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setConn("reconnecting…", "bad");
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

function endReplay() {
  if (!state.replaying) return;
  state.replaying = false;
  $("conversation").scrollTop = $("conversation").scrollHeight;
  if (state.task) showStatus();
}

// ------------------------------------------------------------------ the conversation

function add(node) {
  const box = $("conversation");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  $("log").append(node);
  if (atBottom && !state.replaying) box.scrollTop = box.scrollHeight;
  return node;
}
function note(text, kind) { return add(el("li", { class: `note ${kind || ""}` }, text)); }

// A task runs from the user's message to task_finished. Its tool steps are counted, not shown
// (unless details are on, Ctrl+O), and fold into one line when it ends.
function startTask(event) {
  finishTask(null);
  state.task = { started: Date.parse(event.ts || "") || Date.now(), steps: [], open: new Map(), activity: "Thinking", diff: "" };
  if (!state.replaying) showStatus();
}

// crit's tools (tool_api.ALLOWED_TOOLS); pack tools fall back to their own name.
const VERBS = {
  read_files: "Read", list_files: "List", search_code: "Search", find_strings: "Search", find_files: "Find",
  edit_file: "Edit", write_files: "Write", apply_patch: "Patch", move_file: "Move", delete_file: "Delete",
  run_command: "Run", command_output: "Watch", command_input: "Type into", kill_command: "Stop",
  web_fetch: "Fetch", todo: "Plan", delegate: "Delegate", code_nav: "Navigate", code_history: "History",
  locate: "Locate", coverage_locate: "Locate", git_status: "Git", git_diff: "Git", git_log: "Git", git_show: "Git",
  log: "Read log", memory: "Recall", skill: "Load skill", jira: "Jira", ask_user: "Ask",
};
const ACTIVITY = {
  Read: "Reading", List: "Looking at", Search: "Searching", Find: "Finding", Edit: "Editing", Write: "Writing",
  Patch: "Patching", Move: "Moving", Delete: "Deleting", Run: "Running", Watch: "Watching", "Type into": "Typing into",
  Stop: "Stopping", Fetch: "Fetching", Plan: "Planning", Delegate: "Delegating", Navigate: "Following",
  History: "Reading history of", Locate: "Locating", Git: "Checking git", "Read log": "Reading the log",
  Recall: "Recalling", "Load skill": "Loading skill", Jira: "Reading Jira", Ask: "Asking",
};
function describe(tool, args, summary) {
  const verb = VERBS[tool] || String(tool || "tool").replace(/_/g, " ");
  const a = args || {};
  let target = a.command || a.path || a.pattern || a.query || a.symbol || a.name || a.action || "";
  if (Array.isArray(a.paths)) target = a.paths.slice(0, 3).join(", ") + (a.paths.length > 3 ? ` +${a.paths.length - 3}` : "");
  if (!target && summary) target = summary;
  return { verb, target: short(target, 90) };
}

function onToolStarted(event) {
  if (!state.task) startTask(event);
  const { verb, target } = describe(event.tool, event.arguments, event.summary);
  const step = { tool: event.tool, verb, target, ok: null, output: "", node: null };
  state.task.steps.push(step);
  state.task.open.set(event.call_id || event.tool, step);
  state.task.activity = `${ACTIVITY[verb] || verb} ${target}`.trim();
  if (event.tool === "todo") takeTodos(event.arguments);
  if (state.details) step.node = add(toolLine(step));
  updateStatus();
}

function onToolResult(event) {
  const task = state.task;
  const step = task ? task.open.get(event.call_id || event.tool) : null;
  const result = event.result && typeof event.result === "object" ? event.result : {};
  if (step) {
    step.ok = event.ok !== false;
    step.output = String(result.output || result.error || event.summary || "");
    task.open.delete(event.call_id || event.tool);
    if (step.node) { const fresh = toolLine(step); step.node.replaceWith(fresh); step.node = fresh; }
  }
  if (event.tool === "todo") takeTodos(null, String(result.output || ""));
  if (task) task.activity = "Thinking";
  updateStatus();
}

function toolLine(step) {
  const line = el("li", { class: "tool-inline" },
    el("span", { class: "verb" }, step.verb), " ", el("span", { class: "target" }, step.target),
    step.ok === false ? el("span", { class: "failed" }, "  failed") : step.ok ? el("span", { class: "muted" }, "  ✓") : " …");
  if (step.output && step.ok !== null) {
    const box = el("details", { class: "step-out" }, el("summary", { class: "muted" }, "output"));
    box.append(codeView(step.output.slice(-20000), "text"));
    line.append(box);
  }
  return line;
}

function finishTask(event) {
  const task = state.task;
  state.task = null;
  $("status").hidden = true;
  if (!task || !event) return;
  const steps = task.steps;
  if (steps.length && !state.details) {
    const counts = {};
    for (const step of steps) counts[step.verb] = (counts[step.verb] || 0) + 1;
    const words = Object.entries(counts).map(([verb, n]) => `${verb.toLowerCase()} ${n}`).join(", ");
    const box = el("details", { class: "steps" }, el("summary", {}, `${plural(steps.length, "step")} · ${words}`));
    const list = el("ol");
    for (const step of steps) {
      const item = el("li", { class: step.ok === false ? "failed" : "" }, `${step.verb} `, el("code", {}, step.target),
        step.ok === false ? " (failed)" : "");
      if (step.output) {
        const out = el("details", { class: "step-out" }, el("summary", { class: "muted" }, "output"));
        out.addEventListener("toggle", () => { if (out.open && out.childNodes.length === 1) out.append(codeView(step.output.slice(-20000), "text")); });
        item.append(out);
      }
      list.append(item);
    }
    box.append(list);
    add(el("li", {}, box));
  }
  if (task.diff) add(changesBlock(task.diff));
  const ok = ["COMPLETED", "FINISHED", "DONE"].includes(event.code);
  const took = (Date.parse(event.ts || "") || Date.now()) - task.started;
  add(el("li", { class: "done-line" },
    el("span", { class: `badge ${ok ? "ok" : "bad"}` }, ok ? "done" : (event.code || "stopped").toLowerCase()),
    took > 0 ? el("span", {}, elapsed(took)) : null));
}

// Thinking between two replies is one block: the steps in between are hidden, so
// separate "Thought for 2s" lines would only repeat themselves.
function addThinking(text, seconds) {
  const last = $("log").lastElementChild;
  const box = last && last.firstElementChild && last.firstElementChild.classList.contains("thinking") ? last.firstElementChild : null;
  if (box) {
    box.seconds += seconds;
    box.querySelector(".body").append("\n\n", text);
    box.querySelector("summary").textContent = box.seconds ? `Thought for ${Math.round(box.seconds)}s` : "Thinking";
    return;
  }
  const fresh = el("details", { class: "thinking" }, el("summary", {}, seconds ? `Thought for ${Math.round(seconds)}s` : "Thinking"),
    el("div", { class: "body" }, text));
  fresh.seconds = seconds;
  add(el("li", {}, fresh));
}

function changesBlock(diff) {
  let added = 0;
  let removed = 0;
  const files = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) files.push(line.slice(4).replace(/^b\//, ""));
    else if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  const label = files.length ? `${plural(files.length, "file")} changed` : "changes";
  const box = el("details", { class: "changes" },
    el("summary", {}, `${label} `, el("span", { class: "add" }, `+${added}`), " ", el("span", { class: "del" }, `−${removed}`),
      files.length ? el("span", { class: "muted" }, `  ${short(files.join(", "), 80)}`) : null));
  box.addEventListener("toggle", () => {
    if (box.open && box.childNodes.length === 1) {
      const wrap = mk("div", "codeblock");
      const head = mk("div", "codeblock-head");
      head.append(mk("span", "muted", "diff"), copyButton(() => diff));
      wrap.append(head, codeView(diff, "diff"));
      box.append(wrap);
    }
  });
  return el("li", {}, box);
}

function takeTodos(args, output) {
  if (args && Array.isArray(args.todos)) {
    state.todos = args.todos.map((t) => ({ content: String(t.content || t.text || t.title || ""), status: String(t.status || "pending") }));
  } else if (output) {
    const rows = output.split("\n").map((line) => /^\s*\[(\w+)\]\s*(.*)$/.exec(line)).filter(Boolean);
    if (rows.length) state.todos = rows.map((m) => ({ status: m[1], content: m[2] }));
  }
  if (state.panelTab === "todos") drawTodos();
}

function onEvent(event) {
  const seq = Number(event.seq || 0);
  if (seq && state.seen.has(seq)) return;
  if (seq) { state.seen.add(seq); state.lastSeq = Math.max(state.lastSeq, seq); }
  switch (event.type) {
    case "user_message":
      document.querySelectorAll(".msg-user.queued").forEach((node) => {
        if (node.dataset.text === (event.text || "").trim()) node.remove();
      });
      add(el("li", { class: "msg-user" }, event.text || ""));
      startTask(event);
      break;
    case "assistant_turn": {
      const usage = event.usage || {};
      if (usage.prompt) { state.usage.prompt += usage.prompt; state.usage.lastPrompt = usage.prompt + (usage.completion || 0); }
      if (usage.completion) state.usage.completion += usage.completion;
      drawUsage();
      if ((event.reasoning || "").trim()) addThinking(event.reasoning.trim(), Number(event.seconds || 0));
      break;
    }
    case "assistant_text":
      if ((event.text || "").trim()) {
        const li = el("li", { class: "msg-assistant" });
        li.append(renderMarkdown(event.text));
        add(li);
      }
      break;
    case "tool_started": onToolStarted(event); break;
    case "tool_result": onToolResult(event); break;
    case "tool_output": {
      const step = state.task && state.task.steps[state.task.steps.length - 1];
      if (step) step.output = (step.output + (event.text || "")).slice(-20000);
      const last = String(event.text || "").trim().split("\n").pop();
      if (state.task && last) {
        state.task.activity = `${ACTIVITY[step ? step.verb : "Run"] || "Running"} ${step ? step.target : ""} — ${short(last, 60)}`;
        updateStatus();
      }
      break;
    }
    case "notice":
      if (event.kind === "diff") { if (state.task) state.task.diff = event.text || ""; else add(changesBlock(event.text || "")); }
      else if (event.kind === "task" || /^(Ready\. Type a task|On disk, this task changed)/.test(event.text || "")) { /* shown elsewhere */ }
      else if ((event.text || "").trim()) note(event.text, event.kind === "bad" ? "bad" : event.kind === "good" ? "good" : "");
      break;
    case "request":
      if (!state.answered.has(String(event.id))) showRequest(event);
      break;
    case "request_answered":
      state.answered.add(String(event.id));
      document.querySelector(`[data-request="${CSS.escape(String(event.id))}"]`)?.remove();
      updateStatus();
      break;
    case "task_finished":
      finishTask(event);
      if (!state.replaying) { loadAgents(); if (state.panelTab === "changes") drawChanges(); }
      break;
    case "error":
      note(event.message || "error", "bad"); break;
    case "session_closed":
      note("This agent's session closed. Send a message to open it again.");
      if (!state.replaying) loadAgents();
      break;
    case "mode_changed":
      if (state.info && event.mode) { state.info.mode = event.mode; showAgentState(state.info); }
      break;
    default:
      break;
  }
}

// ------------------------------------------------------------------ the working line

let ticker = null;
function showStatus() {
  if (!ticker) ticker = setInterval(updateStatus, 1000);
  updateStatus();
}
function updateStatus() {
  const task = state.task;
  if (!task || state.replaying) { $("status").hidden = true; return; }
  $("status").hidden = false;
  const waiting = $("requests").childElementCount > 0;
  $("status-text").textContent = waiting ? "Waiting for your answer…" : `${task.activity}…`;
  const tokens = state.usage.completion ? ` · ↓ ${kTokens(state.usage.completion)} tokens` : "";
  $("status-meta").textContent = `(${elapsed(Date.now() - task.started)}${tokens} · esc to stop)`;
}

function drawUsage() {
  const limit = Number(state.health.context_tokens || 0);
  const used = state.usage.lastPrompt;
  $("sb-tokens").textContent = state.usage.prompt ? `↑ ${kTokens(state.usage.prompt)} · ↓ ${kTokens(state.usage.completion)} tokens` : "";
  if (limit && used) {
    const share = Math.min(1, used / limit);
    $("meter").hidden = false;
    $("meter-fill").style.width = `${Math.round(share * 100)}%`;
    $("meter").className = `meter ${share > 0.85 ? "full" : share > 0.6 ? "warn" : ""}`;
    $("sb-context").textContent = `context ${kTokens(used)} / ${kTokens(limit)}`;
  } else {
    $("meter").hidden = true;
    $("sb-context").textContent = limit ? `context ${kTokens(limit)}` : "";
  }
}

// ------------------------------------------------------------------ approvals and questions

function showRequest(event) {
  const id = String(event.id);
  if (document.querySelector(`[data-request="${CSS.escape(id)}"]`)) return;
  const box = el("div", { class: "request", "data-request": id, "data-kind": event.kind });
  const send = async (reply) => {
    try { await api("POST", agentPath(`/requests/${id}`), { reply }); box.remove(); updateStatus(); loadAgents(); }
    catch (err) { box.append(el("p", { class: "error" }, String(err.message || err))); }
  };
  box.answer = send;
  if (event.kind === "permission") {
    const reason = el("input", { placeholder: "why not? (optional, goes to the agent with No)" });
    box.append(el("h4", {}, short(event.summary || event.perm_kind || "Allow this action?", 200)));
    if (event.detail) {
      const looksDiff = /^(---|\+\+\+|@@|[-+])/m.test(event.detail);
      box.append(codeView(String(event.detail).slice(0, 20000), looksDiff ? "diff" : "bash"));
    }
    if (event.risky) box.append(el("p", { class: "risky" }, `⚠ ${event.risky}`));
    box.append(el("div", { class: "buttons" },
      el("button", { type: "button", class: "primary", onclick: () => send({ decision: "yes" }) }, "Yes ", el("kbd", {}, "Y")),
      el("button", { type: "button", onclick: () => send({ decision: "always" }) }, "Always in this session ", el("kbd", {}, "A")),
      el("button", { type: "button", onclick: () => send({ decision: "no", reason: reason.value }) }, "No ", el("kbd", {}, "N"))),
    reason);
  } else if (event.kind === "plan_review") {
    const feedback = el("textarea", { rows: 2, placeholder: "what to change (for No)" });
    box.append(el("h4", {}, "The plan is ready. Build it?"), el("div", { class: "buttons" },
      el("button", { type: "button", class: "primary", onclick: () => send({ decision: "auto" }) }, "Yes, run it"),
      el("button", { type: "button", onclick: () => send({ decision: "edits" }) }, "Yes, ask before commands"),
      el("button", { type: "button", onclick: () => send({ decision: "ask" }) }, "Yes, ask before each step"),
      el("button", { type: "button", onclick: () => send({ decision: "no", feedback: feedback.value }) }, "No, change it")), feedback);
  } else {
    const answer = el("input", { placeholder: "your answer" });
    answer.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); send({ text: answer.value }); } });
    box.append(el("h4", {}, event.text || "A question"),
      el("div", { class: "buttons" }, ...(event.options || []).map((o) => el("button", { type: "button", onclick: () => send({ text: o }) }, o))),
      answer);
  }
  $("requests").append(box);
  updateStatus();
  if (!state.replaying && document.hidden && window.Notification && Notification.permission === "granted") {
    new Notification("crit needs your answer", { body: short(event.summary || event.text || "", 120) });
  }
}

// ------------------------------------------------------------------ sending

async function sendMessage(text) {
  const message = text.trim();
  if (!message || !state.agent) return;
  state.history = [message, ...state.history.filter((m) => m !== message)].slice(0, 100);
  localStorage.setItem("crit-history", JSON.stringify(state.history));
  state.historyAt = -1;
  if (state.task) add(el("li", { class: "msg-user queued", "data-text": message, title: "queued: runs when the current task ends" }, message));
  try { await api("POST", agentPath("/messages"), { text: message }); loadAgents(); }
  catch (err) { note(`Not sent: ${err.message}`, "bad"); }
}

async function setMode(mode) {
  if (!state.agent || !MODES.includes(mode)) return;
  try { await api("PUT", agentPath("/mode"), { mode }); if (state.info) { state.info.mode = mode; showAgentState(state.info); } }
  catch (err) { note(err.message, "bad"); }
}

async function stopTask() {
  if (state.agent) await api("POST", agentPath("/cancel")).catch(() => {});
}

async function undo() {
  try {
    const done = await api("POST", agentPath("/undo"));
    const restored = Array.isArray(done.restored) ? done.restored.length : 0;
    note(restored ? `Undo: restored ${plural(restored, "file")}.` : "Undo: nothing to restore.", "good");
  } catch (err) { note(`Undo: ${err.message}`, "bad"); }
}

async function fork() {
  try { const info = await api("POST", agentPath("/fork"), {}); await loadAgents(); openAgent(info.id); }
  catch (err) { note(`Fork: ${err.message}`, "bad"); }
}

function runSlash(text) {
  const [word, arg] = text.trim().split(/\s+/, 2);
  switch (word) {
    case "/mode": if (MODES.includes(arg)) setMode(arg); else note("Use /mode ask, edits, auto or plan."); return true;
    case "/plan": case "/auto": case "/ask": case "/edits": setMode(word.slice(1)); return true;
    case "/undo": undo(); return true;
    case "/stop": stopTask(); return true;
    case "/fork": fork(); return true;
    case "/clear": $("log").replaceChildren(); return true;
    case "/details": toggleDetails(); return true;
    case "/files": openPanel("files"); return true;
    case "/changes": openPanel("changes"); return true;
    case "/new": openAgentDialog(); return true;
    case "/help": $("help-dialog").showModal(); return true;
    default: return false;
  }
}

function toggleDetails() {
  state.details = !state.details;
  localStorage.setItem("crit-details", state.details ? "1" : "0");
  note(state.details ? "Tool details on (Ctrl+O to hide)." : "Tool details off (Ctrl+O to show).");
}

// ------------------------------------------------------------------ the composer: / and @

function autosize() {
  const box = $("message");
  box.style.height = "auto";
  box.style.height = `${Math.min(260, box.scrollHeight)}px`;
}

let searchTimer = null;
function updateSuggest() {
  const box = $("message");
  const upto = box.value.slice(0, box.selectionStart);
  const slash = /^\/(\w*)$/.exec(upto);
  const at = /(^|\s)@([\w./-]*)$/.exec(upto);
  if (slash) {
    const items = SLASH.filter(([cmd]) => cmd.startsWith(`/${slash[1]}`))
      .map(([cmd, arg, desc]) => ({ value: cmd + (arg ? " " : ""), label: cmd, desc: arg ? `${arg} — ${desc}` : desc }));
    drawSuggest(items, "slash", 0);
  } else if (at && state.project) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      try {
        const data = await api("GET", projectPath(`/files/search?q=${encodeURIComponent(at[2])}`));
        drawSuggest(data.files.slice(0, 12).map((path) => ({ value: path, label: path, desc: "" })), "at", upto.length - at[2].length - 1);
      } catch (err) { hideSuggest(); }
    }, 120);
  } else {
    hideSuggest();
  }
}
function drawSuggest(items, kind, start) {
  state.suggest = { items, index: 0, kind, start };
  if (!items.length) { hideSuggest(); return; }
  $("suggest").hidden = false;
  $("suggest").replaceChildren(...items.map((item, i) => el("div", { role: "option", "aria-selected": i === 0 ? "true" : "false",
    onmousedown: (ev) => { ev.preventDefault(); state.suggest.index = i; acceptSuggest(); } },
    el("span", { class: "k" }, item.label), el("span", { class: "d" }, item.desc))));
}
function hideSuggest() { $("suggest").hidden = true; state.suggest.items = []; }
function moveSuggest(delta) {
  const s = state.suggest;
  s.index = (s.index + delta + s.items.length) % s.items.length;
  [...$("suggest").children].forEach((node, i) => node.setAttribute("aria-selected", i === s.index ? "true" : "false"));
}
function acceptSuggest() {
  const s = state.suggest;
  const item = s.items[s.index];
  if (!item) return;
  const box = $("message");
  const after = box.value.slice(box.selectionStart);
  if (s.kind === "slash") box.value = item.value + after;
  else box.value = `${box.value.slice(0, s.start)}@${item.value} ${after}`;
  box.focus();
  hideSuggest();
  autosize();
}

// ------------------------------------------------------------------ the side panel

function openPanel(tab) {
  $("panel").hidden = false;
  localStorage.setItem("crit-panel", "1");
  selectTab(tab || state.panelTab);
}
function togglePanel() {
  if ($("panel").hidden) openPanel();
  else { $("panel").hidden = true; localStorage.setItem("crit-panel", "0"); }
}
function selectTab(tab) {
  state.panelTab = tab;
  for (const button of document.querySelectorAll(".tabs button")) button.classList.toggle("on", button.dataset.tab === tab);
  for (const name of ["todos", "files", "changes"]) $(`tab-${name}`).hidden = name !== tab;
  refreshPanel();
}
function refreshPanel() {
  if ($("panel").hidden) return;
  if (state.panelTab === "todos") drawTodos();
  else if (state.panelTab === "files") drawFiles(state.filesPath);
  else drawChanges();
}

function drawTodos() {
  const box = $("tab-todos");
  if (!state.todos.length) { box.replaceChildren(el("p", { class: "muted" }, "The agent's plan shows here when it makes one.")); return; }
  const mark = { completed: "✓", in_progress: "▸", pending: "○" };
  box.replaceChildren(el("ul", { class: "todos" }, ...state.todos.map((t) =>
    el("li", { class: t.status }, el("span", {}, mark[t.status] || "○"), el("span", {}, t.content)))));
}

function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function drawFiles(path) {
  if (!state.project) return;
  state.filesPath = path || "";
  try {
    const data = await api("GET", projectPath(`/files?path=${encodeURIComponent(state.filesPath)}`));
    const parts = data.path ? data.path.split("/") : [];
    $("crumbs").replaceChildren(el("button", { type: "button", onclick: () => drawFiles("") }, state.project),
      ...parts.flatMap((part, i) => ["/", el("button", { type: "button", onclick: () => drawFiles(parts.slice(0, i + 1).join("/")) }, part)]));
    $("tree").replaceChildren(...data.entries.map((entry) => {
      const full = data.path ? `${data.path}/${entry.name}` : entry.name;
      return el("li", {}, el("button", { type: "button", onclick: () => (entry.type === "dir" ? drawFiles(full) : viewFile(full)) },
        el("span", {}, `${entry.type === "dir" ? "▸ " : ""}${entry.name}`),
        entry.type === "file" ? el("span", { class: "size" }, sizeText(entry.size)) : null));
    }));
    if (!data.entries.length) $("tree").replaceChildren(el("li", { class: "muted" }, "Empty. Copy code in with docker cp."));
    $("viewer").hidden = true;
  } catch (err) { $("tree").replaceChildren(el("li", { class: "error" }, err.message)); }
}

async function viewFile(path) {
  try {
    const data = await api("GET", projectPath(`/file?path=${encodeURIComponent(path)}`));
    const viewer = $("viewer");
    viewer.hidden = false;
    const head = el("div", { class: "viewer-head" }, el("code", {}, data.path),
      el("span", {},
        el("button", { type: "button", class: "small", onclick: () => insertMention(data.path) }, "@ mention"), " ",
        el("button", { type: "button", class: "small", onclick: () => { viewer.hidden = true; } }, "Close")));
    if (data.binary) viewer.replaceChildren(head, el("p", { class: "muted" }, `A binary file (${sizeText(data.size)}).`));
    else viewer.replaceChildren(head, codeView(data.text, data.path, { numbered: true, maxLines: 6000 }),
      data.truncated ? el("p", { class: "muted" }, "Shown up to 1 MB.") : "");
    viewer.scrollIntoView({ block: "nearest" });
  } catch (err) { note(err.message, "bad"); }
}

function insertMention(path) {
  const box = $("message");
  box.value = `${box.value}${box.value && !box.value.endsWith(" ") ? " " : ""}@${path} `;
  box.focus();
  autosize();
}

async function drawChanges() {
  const box = $("tab-changes");
  if (!state.project) return;
  box.replaceChildren(el("p", { class: "muted" }, "Loading…"));
  try {
    const data = await api("GET", projectPath("/git"));
    if (!data.repo) {
      box.replaceChildren(el("p", { class: "muted" }, "Not a git repository. Each task's changes show in the conversation."));
      return;
    }
    const nodes = [el("p", {}, "Branch ", el("code", {}, data.branch || "?"), ` · ${plural(data.status.length, "changed file")}`)];
    if (data.status.length) {
      nodes.push(el("ul", { class: "file-status" }, ...data.status.slice(0, 300).map((row) =>
        el("li", {}, el("span", { class: "code" }, row.code.trim() || "·"),
          el("button", { type: "button", class: "link", onclick: () => { selectTab("files"); viewFile(row.path.split(" -> ").pop()); } }, row.path)))));
    }
    if (data.diff) nodes.push(codeView(data.diff, "diff"));
    if (data.truncated) nodes.push(el("p", { class: "muted" }, "The diff is cut at 400 KB."));
    box.replaceChildren(...nodes);
  } catch (err) { box.replaceChildren(el("p", { class: "error" }, err.message)); }
}

// ------------------------------------------------------------------ dialogs

function openAgentDialog() {
  if (!state.project) { $("project-dialog").showModal(); return; }
  $("agent-dialog").showModal();
  $("agent-title").focus();
}

async function createAgent() {
  const body = { title: $("agent-title").value.trim(), mode: $("agent-mode").value };
  if ($("agent-role-select").value) body.agent = $("agent-role-select").value;
  const task = $("agent-task").value.trim();
  if (task) body.message = task;
  try {
    const info = await api("POST", projectPath("/sessions"), body);
    $("agent-title").value = "";
    $("agent-task").value = "";
    await loadAgents();
    openAgent(info.id);
  } catch (err) { alert(err.message); }
}

async function createProject() {
  const name = $("project-name").value.trim();
  try {
    await api("POST", "/v1/projects", { name });
    $("project-name").value = "";
    await loadProjects();
    await selectProject(name);
  } catch (err) { alert(err.message); }
}

// ------------------------------------------------------------------ keys and wiring

function onKey(ev) {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (document.querySelector("dialog[open]")) return;
  if (ev.key === "Escape" && state.task) { ev.preventDefault(); stopTask(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "o") { ev.preventDefault(); toggleDetails(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "b") { ev.preventDefault(); togglePanel(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "k") { ev.preventDefault(); openAgentDialog(); return; }
  if (ev.shiftKey && ev.key === "Tab" && state.agent) {
    ev.preventDefault();
    const now = state.info ? state.info.mode : "ask";
    setMode(MODES[(MODES.indexOf(now) + 1) % MODES.length]);
    return;
  }
  const request = $("requests").firstElementChild;
  const empty = !$("message").value.trim();
  if (request && request.dataset.kind === "permission" && (!typing || (document.activeElement === $("message") && empty))) {
    const pick = { y: "yes", a: "always", n: "no" }[ev.key.toLowerCase()];
    if (pick && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); request.answer({ decision: pick }); return; }
  }
  if (!typing && ev.key === "?") { ev.preventDefault(); $("help-dialog").showModal(); }
}

function wire() {
  $("login-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.token = $("login-token").value.trim();
    sessionStorage.setItem("crit-token", state.token);
    start();
  });
  $("theme").addEventListener("click", cycleTheme);
  $("project").addEventListener("change", () => selectProject($("project").value));
  $("add-project").addEventListener("click", () => $("project-dialog").showModal());
  $("project-cancel").addEventListener("click", () => $("project-dialog").close());
  $("project-form").addEventListener("submit", (ev) => { ev.preventDefault(); $("project-dialog").close(); createProject(); });
  $("new-agent").addEventListener("click", openAgentDialog);
  $("empty-new").addEventListener("click", openAgentDialog);
  $("agent-cancel").addEventListener("click", () => $("agent-dialog").close());
  $("agent-form").addEventListener("submit", (ev) => { ev.preventDefault(); $("agent-dialog").close(); createAgent(); });
  $("agent-filter").addEventListener("input", drawAgents);
  $("help").addEventListener("click", () => $("help-dialog").showModal());
  $("help-close").addEventListener("click", () => $("help-dialog").close());
  $("modes").addEventListener("click", (ev) => { const mode = ev.target.closest("button")?.dataset.mode; if (mode) setMode(mode); });
  $("undo").addEventListener("click", undo);
  $("fork").addEventListener("click", fork);
  $("toggle-panel").addEventListener("click", togglePanel);
  for (const button of document.querySelectorAll(".tabs button")) button.addEventListener("click", () => selectTab(button.dataset.tab));

  const box = $("message");
  box.addEventListener("input", () => { autosize(); updateSuggest(); });
  box.addEventListener("keydown", (ev) => {
    if (!$("suggest").hidden && state.suggest.items.length) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); moveSuggest(ev.key === "ArrowDown" ? 1 : -1); return; }
      if (ev.key === "Tab" || (ev.key === "Enter" && state.suggest.kind === "at")) { ev.preventDefault(); acceptSuggest(); return; }
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); hideSuggest(); return; }
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      $("composer").requestSubmit();
      return;
    }
    if ((ev.key === "ArrowUp" || ev.key === "ArrowDown") && (!box.value || state.historyAt >= 0)) {
      const next = state.historyAt + (ev.key === "ArrowUp" ? 1 : -1);
      if (next >= -1 && next < state.history.length) {
        ev.preventDefault();
        state.historyAt = next;
        box.value = next < 0 ? "" : state.history[next];
        autosize();
      }
    }
  });
  $("composer").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = box.value;
    if (!text.trim()) return;
    box.value = "";
    autosize();
    hideSuggest();
    if (text.trim().startsWith("/") && runSlash(text)) return;
    sendMessage(text);
  });
  document.addEventListener("keydown", onKey);
}

async function start() {
  if (!state.token) { showLogin(""); return; }
  try {
    state.health = await api("GET", "/v1/health");
    $("sb-model").textContent = state.health.model || "";
    const roles = await api("GET", "/v1/roles");
    $("agent-role-select").replaceChildren(el("option", { value: "" }, "(the project's role)"),
      ...roles.roles.map((role) => el("option", { value: role.id, title: role.summary }, role.label)));
    $("login").hidden = true;
    $("app").hidden = false;
    setConn("connected", "ok");
    const projects = await loadProjects();
    const wanted = state.link.project || localStorage.getItem("crit-project") || (projects[0] && projects[0].name) || "";
    if (wanted && projects.some((p) => p.name === wanted)) {
      await selectProject(wanted);
      if (state.link.agent) await openAgent(state.link.agent);
    }
    if (localStorage.getItem("crit-panel") === "1") openPanel();
    drawUsage();
    if (window.Notification && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  } catch (err) {
    if (String(err.message) !== "unauthorized") setConn("cannot reach crit host", "bad");
  }
}

applyTheme();
takeToken();
wire();
start();
setInterval(() => {
  if (state.token && !$("app").hidden && !document.hidden) { loadAgents().catch(() => {}); loadProjects().catch(() => {}); }
}, 5000);
