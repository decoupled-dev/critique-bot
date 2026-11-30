// SPDX-License-Identifier: Apache-2.0
// The crit host page: projects, agents (sessions), and a chat with one agent.
// Everything the model or a tool wrote is shown with textContent, never as HTML.
"use strict";

const $ = (id) => document.getElementById(id);
const state = { token: "", project: "", agent: "", stream: null, seen: new Set(), answered: new Set(), lastSeq: 0 };

// ------------------------------------------------------------------ the token

function takeToken() {
  // #token=...&project=...&agent=... (the token never reaches the server: it is after the #)
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("token")) sessionStorage.setItem("crit-token", params.get("token"));
  state.link = { project: params.get("project") || "", agent: params.get("agent") || "" };
  if (params.get("token")) {
    const keep = new URLSearchParams();
    if (state.link.project) keep.set("project", state.link.project);
    if (state.link.agent) keep.set("agent", state.link.agent);
    history.replaceState(null, "", location.pathname + (keep.toString() ? `#${keep}` : ""));  // drop the token
  }
  state.token = sessionStorage.getItem("crit-token") || "";
}

function linkTo() {
  const keep = new URLSearchParams();
  if (state.project) keep.set("project", state.project);
  if (state.agent) keep.set("agent", state.agent);
  history.replaceState(null, "", location.pathname + (keep.toString() ? `#${keep}` : ""));
}

async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { "Authorization": `Bearer ${state.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) { showLogin("The token was not accepted."); throw new Error("unauthorized"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data.error && data.error.message) || `${response.status}`);
  return data;
}

function showLogin(message) {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message || "";
  setConn("signed out", "bad");
}

function setConn(text, kind) {
  const pill = $("conn");
  pill.textContent = text;
  pill.className = `pill ${kind || ""}`;
}

// ------------------------------------------------------------------ projects and agents

const projectPath = (rest) => `/v1/projects/${encodeURIComponent(state.project)}${rest}`;

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function loadProjects() {
  const data = await api("GET", "/v1/projects");
  const list = $("projects");
  list.replaceChildren(...data.projects.map((project) => el("li", {},
    el("button", { type: "button", "aria-current": project.name === state.project, onclick: () => selectProject(project.name) },
      el("span", { class: "title" }, project.name),
      project.agents_waiting ? el("span", { class: "pill waiting" }, "needs you") :
        project.agents_live ? el("span", { class: "pill running" }, `${project.agents_live} live`) : null))));
  if (!data.projects.length) list.replaceChildren(el("li", { class: "muted" }, "No projects yet."));
}

async function selectProject(name) {
  state.project = name;
  $("agents-section").hidden = false;
  $("project-title").textContent = `· ${name}`;
  closeAgent();
  linkTo();
  await Promise.all([loadProjects(), loadAgents()]);
}

function stateKind(row) {
  if (row.pending && row.pending.length) return "waiting";
  if (row.state === "running") return "running";
  if (row.status && /fail|error|stuck/i.test(row.status)) return "bad";
  return "";
}

async function loadAgents() {
  if (!state.project) return;
  const data = await api("GET", projectPath("/sessions"));
  const rows = data.sessions.filter((row) => row.live || row.turns);
  const list = $("agents");
  list.replaceChildren(...rows.map((row) => el("li", {},
    el("button", { type: "button", "aria-current": row.id === state.agent, onclick: () => openAgent(row.id) },
      el("span", { class: "title" }, row.title || row.id.slice(0, 8)),
      el("span", { class: `pill ${stateKind(row)}` }, row.pending && row.pending.length ? "needs you" : (row.live ? row.state : "closed"))))));
  if (!rows.length) list.replaceChildren(el("li", { class: "muted" }, "No agents yet."));
  const current = rows.find((row) => row.id === state.agent);
  if (current) showAgentState(current);
}

function showAgentState(row) {
  const pill = $("agent-state");
  pill.textContent = row.pending && row.pending.length ? "needs you" : (row.live ? row.state : "closed");
  pill.className = `pill ${stateKind(row)}`;
  if (row.mode) $("mode").value = row.mode;
}

// ------------------------------------------------------------------ the chat

function closeAgent() {
  if (state.stream) state.stream.abort();
  state.stream = null;
  state.agent = "";
  $("chat").hidden = true;
  $("empty").hidden = false;
}

async function openAgent(id) {
  closeAgent();
  state.agent = id;
  state.seen = new Set();
  state.answered = new Set();
  state.lastSeq = 0;
  $("log").replaceChildren();
  $("requests").replaceChildren();
  $("empty").hidden = true;
  $("chat").hidden = false;
  const info = await api("GET", projectPath(`/sessions/${id}`));
  $("agent-name").textContent = info.title || id.slice(0, 8);
  linkTo();
  showAgentState(info);
  loadAgents();
  follow(id);
}

async function follow(id) {
  const controller = new AbortController();
  state.stream = controller;
  while (state.agent === id && !controller.signal.aborted) {
    try {
      const response = await fetch(projectPath(`/sessions/${id}/events?since=${state.lastSeq}`), {
        headers: { "Authorization": `Bearer ${state.token}` }, signal: controller.signal,
      });
      if (response.status === 401) { showLogin("The token was not accepted."); return; }
      if (!response.ok || !response.body) throw new Error(`${response.status}`);
      setConn("connected", "ok");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const data = frame.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
          if (data) { try { onEvent(JSON.parse(data)); } catch (err) { console.warn(err); } }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setConn("reconnecting…", "waiting");
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

function add(node) {
  const log = $("log");
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.append(node);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function brief(value, limit) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text;
}

function diffBlock(text) {
  const pre = el("pre", { class: "diff" });
  for (const line of String(text).split("\n")) {
    const cls = line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : "";
    pre.append(el("span", { class: cls }, `${line}\n`));
  }
  return pre;
}

const toolOpen = new Map();

function onEvent(event) {
  const seq = Number(event.seq || 0);
  if (seq && state.seen.has(seq)) return;
  if (seq) { state.seen.add(seq); state.lastSeq = Math.max(state.lastSeq, seq); }
  switch (event.type) {
    case "user_message":
      add(el("li", { class: "msg-user" }, event.text || "")); break;
    case "assistant_text":
      if ((event.text || "").trim()) add(el("li", { class: "msg-assistant" }, event.text)); break;
    case "tool_started": {
      const args = event.arguments || {};
      const label = event.summary || args.path || args.command || args.pattern || args.query || "";
      const item = el("details", { class: "tool" },
        el("summary", {}, `${event.tool} `, el("span", { class: "muted" }, brief(String(label), 120))),
        el("pre", {}, brief(args, 4000)));
      toolOpen.set(event.call_id || event.tool, item);
      state.lastTool = item;
      add(el("li", {}, item));
      break;
    }
    case "tool_output": {
      const item = state.lastTool;
      if (!item) break;
      let live = item.querySelector("pre.live");
      if (!live) { live = el("pre", { class: "live" }); item.append(live); item.open = true; }
      live.textContent = (live.textContent + (event.text || "")).slice(-20000);
      break;
    }
    case "tool_result": {
      const item = toolOpen.get(event.call_id || event.tool);
      const result = event.result && typeof event.result === "object" ? event.result : {};
      const text = result.output || result.content || result.error || event.summary || "";
      const body = el("pre", {}, brief(text, 12000));
      const mark = el("span", { class: event.ok === false ? "error" : "muted" }, event.ok === false ? " failed" : " done");
      if (item) { item.querySelector("pre.live")?.remove(); item.querySelector("summary").append(mark); item.append(body); }
      else add(el("li", {}, el("details", { class: "tool" }, el("summary", {}, `${event.tool}`, mark), body)));
      break;
    }
    case "notice":
      if (event.kind === "diff") add(el("li", {}, el("details", { class: "tool", open: true },
        el("summary", {}, "changed files"), diffBlock(event.text || ""))));
      else if (event.kind !== "task" && (event.text || "").trim() && !/^Ready\. Type a task/.test(event.text))
        add(el("li", { class: "msg-note" }, event.text));
      break;
    case "request":
      if (!state.answered.has(String(event.id))) showRequest(event);
      break;
    case "request_answered":
      state.answered.add(String(event.id));
      document.querySelector(`[data-request="${CSS.escape(String(event.id))}"]`)?.remove();
      break;
    case "task_finished": {
      const ok = ["COMPLETED", "FINISHED", "DONE"].includes(event.code);
      add(el("li", { class: "msg-done" }, el("span", { class: `pill ${ok ? "ok" : "bad"}` }, event.code || "finished")));
      loadAgents();
      break;
    }
    case "error":
      add(el("li", { class: "msg-error" }, event.message || "error")); break;
    case "session_closed":
      add(el("li", { class: "msg-note" }, "This agent's session closed. Send a message to open it again.")); loadAgents(); break;
    case "mode_changed":
      if (event.mode) $("mode").value = event.mode; break;
    default:
      break;
  }
}

function showRequest(event) {
  const id = String(event.id);
  if (document.querySelector(`[data-request="${CSS.escape(id)}"]`)) return;
  const box = el("div", { class: "request", "data-request": id });
  const send = async (reply) => {
    try { await api("POST", projectPath(`/sessions/${state.agent}/requests/${id}`), { reply }); box.remove(); loadAgents(); }
    catch (err) { box.append(el("p", { class: "error" }, String(err.message || err))); }
  };
  if (event.kind === "permission") {
    box.append(el("p", {}, el("strong", {}, "Allow? "), event.summary || event.perm_kind || "an action"));
    if (event.detail) box.append(el("pre", { class: "diff" }, brief(event.detail, 6000)));
    if (event.risky) box.append(el("p", { class: "error" }, `Risky: ${event.risky}`));
    box.append(el("div", { class: "buttons" },
      el("button", { type: "submit", onclick: () => send({ decision: "yes" }) }, "Yes"),
      el("button", { type: "button", onclick: () => send({ decision: "always" }) }, "Always in this session"),
      el("button", { type: "button", onclick: () => send({ decision: "no" }) }, "No")));
  } else if (event.kind === "plan_review") {
    const feedback = el("textarea", { rows: 2, placeholder: "feedback (for No)" });
    box.append(el("p", {}, el("strong", {}, "The plan is ready. Build it?")), feedback, el("div", { class: "buttons" },
      el("button", { type: "submit", onclick: () => send({ decision: "auto" }) }, "Yes, auto"),
      el("button", { type: "button", onclick: () => send({ decision: "edits" }) }, "Yes, approve commands"),
      el("button", { type: "button", onclick: () => send({ decision: "ask" }) }, "Yes, approve everything"),
      el("button", { type: "button", onclick: () => send({ decision: "no", feedback: feedback.value }) }, "No, change it")));
  } else {
    const answer = el("input", { placeholder: "your answer" });
    const options = (event.options || []).map((option) =>
      el("button", { type: "button", onclick: () => send({ text: option }) }, option));
    box.append(el("p", {}, el("strong", {}, "Question: "), event.text || ""), answer,
      el("div", { class: "buttons" }, ...options, el("button", { type: "submit", onclick: () => send({ text: answer.value }) }, "Answer")));
  }
  $("requests").append(box);
}

// ------------------------------------------------------------------ forms

function wire() {
  $("login-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    sessionStorage.setItem("crit-token", $("login-token").value.trim());
    state.token = $("login-token").value.trim();
    start();
  });
  $("new-project").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      const name = $("project-name").value.trim();
      await api("POST", "/v1/projects", { name });
      $("project-name").value = "";
      await selectProject(name);
    } catch (err) { alert(err.message); }
  });
  $("new-agent").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = { title: $("agent-title").value.trim(), mode: $("agent-mode").value };
    if ($("agent-role").value) body.agent = $("agent-role").value;
    const task = $("agent-task").value.trim();
    if (task) body.message = task;
    try {
      const info = await api("POST", projectPath("/sessions"), body);
      $("agent-title").value = ""; $("agent-task").value = "";
      await openAgent(info.id);
    } catch (err) { alert(err.message); }
  });
  $("composer").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const text = $("message").value.trim();
    if (!text || !state.agent) return;
    try {
      await api("POST", projectPath(`/sessions/${state.agent}/messages`), { text });
      $("message").value = "";
      loadAgents();
    } catch (err) { add(el("li", { class: "msg-error" }, err.message)); }
  });
  $("message").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("composer").requestSubmit(); }
  });
  $("stop").addEventListener("click", () => state.agent && api("POST", projectPath(`/sessions/${state.agent}/cancel`)).catch(() => {}));
  $("undo").addEventListener("click", async () => {
    if (!state.agent) return;
    try { const done = await api("POST", projectPath(`/sessions/${state.agent}/undo`)); add(el("li", { class: "msg-note" }, `Undo: ${JSON.stringify(done.restored)}`)); }
    catch (err) { add(el("li", { class: "msg-error" }, err.message)); }
  });
  $("mode").addEventListener("change", () => state.agent &&
    api("PUT", projectPath(`/sessions/${state.agent}/mode`), { mode: $("mode").value }).catch((err) => add(el("li", { class: "msg-error" }, err.message))));
}

async function start() {
  if (!state.token) { showLogin(""); return; }
  try {
    const health = await api("GET", "/v1/health");
    $("model").textContent = health.model || "";
    const roles = await api("GET", "/v1/roles");
    $("agent-role").replaceChildren(el("option", { value: "" }, "(the project's)"),
      ...roles.roles.map((role) => el("option", { value: role.id, title: role.summary }, role.label)));
    $("login").hidden = true;
    $("app").hidden = false;
    setConn("connected", "ok");
    await loadProjects();
    if (state.link.project) {
      await selectProject(state.link.project);
      if (state.link.agent) await openAgent(state.link.agent);
    }
  } catch (err) {
    if (String(err.message) !== "unauthorized") setConn("cannot reach crit host", "bad");
  }
}

takeToken();
wire();
start();
setInterval(() => { if (state.token && !$("app").hidden) { loadProjects().catch(() => {}); loadAgents().catch(() => {}); } }, 4000);
