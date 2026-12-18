// SPDX-License-Identifier: Apache-2.0
// The crit host page: a project's files (tree, viewer), terminals, and its agents.
// Model, tool and file text is shown with textContent (md.js builds nodes), never as HTML.
"use strict";

const { render: renderMarkdown, codeView, copyButton, el: mk } = window.CritMD;
const $ = (id) => document.getElementById(id);
const MODES = ["ask", "edits", "auto", "plan"];
const SLASH = [
  ["/mode", "ask | edits | auto | plan", "set the permission mode"],
  ["/plan", "", "plan first, then approve"],
  ["/auto", "", "let edits and commands run"],
  ["/ask", "", "approve edits and commands"],
  ["/undo", "", "restore the files the last task changed"],
  ["/stop", "", "stop the running task"],
  ["/fork", "", "copy this conversation into a new agent"],
  ["/clear", "", "clear the view (the session keeps its history)"],
  ["/details", "", "show or hide tool steps (Ctrl+O)"],
  ["/terminal", "", "open a terminal"],
  ["/new", "", "a new chat (a new agent)"],
  ["/role", "NAME", "the role for a new chat, before its first message"],
  ["/help", "", "the shortcuts"],
];

const state = {
  token: "", link: {}, health: {}, project: "", agent: "", info: null, stream: null,
  seen: new Set(), answered: new Set(), lastSeq: 0, details: localStorage.getItem("crit-details") === "1",
  task: null, todos: [], history: JSON.parse(localStorage.getItem("crit-history") || "[]"), historyAt: -1,
  usage: { prompt: 0, completion: 0, lastPrompt: 0 }, agents: [], replaying: false,
  draft: false, draftMode: localStorage.getItem("crit-mode") || "ask", draftRole: "", roles: [],
  suggest: { items: [], index: 0, kind: "", start: 0 },
  // files
  dirs: new Map(), open: new Set(), git: new Map(), gitDiff: "", branch: "", tabs: [], activeTab: "", selected: "",
  // terminals
  terms: new Map(), activeTerm: "",
};

// ------------------------------------------------------------------ helpers

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "style") node.setAttribute("style", value);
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
const baseName = (path) => String(path).split("/").pop();
function elapsed(ms) { const s = Math.floor(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; }
function ago(iso) {
  const t = Date.parse(iso || "");
  if (!t) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ------------------------------------------------------------------ the token and the API

function takeToken() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get("token")) sessionStorage.setItem("crit-token", params.get("token"));
  state.link = { project: params.get("project") || "", agent: params.get("agent") || "", file: params.get("file") || "" };
  state.token = sessionStorage.getItem("crit-token") || "";
  linkTo();
}
function linkTo() {
  const keep = new URLSearchParams();
  const project = state.project || state.link.project;
  if (project) keep.set("project", project);
  if (state.agent) keep.set("agent", state.agent);
  if (state.activeTab && state.activeTab.startsWith("file:")) keep.set("file", state.activeTab.slice(5));
  history.replaceState(null, "", location.pathname + (keep.toString() ? `#${keep}` : ""));
}
async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { Authorization: `Bearer ${state.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401) { showLogin(state.token ? "The token was not accepted." : ""); throw new Error("unauthorized"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data.error && data.error.message) || `HTTP ${response.status}`);
  return data;
}
const projectPath = (rest) => `/v1/projects/${encodeURIComponent(state.project)}${rest}`;
const agentPath = (rest) => projectPath(`/sessions/${state.agent}${rest}`);

// Server-sent events over fetch (the API needs the Authorization header, which EventSource cannot send).
async function streamEvents(path, signal, onEvent) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${state.token}` }, signal });
  if (response.status === 401) { showLogin(state.token ? "The token was not accepted." : ""); throw new Error("unauthorized"); }
  if (!response.ok || !response.body) { const err = new Error(`HTTP ${response.status}`); err.status = response.status; throw err; }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = frame.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (data) { try { onEvent(JSON.parse(data)); } catch (err) { console.warn(err); } }
    }
  }
}

function showLogin(message) { $("app").hidden = true; $("login").hidden = false; $("login-error").textContent = message || ""; }
function setConn(text, kind) { $("conn").textContent = text; $("conn").className = `conn ${kind || ""}`; }

// ------------------------------------------------------------------ theme and panes

function applyTheme() {
  const theme = localStorage.getItem("crit-theme") || "system";
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
  $("theme").title = `Theme: ${theme}`;
  for (const t of state.terms.values()) t.term.options.theme = termTheme();
}
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
function cycleTheme() {
  const order = ["system", "light", "dark"];
  const now = localStorage.getItem("crit-theme") || "system";
  localStorage.setItem("crit-theme", order[(order.indexOf(now) + 1) % order.length]);
  applyTheme();
}
function restorePanes() {
  for (const name of ["--left-w", "--chat-w", "--term-h"]) {
    const saved = localStorage.getItem(`crit${name}`);
    if (saved) document.documentElement.style.setProperty(name, saved);
  }
}
function wireSplitters() {
  for (const bar of document.querySelectorAll(".splitter")) {
    bar.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      bar.setPointerCapture(ev.pointerId);
      bar.classList.add("dragging");
      const name = bar.dataset.var;
      const move = (e) => {
        let value;
        if (name === "--left-w") value = Math.max(180, Math.min(560, e.clientX));
        else if (name === "--chat-w") value = Math.max(300, Math.min(window.innerWidth - 420, window.innerWidth - e.clientX));
        else value = Math.max(90, Math.min(window.innerHeight - 160, window.innerHeight - e.clientY - 24));
        document.documentElement.style.setProperty(name, `${value}px`);
        fitTerminals();
      };
      const up = () => {
        bar.classList.remove("dragging");
        bar.removeEventListener("pointermove", move);
        localStorage.setItem(`crit${name}`, getComputedStyle(document.documentElement).getPropertyValue(name).trim());
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up, { once: true });
    });
  }
}

// ------------------------------------------------------------------ projects

async function loadProjects() {
  const data = await api("GET", "/v1/projects");
  const select = $("project");
  const current = state.project;
  select.replaceChildren(...data.projects.map((p) => el("option", { value: p.name },
    p.agents_waiting ? `${p.name}  · needs you` : p.name)));
  if (!data.projects.length) select.append(el("option", { value: "" }, "(no projects yet: add one)"));
  if (current) select.value = current;
  return data.projects;
}

async function selectProject(name) {
  if (!name) return;
  state.project = name;
  $("project").value = name;
  localStorage.setItem("crit-project", name);
  closeAgent();
  for (const t of [...state.terms.keys()]) detachTerminal(t);
  showTerminalPanel(false);
  state.dirs.clear();
  state.open = new Set(JSON.parse(localStorage.getItem(`crit-open:${name}`) || "[]"));
  state.tabs = [];
  state.activeTab = "";
  drawTabs();
  showWelcome();
  linkTo();
  await Promise.all([loadTree(), loadGit(), loadAgents(), loadTerminals()]);
}

// ------------------------------------------------------------------ the file tree

const EXT_ICON = {
  py: ["py", "#3572A5"], js: ["js", "#c9a400"], mjs: ["js", "#c9a400"], ts: ["ts", "#3178c6"], tsx: ["tsx", "#3178c6"], jsx: ["jsx", "#c9a400"],
  java: ["J", "#b07219"], kt: ["K", "#7f52ff"], kts: ["K", "#7f52ff"], c: ["C", "#555"], h: ["h", "#888"], cpp: ["C+", "#f34b7d"],
  cc: ["C+", "#f34b7d"], hpp: ["h+", "#f34b7d"], go: ["go", "#00add8"], rs: ["rs", "#dea584"], rb: ["rb", "#701516"], sh: ["$", "#89e051"],
  md: ["md", "#5c6bc0"], json: ["{}", "#cb8a00"], yml: ["y", "#cb171e"], yaml: ["y", "#cb171e"], toml: ["t", "#9c4221"], xml: ["<>", "#0060ac"],
  html: ["<>", "#e34c26"], css: ["#", "#563d7c"], gradle: ["G", "#02303a"], bp: ["bp", "#3ddc84"], mk: ["mk", "#427819"], aidl: ["ai", "#3ddc84"],
  txt: ["≡", "#888"], png: ["▣", "#888"], jpg: ["▣", "#888"], svg: ["▣", "#888"],
};
function fileIcon(name) {
  const lower = name.toLowerCase();
  if (lower === "dockerfile") return ["D", "#384d54"];
  if (lower === "makefile") return ["mk", "#427819"];
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  return EXT_ICON[ext] || ["·", "var(--muted)"];
}

async function loadDir(path) {
  const data = await api("GET", projectPath(`/files?path=${encodeURIComponent(path)}`));
  state.dirs.set(path, data.entries);
  return data.entries;
}

async function loadTree() {
  if (!state.project) return;
  const project = state.project;
  const fresh = new Map();
  try {
    const top = await api("GET", projectPath("/files?path="));
    fresh.set("", top.entries);
    for (const dir of [...state.open].sort()) {
      try { fresh.set(dir, (await api("GET", projectPath(`/files?path=${encodeURIComponent(dir)}`))).entries); }
      catch (err) { state.open.delete(dir); }
    }
  } catch (err) {
    $("tree").replaceChildren(el("li", { class: "muted", style: "padding: 4px 12px" }, err.message));
    return;
  }
  if (project !== state.project) return;
  state.dirs = fresh;
  drawTree();
}

function gitCodeUnder(path, isDir) {
  if (!isDir) return state.git.get(path) || "";
  for (const [file, code] of state.git) if (file.startsWith(`${path}/`)) return code === "D" ? "M" : code;
  return "";
}

function drawTree() {
  const rows = [];
  const walk = (dir, depth) => {
    for (const entry of state.dirs.get(dir) || []) {
      const full = dir ? `${dir}/${entry.name}` : entry.name;
      const isDir = entry.type === "dir";
      const open = isDir && state.open.has(full);
      const git = gitCodeUnder(full, isDir);
      const [label, color] = isDir ? ["", ""] : fileIcon(entry.name);
      rows.push(el("li", { role: "treeitem", "aria-expanded": isDir ? String(open) : undefined },
        el("button", { type: "button", class: `node git-${git || "none"}${state.selected === full ? " selected" : ""}`,
          style: `--depth: ${depth}`, title: isDir ? full : `${full} · ${sizeText(entry.size)}`,
          onclick: () => (isDir ? toggleDir(full) : openFile(full)) },
          el("span", { class: "chev" }, isDir ? (open ? "▾" : "▸") : ""),
          isDir ? el("span", { class: "icon-file icon-dir" }, open ? "▿" : "▹")
            : el("span", { class: "icon-file", style: `color: ${color}` }, label),
          el("span", { class: "name" }, entry.name),
          git ? el("span", { class: "badge-git" }, git) : null)));
      if (open) walk(full, depth + 1);
    }
  };
  walk("", 0);
  $("tree").replaceChildren(...rows);
  if (!rows.length) $("tree").replaceChildren(el("li", { class: "muted", style: "padding: 4px 12px" },
    "Empty. Copy code in with docker cp, or create files in the terminal."));
}

async function toggleDir(path) {
  if (state.open.has(path)) state.open.delete(path);
  else {
    state.open.add(path);
    if (!state.dirs.has(path)) { try { await loadDir(path); } catch (err) { state.open.delete(path); } }
  }
  localStorage.setItem(`crit-open:${state.project}`, JSON.stringify([...state.open]));
  drawTree();
}

async function revealFile(path) {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i += 1) {
    const dir = parts.slice(0, i).join("/");
    state.open.add(dir);
    if (!state.dirs.has(dir)) { try { await loadDir(dir); } catch (err) { break; } }
  }
  state.selected = path;
  drawTree();
}

// Go to file: Ctrl+P or the box above the tree.
let findTimer = null;
function findFiles() {
  const q = $("tree-filter").value.trim();
  clearTimeout(findTimer);
  if (!q) { $("tree-results").hidden = true; return; }
  findTimer = setTimeout(async () => {
    try {
      const data = await api("GET", projectPath(`/files/search?q=${encodeURIComponent(q)}`));
      const box = $("tree-results");
      box.hidden = false;
      box.replaceChildren(...data.files.slice(0, 30).map((path, i) => {
        const cut = path.lastIndexOf("/");
        return el("button", { type: "button", class: i === 0 ? "on" : "", onclick: () => { openFile(path); clearFind(); } },
          baseName(path), cut > 0 ? el("span", { class: "dir" }, `  ${path.slice(0, cut)}`) : null);
      }));
      if (!data.files.length) box.replaceChildren(el("div", { class: "muted", style: "padding: 4px 8px" }, "No file matches."));
    } catch (err) { $("tree-results").hidden = true; }
  }, 120);
}
function clearFind() { $("tree-filter").value = ""; $("tree-results").hidden = true; }

// ------------------------------------------------------------------ git: changes

async function loadGit() {
  if (!state.project) return;
  try {
    const data = await api("GET", projectPath("/git"));
    state.git.clear();
    if (!data.repo) {
      $("changes-section").hidden = true;
      $("sb-branch").textContent = "";
      state.gitDiff = "";
    } else {
      $("changes-section").hidden = false;
      state.branch = data.branch || "";
      state.gitDiff = data.diff || "";
      for (const row of data.status) {
        const code = row.code.includes("?") ? "U" : row.code.trim().slice(0, 1) || "M";
        state.git.set(row.path.split(" -> ").pop(), code);
      }
      $("branch").textContent = state.branch;
      $("sb-branch").textContent = state.branch ? `⎇ ${state.branch}` : "";
    }
    state.gitRefused = data.refused || "";
    drawChanges();
    drawTree();
  } catch (err) { /* the tree still works */ }
}

function drawChanges() {
  const rows = [...state.git.entries()];
  $("changes-count").textContent = rows.length ? String(rows.length) : "";
  $("changes").replaceChildren(...rows.slice(0, 400).map(([path, code]) => el("li", {},
    el("button", { type: "button", title: path, onclick: () => openDiff(path) },
      el("span", { class: `code git-${code}` }, code), el("span", { class: `git-${code}` }, baseName(path)),
      el("span", { class: "muted" }, path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")))));
  if (state.gitRefused) $("changes").replaceChildren(el("li", { class: "error", style: "padding: 2px 10px", title: state.gitRefused },
    "Git is not shown: this repository's config would run a program."));
  else if (!rows.length) $("changes").replaceChildren(el("li", { class: "muted", style: "padding: 2px 10px" }, "No changes."));
}

function fileDiff(path) {
  const parts = state.gitDiff.split(/(?=^diff --git )/m);
  return parts.filter((part) => part.startsWith("diff --git ") && (part.includes(` b/${path}\n`) || part.includes(` a/${path} `))).join("");
}

// ------------------------------------------------------------------ the editor: file tabs

let welcomeCache = null;
function showWelcome() { if (welcomeCache) $("editor").replaceChildren(welcomeCache); }

function drawTabs() {
  $("file-tabs").replaceChildren(...state.tabs.map((tab) => el("div", {
    class: `tab${tab.id === state.activeTab ? " on" : ""}`, role: "tab", title: tab.path,
    onclick: () => activateTab(tab.id), onauxclick: (ev) => { if (ev.button === 1) closeTab(tab.id); } },
  tab.kind === "diff" ? "± " : "", baseName(tab.path),
  el("button", { type: "button", class: "x", "aria-label": "close", onclick: (ev) => { ev.stopPropagation(); closeTab(tab.id); } }, "×"))));
}

function openFile(path, line) {
  const id = `file:${path}`;
  if (!state.tabs.some((t) => t.id === id)) state.tabs.push({ id, kind: "file", path, line });
  else if (line) state.tabs.find((t) => t.id === id).line = line;
  activateTab(id);
  revealFile(path);
}
function openDiff(path) {
  const id = `diff:${path}`;
  if (!state.tabs.some((t) => t.id === id)) state.tabs.push({ id, kind: "diff", path });
  activateTab(id);
}
function closeTab(id) {
  const index = state.tabs.findIndex((t) => t.id === id);
  if (index < 0) return;
  state.tabs.splice(index, 1);
  if (state.activeTab === id) {
    const next = state.tabs[Math.min(index, state.tabs.length - 1)];
    state.activeTab = "";
    if (next) activateTab(next.id); else { drawTabs(); showWelcome(); linkTo(); }
  } else drawTabs();
}

async function activateTab(id) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return;
  const editor = $("editor");
  const previous = state.tabs.find((t) => t.id === state.activeTab);
  if (previous && previous.id !== id) previous.scroll = editor.scrollTop;
  state.activeTab = id;
  drawTabs();
  linkTo();
  if (tab.kind === "diff") { drawDiffTab(tab); return; }
  try {
    const data = await api("GET", projectPath(`/file?path=${encodeURIComponent(tab.path)}`));
    if (state.activeTab !== id) return;
    drawFileTab(tab, data);
  } catch (err) {
    editor.replaceChildren(el("div", { class: "error", style: "padding: 16px" }, err.message));
  }
}

function fileBar(tab, extra) {
  const parts = tab.path.split("/");
  return el("div", { class: "file-bar" },
    el("span", { class: "crumb" }, parts.length > 1 ? `${parts.slice(0, -1).join(" / ")} / ` : "", el("b", {}, parts.at(-1))),
    el("span", { class: "spacer" }),
    extra || null,
    el("button", { type: "button", class: "small", title: "Mention this file in the message box", onclick: () => insertMention(tab.path) }, "@ Ask agent"),
    copyButton(() => tab.path),
    el("button", { type: "button", class: "small", title: "Reload", onclick: () => activateTab(tab.id) }, "↻"));
}

function drawFileTab(tab, data) {
  const editor = $("editor");
  const view = el("div", { class: "file-view" });
  const git = state.git.get(tab.path);
  const diffButton = git && git !== "U" ? el("button", { type: "button", class: "small", onclick: () => openDiff(tab.path) }, "± Diff") : null;
  view.append(fileBar(tab, diffButton));
  if (data.binary) {
    view.append(el("p", { class: "muted", style: "padding: 16px" }, `A binary file (${sizeText(data.size)}); it is not shown.`));
  } else {
    const code = codeView(data.text, tab.path, { numbered: true, maxLines: 20000 });
    code.addEventListener("click", (ev) => {
      const ln = ev.target.closest(".ln");
      if (!ln) return;
      const line = Number(ln.textContent);
      code.querySelectorAll(".line.hl").forEach((n) => n.classList.remove("hl"));
      ln.parentElement.classList.add("hl");
      tab.line = line;
      insertMention(`${tab.path}:${line}`);
    });
    view.append(code);
    if (data.truncated) view.append(el("p", { class: "muted", style: "padding: 8px 16px" }, "Shown up to 1 MB."));
  }
  const keep = editor.scrollTop;
  editor.replaceChildren(view);
  if (tab.line) {
    const row = view.querySelectorAll("pre.code .line")[tab.line - 1];
    if (row) { row.classList.add("hl"); if (!tab.shown) row.scrollIntoView({ block: "center" }); }
    if (tab.shown) editor.scrollTop = keep;
  } else editor.scrollTop = tab.shown ? keep : (tab.scroll || 0);
  tab.shown = true;
}

function drawDiffTab(tab) {
  const editor = $("editor");
  const diff = fileDiff(tab.path);
  const view = el("div", { class: "file-view" }, fileBar(tab, el("button", { type: "button", class: "small", onclick: () => openFile(tab.path) }, "Open file")));
  if (diff) view.append(codeView(diff, "diff", { numbered: false, maxLines: 20000 }));
  else view.append(el("p", { class: "muted", style: "padding: 16px" },
    state.git.get(tab.path) === "U" ? "A new file that git does not track yet." : "No diff for this file."));
  editor.replaceChildren(view);
}

function insertMention(ref) {
  const box = $("message");
  if ($("composer").hidden) startDraft();
  box.value = `${box.value}${box.value && !box.value.endsWith(" ") ? " " : ""}@${ref} `;
  box.focus();
  autosize();
}

// ------------------------------------------------------------------ terminals

function isDark() {
  const theme = localStorage.getItem("crit-theme") || "system";
  return theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

// The terminal follows the page's theme. Light gets its own ANSI colours: the usual ones
// (yellow, white, bright cyan) cannot be read on a light background.
function termTheme() {
  const css = getComputedStyle(document.documentElement);
  const common = { background: css.getPropertyValue("--term-bg").trim(), foreground: css.getPropertyValue("--term-fg").trim(),
    cursor: css.getPropertyValue("--accent").trim(), cursorAccent: css.getPropertyValue("--term-bg").trim() };
  if (isDark()) {
    return { ...common, selectionBackground: "rgba(79,193,189,.35)",
      black: "#5c5a55", red: "#ef8478", green: "#8fd19e", yellow: "#e2c06a", blue: "#85b4ff", magenta: "#c79bf0", cyan: "#7fd3d6", white: "#d9d6cf",
      brightBlack: "#7a776f", brightRed: "#ff9d92", brightGreen: "#a8e3b4", brightYellow: "#f2d48a", brightBlue: "#a3c7ff",
      brightMagenta: "#dab8f7", brightCyan: "#9fe3e5", brightWhite: "#f5f3ee" };
  }
  return { ...common, selectionBackground: "rgba(15,123,122,.22)",
    black: "#1f1e1b", red: "#b4382f", green: "#2f7d47", yellow: "#8a6100", blue: "#2459b3", magenta: "#8a3fb3", cyan: "#16727a", white: "#8b897f",
    brightBlack: "#6f6d66", brightRed: "#c8473d", brightGreen: "#3a9156", brightYellow: "#9c6f00", brightBlue: "#2f6bd0",
    brightMagenta: "#9d4fc7", brightCyan: "#1a858e", brightWhite: "#4a4843" };
}

async function loadTerminals() {
  if (!state.project) return;
  try {
    const data = await api("GET", projectPath("/terminals"));
    if (!data.supported) { $("sb-terminal").hidden = true; return; }
    for (const info of data.terminals.filter((t) => t.alive)) attachTerminal(info, false);
    if (state.terms.size) showTerminalPanel(localStorage.getItem("crit-terminal") === "1");
    drawTermTabs();
  } catch (err) { /* no terminals */ }
}

function showTerminalPanel(show) {
  $("terminal-panel").hidden = !show;
  $("term-toggle").classList.toggle("on", show);
  $("term-splitter").hidden = !show;
  localStorage.setItem("crit-terminal", show ? "1" : "0");
  if (show) setTimeout(fitTerminals, 0);
}

async function newTerminal() {
  if (!state.project) return;
  showTerminalPanel(true);
  try {
    const info = await api("POST", projectPath("/terminals"), { cols: 100, rows: 30 });
    attachTerminal(info, true);
  } catch (err) { alert(`Terminal: ${err.message}`); }
}

function attachTerminal(info, focus) {
  if (state.terms.has(info.id)) return;
  const box = el("div", { class: "term" });
  $("term-body").append(box);
  const term = new window.Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
    fontSize: 13, cursorBlink: true, scrollback: 5000, theme: termTheme() });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(box);
  const used = new Set([...state.terms.values()].map((t) => t.name));
  let number = 1;
  while (used.has(String(number))) number += 1;
  const entry = { id: info.id, term, fit, box, controller: new AbortController(), seq: 0, alive: true,
    name: String(number), sending: Promise.resolve(), pending: "" };
  state.terms.set(info.id, entry);
  // Keys go out in order; a burst (a paste, a held key) goes as one request.
  term.onData((data) => {
    entry.pending += data;
    entry.sending = entry.sending.then(async () => {
      if (!entry.pending) return;
      const chunk = entry.pending;
      entry.pending = "";
      try { await api("POST", projectPath(`/terminals/${entry.id}/input`), { data: chunk }); } catch (err) { /* ended */ }
    });
  });
  term.onResize(({ cols, rows }) => { api("POST", projectPath(`/terminals/${entry.id}/resize`), { cols, rows }).catch(() => {}); });
  const follow = async () => {
    while (entry.alive && !entry.controller.signal.aborted) {
      try {
        await streamEvents(projectPath(`/terminals/${entry.id}/stream?since=${entry.seq}`), entry.controller.signal, (event) => {
          entry.seq = Math.max(entry.seq, Number(event.seq || 0));
          if (event.type === "output") term.write(event.data || "");
          else if (event.type === "exit") {
            entry.alive = false;
            term.write(`\r\n\x1b[2m[the shell ended${event.code != null ? ` with code ${event.code}` : ""}]\x1b[0m\r\n`);
            drawTermTabs();
          }
        });
      } catch (err) {
        if (entry.controller.signal.aborted || err.status === 404) { entry.alive = false; drawTermTabs(); return; }
      }
      if (entry.alive) await new Promise((r) => setTimeout(r, 1000));
    }
  };
  follow();
  activateTerminal(info.id, focus);
}

function activateTerminal(id, focus) {
  state.activeTerm = id;
  for (const entry of state.terms.values()) entry.box.hidden = entry.id !== id;
  drawTermTabs();
  if (focus) showTerminalPanel(true);
  const entry = state.terms.get(id);
  setTimeout(() => { fitTerminals(); if (focus && entry) entry.term.focus(); }, 0);
}

function drawTermTabs() {
  $("term-tabs").replaceChildren(...[...state.terms.values()].map((entry) => el("button", {
    type: "button", class: `ttab${entry.id === state.activeTerm ? " on" : ""}${entry.alive ? "" : " dead"}`,
    onclick: () => activateTerminal(entry.id, true) },
  `▣ shell ${entry.name}`,
  el("span", { class: "x", title: "Close", onclick: (ev) => { ev.stopPropagation(); closeTerminal(entry.id); } }, "×"))));
  $("sb-terminal").textContent = state.terms.size ? `▣ Terminal (${state.terms.size})` : "▣ Terminal";
}

function detachTerminal(id) {
  const entry = state.terms.get(id);
  if (!entry) return;
  entry.controller.abort();
  entry.term.dispose();
  entry.box.remove();
  state.terms.delete(id);
  if (state.activeTerm === id) state.activeTerm = "";
  drawTermTabs();
}

async function closeTerminal(id) {
  await api("DELETE", projectPath(`/terminals/${id}`)).catch(() => {});
  detachTerminal(id);
  const next = [...state.terms.keys()].pop();
  if (next) activateTerminal(next, true); else showTerminalPanel(false);
}

function fitTerminals() {
  const entry = state.terms.get(state.activeTerm);
  if (entry && !$("terminal-panel").hidden) { try { entry.fit.fit(); } catch (err) { /* not laid out yet */ } }
}

function toggleTerminal() {
  if (!$("terminal-panel").hidden) { showTerminalPanel(false); return; }
  if (!state.terms.size) newTerminal();
  else activateTerminal(state.activeTerm || [...state.terms.keys()][0], true);
}

// ------------------------------------------------------------------ agents

async function loadAgents() {
  if (!state.project) return;
  const data = await api("GET", projectPath("/sessions"));
  state.agents = data.sessions.filter((row) => row.live || row.turns);
  drawAgentSelect();
  const current = state.agents.find((row) => row.id === state.agent);
  if (current) showAgentState(current);
}

function agentMark(row) {
  if (row.pending && row.pending.length) return "◆ ";
  if (row.state === "running") return "● ";
  return row.live ? "○ " : "  ";
}

function drawAgentSelect() {
  const select = $("agent-select");
  if (document.activeElement === select) return;  // do not redraw a list the person has open
  const options = [el("option", { value: "" }, state.agents.length ? "Choose an agent…" : "No agents yet")];
  for (const row of state.agents) {
    options.push(el("option", { value: row.id },
      `${agentMark(row)}${row.title || row.id.slice(0, 15)}${row.pending && row.pending.length ? "  (needs you)" : ""}  · ${ago(row.updated || row.created)}`));
  }
  if (state.draft) options.splice(1, 0, el("option", { value: "__draft" }, "＋ New chat"));
  select.replaceChildren(...options);
  select.value = state.draft ? "__draft" : (state.agent || "");
}

function showModeButtons(mode) {
  for (const button of $("modes").querySelectorAll("button")) {
    button.setAttribute("aria-checked", button.dataset.mode === mode ? "true" : "false");
  }
}

// A new chat: nothing is asked. The first message makes the agent (its title is that message),
// in the mode the buttons show and the project's role unless /role picked another.
function startDraft() {
  if (!state.project) { $("project-dialog").showModal(); return; }
  closeAgent();
  state.draft = true;
  state.draftRole = "";
  $("empty").hidden = true;
  $("draft-hint").hidden = false;
  $("conversation").hidden = true;
  $("composer").hidden = false;
  $("chat-bar").hidden = false;
  showModeButtons(state.draftMode);
  drawAgentSelect();
  linkTo();
  $("message").focus();
}

async function startFromDraft(message) {
  const body = { title: short(message, 60), mode: state.draftMode, message };
  if (state.draftRole) body.agent = state.draftRole;
  try {
    const info = await api("POST", projectPath("/sessions"), body);
    state.draft = false;
    await loadAgents();
    await openAgent(info.id);
  } catch (err) { alert(`Could not start the chat: ${err.message}`); }
}

function showAgentState(row) {
  state.info = row;
  for (const button of $("modes").querySelectorAll("button")) {
    button.setAttribute("aria-checked", button.dataset.mode === row.mode ? "true" : "false");
  }
}

function closeAgent() {
  state.draft = false;
  $("draft-hint").hidden = true;
  if (state.stream) state.stream.abort();
  state.stream = null;
  state.agent = "";
  state.info = null;
  state.todos = [];
  drawTodos();
  finishTask(null);
  $("conversation").hidden = true;
  $("composer").hidden = true;
  $("chat-bar").hidden = true;
  $("status").hidden = true; $("send-stop").hidden = true;
  $("requests").replaceChildren();
  $("empty").hidden = false;
  drawAgentSelect();
}

async function openAgent(id) {
  if (!id) { closeAgent(); linkTo(); return; }
  closeAgent();
  state.agent = id;
  state.seen = new Set();
  state.answered = new Set();
  state.lastSeq = 0;
  state.usage = { prompt: 0, completion: 0, lastPrompt: 0 };
  $("log").replaceChildren();
  $("empty").hidden = true;
  $("conversation").hidden = false;
  $("composer").hidden = false;
  $("chat-bar").hidden = false;
  linkTo();
  try { showAgentState(await api("GET", agentPath(""))); } catch (err) { if (String(err.message) === "unauthorized") return; }
  drawAgentSelect();
  drawUsage();
  $("message").focus();
  follow(id);
}

async function follow(id) {
  const controller = new AbortController();
  state.stream = controller;
  while (state.agent === id && !controller.signal.aborted) {
    let quiet = null;
    try {
      state.replaying = state.lastSeq === 0;
      quiet = setTimeout(endReplay, 500);
      await streamEvents(agentPath(`/events?since=${state.lastSeq}`), controller.signal, (event) => {
        onEvent(event);
        clearTimeout(quiet);
        quiet = setTimeout(endReplay, 400);  // the history arrives in one burst
      });
    } catch (err) {
      clearTimeout(quiet);
      if (controller.signal.aborted) return;
      if (err.status === 404) {
        note("This agent is not in this project any more.", "bad");
        state.agent = "";
        linkTo();
        return;
      }
      setConn("reconnecting…", "bad");
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

function endReplay() {
  if (!state.replaying) return;
  state.replaying = false;
  setConn("connected", "ok");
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
  if (["edit_file", "write_files", "apply_patch", "move_file", "delete_file"].includes(event.tool) && !state.replaying) refreshFilesSoon();
  updateStatus();
}

let refreshTimer = null;
function refreshFilesSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    await Promise.all([loadTree(), loadGit()]);
    const tab = state.tabs.find((t) => t.id === state.activeTab);
    if (tab) activateTab(tab.id);
  }, 600);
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
  dropLiveThinking();   // a stopped task: what streamed is not the turn's thinking
  const task = state.task;
  state.task = null;
  $("status").hidden = true; $("send-stop").hidden = true;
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

// The thinking as it streams (model_stream events, not kept): a closed box whose title is a ticker of the newest
// words, so a long think shows motion; open it to read along. assistant_turn replaces it with the whole thinking.
function liveThinking(piece) {
  let box = state.liveThinking;
  if (!box || !box.isConnected) {
    box = el("details", { class: "thinking live" }, el("summary", {}, "Thinking…"), el("div", { class: "body" }, ""));
    box.text = "";
    state.liveThinking = box;
    add(el("li", {}, box));
  }
  box.text = (box.text + piece).slice(-40000);
  box.querySelector(".body").textContent = box.text;
  const tail = box.text.replace(/\s+/g, " ").trim().slice(-110);
  box.querySelector("summary").textContent = `Thinking… ${tail.length >= 110 ? "…" + tail.slice(tail.indexOf(" ") + 1) : tail}`;
}
function dropLiveThinking() {
  const box = state.liveThinking;
  if (box && box.parentElement) box.parentElement.remove();
  state.liveThinking = null;
}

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
    el("summary", {}, `${label} `, el("span", { class: "add" }, `+${added}`), " ", el("span", { class: "del" }, `−${removed}`)));
  box.addEventListener("toggle", () => {
    if (box.open && box.childNodes.length === 1) {
      const links = el("div", { class: "muted", style: "font-size: 12px; margin: 4px 0" }, "Open: ",
        ...files.flatMap((f, i) => [i ? ", " : "", el("button", { type: "button", class: "link", onclick: () => openFile(f) }, f)]));
      const wrap = mk("div", "codeblock");
      const head = mk("div", "codeblock-head");
      head.append(mk("span", "muted", "diff"), copyButton(() => diff));
      wrap.append(head, codeView(diff, "diff"));
      box.append(links, wrap);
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
  drawTodos();
}
function drawTodos() {
  const strip = $("todo-strip");
  if (!state.todos.length) { strip.hidden = true; return; }
  strip.hidden = false;
  const done = state.todos.filter((t) => t.status === "completed").length;
  const now = state.todos.find((t) => t.status === "in_progress");
  $("todo-summary").textContent = `Plan ${done}/${state.todos.length}${now ? ` · ${short(now.content, 50)}` : ""}`;
  const mark = { completed: "✓", in_progress: "▸", pending: "○" };
  $("todos").replaceChildren(...state.todos.map((t) => el("li", { class: t.status }, el("span", {}, mark[t.status] || "○"), el("span", {}, t.content))));
}

function onEvent(event) {
  const seq = Number(event.seq || 0);
  if (seq && state.seen.has(seq)) return;
  if (seq) { state.seen.add(seq); state.lastSeq = Math.max(state.lastSeq, seq); }
  switch (event.type) {
    case "user_message":
      document.querySelectorAll(".msg-user.queued").forEach((node) => { if (node.dataset.text === (event.text || "").trim()) node.remove(); });
      add(el("li", { class: "msg-user" }, event.text || ""));
      startTask(event);
      break;
    case "assistant_turn": {
      const usage = event.usage || {};
      if (usage.prompt) { state.usage.prompt += usage.prompt; state.usage.lastPrompt = usage.prompt + (usage.completion || 0); }
      if (usage.completion) state.usage.completion += usage.completion;
      drawUsage();
      dropLiveThinking();   // the whole thinking of this turn replaces what streamed
      if ((event.reasoning || "").trim()) addThinking(event.reasoning.trim(), Number(event.seconds || 0));
      break;
    }
    case "model_stream":
      if (event.part === "thinking" && state.task) liveThinking(event.text || "");
      break;
    case "assistant_text":
      if ((event.text || "").trim()) { const li = el("li", { class: "msg-assistant" }); li.append(renderMarkdown(event.text)); add(li); }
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
      if (!state.replaying) { loadAgents(); refreshFilesSoon(); }
      break;
    case "error": note(event.message || "error", "bad"); break;
    case "session_closed":
      note("This agent's session closed. Send a message to open it again.");
      if (!state.replaying) loadAgents();
      break;
    case "mode_changed":
      if (state.info && event.mode) { state.info.mode = event.mode; showAgentState(state.info); }
      break;
    default: break;
  }
}

// ------------------------------------------------------------------ the working line and usage

let ticker = null;
function showStatus() { if (!ticker) ticker = setInterval(updateStatus, 1000); updateStatus(); }
function updateStatus() {
  const task = state.task;
  if (!task || state.replaying) { $("status").hidden = true; $("send-stop").hidden = true; return; }
  $("status").hidden = false;
  $("send-stop").hidden = false;
  const waiting = $("requests").childElementCount > 0;
  refreshLive();
  const shown = !waiting && task.activity === "Thinking" ? liveText() : null;
  $("status-text").textContent = waiting ? "Waiting for your answer…" : shown && shown.verb ? `${shown.verb}…` : `${task.activity}…`;
  const tokens = shown && shown.meta ? ` · ${shown.meta}` : state.usage.completion ? ` · ↓ ${kTokens(state.usage.completion)}` : "";
  $("status-meta").textContent = `(${elapsed(Date.now() - task.started)}${tokens} · esc to stop)`;
}
// What the model server does right now (GET /v1/model/activity: llama.cpp /slots, counts only), so a long wait
// shows progress: reading the context · 14k tokens so far, or ↓ 812 tokens · 38/s, or that another agent has the model.
const live = { last: null, at: 0, busy: false, rate: 0, readRate: 0 };
async function refreshLive() {
  if (live.busy || Date.now() - live.at < 700) return;
  live.busy = true;
  try {
    const m = await api("GET", "/v1/model/activity");
    const prev = live.last, now = Date.now(), dt = prev ? (now - prev.t) / 1000 : 0;
    const smooth = (old, v) => (old ? old * 0.6 + v * 0.4 : v);
    if (prev && dt > 0 && prev.state === m.state) {
      if (m.state === "writing" && m.written > prev.written) live.rate = smooth(live.rate, (m.written - prev.written) / dt);
      if (m.state === "reading" && m.read > prev.read) live.readRate = smooth(live.readRate, (m.read - prev.read) / dt);
    } else if (m.state === "reading") live.readRate = 0;
    m.t = now;
    live.last = m;
  } catch {
    live.last = null;
  } finally {
    live.at = Date.now();
    live.busy = false;
  }
}
function liveText() {
  const m = live.last;
  if (!m || m.state === "unknown" || m.state === "idle") return null;
  if (m.busy && !m.ours) return { verb: "Waiting for the model", meta: "it is busy with another agent; crit is next" };
  if (m.state === "reading") {   // llama.cpp counts the prompt as it goes: no total, so no percentage or time left
    return { verb: "Reading the context", meta: [`${kTokens(m.read)} tokens so far`, live.readRate ? `${kTokens(Math.round(live.readRate))}/s` : "", m.cached > 200 ? `${kTokens(m.cached)} cached` : ""].filter(Boolean).join(" · ") };
  }
  return { verb: "", meta: `↓ ${kTokens(m.written)} tokens${live.rate ? ` · ${Math.round(live.rate)}/s` : ""}` };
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
      el("button", { type: "button", onclick: () => send({ decision: "always" }) }, "Always ", el("kbd", {}, "A")),
      el("button", { type: "button", onclick: () => send({ decision: "no", reason: reason.value }) }, "No ", el("kbd", {}, "N"))),
    reason);
  } else if (event.kind === "plan_review") {
    const feedback = el("textarea", { rows: 2, placeholder: "what to change (for No)" });
    box.append(el("h4", {}, "The plan is ready. Build it?"), el("div", { class: "buttons" },
      el("button", { type: "button", class: "primary", onclick: () => send({ decision: "auto" }) }, "Yes, run it"),
      el("button", { type: "button", onclick: () => send({ decision: "edits" }) }, "Ask before commands"),
      el("button", { type: "button", onclick: () => send({ decision: "ask" }) }, "Ask before each step"),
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

// ------------------------------------------------------------------ sending and commands

async function sendMessage(text) {
  const message = text.trim();
  if (!message) return;
  if (state.draft) {
    state.history = [message, ...state.history.filter((m) => m !== message)].slice(0, 100);
    localStorage.setItem("crit-history", JSON.stringify(state.history));
    startFromDraft(message);
    return;
  }
  if (!state.agent) return;
  state.history = [message, ...state.history.filter((m) => m !== message)].slice(0, 100);
  localStorage.setItem("crit-history", JSON.stringify(state.history));
  state.historyAt = -1;
  if (state.task) add(el("li", { class: "msg-user queued", "data-text": message, title: "queued: runs when the current task ends" }, message));
  try { await api("POST", agentPath("/messages"), { text: message }); loadAgents(); }
  catch (err) { note(`Not sent: ${err.message}`, "bad"); }
}
async function setMode(mode) {
  if (!MODES.includes(mode)) return;
  localStorage.setItem("crit-mode", mode);
  if (state.draft) { state.draftMode = mode; showModeButtons(mode); return; }
  if (!state.agent) return;
  try { await api("PUT", agentPath("/mode"), { mode }); if (state.info) { state.info.mode = mode; showAgentState(state.info); } }
  catch (err) { note(err.message, "bad"); }
}
async function stopTask() {
  if (!state.agent || !state.task) return;
  state.task.activity = "Stopping";
  $("send-stop").disabled = true;
  updateStatus();
  try { await api("POST", agentPath("/cancel")); }
  catch (err) { alert(`Could not stop: ${err.message || err}`); }
  finally { $("send-stop").disabled = false; }
}
async function undo() {
  if (!state.agent) return;
  try {
    const done = await api("POST", agentPath("/undo"));
    const restored = Array.isArray(done.restored) ? done.restored.length : 0;
    note(restored ? `Undo: restored ${plural(restored, "file")}.` : "Undo: nothing to restore.", "good");
    refreshFilesSoon();
  } catch (err) { note(`Undo: ${err.message}`, "bad"); }
}
async function fork() {
  if (!state.agent) return;
  try { const info = await api("POST", agentPath("/fork"), {}); await loadAgents(); openAgent(info.id); }
  catch (err) { note(`Fork: ${err.message}`, "bad"); }
}
function toggleDetails() {
  state.details = !state.details;
  localStorage.setItem("crit-details", state.details ? "1" : "0");
  if (state.agent) note(state.details ? "Tool steps on (Ctrl+O to hide)." : "Tool steps off (Ctrl+O to show).");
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
    case "/terminal": newTerminal(); return true;
    case "/new": startDraft(); return true;
    case "/role": {
      const found = state.roles.find((r) => r.id === arg || r.label.toLowerCase() === String(arg || "").toLowerCase());
      if (!state.draft) note("/role sets the role of a new chat, before its first message.");
      else if (!found) alert(`Roles: ${state.roles.map((r) => r.id).join(", ")}`);
      else { state.draftRole = found.id; $("draft-hint").querySelector(".muted").textContent = `Role: ${found.label}. Permissions: the buttons above.`; }
      return true;
    }
    case "/help": $("help-dialog").showModal(); return true;
    default: return false;
  }
}

// ------------------------------------------------------------------ the composer: / and @

function autosize() { const box = $("message"); box.style.height = "auto"; box.style.height = `${Math.min(220, box.scrollHeight)}px`; }
let searchTimer = null;
function updateSuggest() {
  const box = $("message");
  const upto = box.value.slice(0, box.selectionStart);
  const slash = /^\/(\w*)$/.exec(upto);
  const at = /(^|\s)@([\w./:-]*)$/.exec(upto);
  if (slash) {
    drawSuggest(SLASH.filter(([cmd]) => cmd.startsWith(`/${slash[1]}`))
      .map(([cmd, arg, desc]) => ({ value: cmd + (arg ? " " : ""), label: cmd, desc: arg ? `${arg} — ${desc}` : desc })), "slash", 0);
  } else if (at && state.project) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      try {
        const data = await api("GET", projectPath(`/files/search?q=${encodeURIComponent(at[2].split(":")[0])}`));
        drawSuggest(data.files.slice(0, 12).map((path) => ({ value: path, label: path, desc: "" })), "at", upto.length - at[2].length - 1);
      } catch (err) { hideSuggest(); }
    }, 120);
  } else hideSuggest();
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

// ------------------------------------------------------------------ dialogs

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
  const inTerminal = !!document.activeElement?.closest(".terminal-panel");
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) || inTerminal;
  if (document.querySelector("dialog[open]")) return;
  // Alt+T: the terminal, also from inside it (Ctrl+` too, where the keyboard has it).
  if ((ev.altKey && !ev.ctrlKey && ev.code === "KeyT") || (ev.ctrlKey && ev.key === "`")) { ev.preventDefault(); toggleTerminal(); return; }
  if (inTerminal) return;  // the shell gets every other key
  if (ev.key === "Escape" && state.task) { ev.preventDefault(); stopTask(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "p") { ev.preventDefault(); $("tree-filter").focus(); $("tree-filter").select(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "o") { ev.preventDefault(); toggleDetails(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "k") { ev.preventDefault(); startDraft(); return; }
  if (ev.ctrlKey && ev.key.toLowerCase() === "l") { ev.preventDefault(); $("message").focus(); return; }
  // Alt+W, not Ctrl+W: the browser closes its own tab on Ctrl+W before the page sees it.
  if (ev.altKey && !ev.ctrlKey && ev.code === "KeyW" && state.activeTab) { ev.preventDefault(); closeTab(state.activeTab); return; }
  if (ev.shiftKey && ev.key === "Tab" && (state.agent || state.draft) && document.activeElement === $("message")) {
    ev.preventDefault();
    const now = state.draft ? state.draftMode : (state.info ? state.info.mode : "ask");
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
  welcomeCache = $("welcome");
  $("login-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.token = $("login-token").value.trim();
    sessionStorage.setItem("crit-token", state.token);
    start();
  });
  $("theme").addEventListener("click", cycleTheme);
  $("help").addEventListener("click", () => $("help-dialog").showModal());
  $("help-close").addEventListener("click", () => $("help-dialog").close());
  $("project").addEventListener("change", () => selectProject($("project").value));
  $("add-project").addEventListener("click", () => $("project-dialog").showModal());
  $("project-cancel").addEventListener("click", () => $("project-dialog").close());
  $("project-form").addEventListener("submit", (ev) => { ev.preventDefault(); $("project-dialog").close(); createProject(); });
  $("tree-refresh").addEventListener("click", () => { loadTree(); loadGit(); });
  $("tree-collapse").addEventListener("click", () => { state.open.clear(); localStorage.setItem(`crit-open:${state.project}`, "[]"); drawTree(); });
  $("tree-filter").addEventListener("input", findFiles);
  $("tree-filter").addEventListener("keydown", (ev) => {
    const items = [...$("tree-results").querySelectorAll("button")];
    const at = items.findIndex((b) => b.classList.contains("on"));
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!items.length) return;
      items[at]?.classList.remove("on");
      items[(at + (ev.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].classList.add("on");
    } else if (ev.key === "Enter") { ev.preventDefault(); items[Math.max(0, at)]?.click(); }
    else if (ev.key === "Escape") { clearFind(); ev.target.blur(); }
  });
  $("changes-head").addEventListener("click", () => { $("changes").hidden = !$("changes").hidden; });
  $("agent-select").addEventListener("change", () => {
    const value = $("agent-select").value;
    if (value !== "__draft") openAgent(value);
  });
  $("new-agent").addEventListener("click", startDraft);
  $("empty-new").addEventListener("click", startDraft);
  $("modes").addEventListener("click", (ev) => { const mode = ev.target.closest("button")?.dataset.mode; if (mode) setMode(mode); });
  $("undo").addEventListener("click", undo);
  $("fork").addEventListener("click", fork);
  $("term-new").addEventListener("click", newTerminal);
  $("term-hide").addEventListener("click", () => showTerminalPanel(false));
  $("sb-terminal").addEventListener("click", toggleTerminal);
  $("term-toggle").addEventListener("click", toggleTerminal);
  $("welcome-terminal").addEventListener("click", toggleTerminal);
  window.addEventListener("resize", fitTerminals);

  const box = $("message");
  box.addEventListener("input", () => { autosize(); updateSuggest(); });
  box.addEventListener("keydown", (ev) => {
    if (!$("suggest").hidden && state.suggest.items.length) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); moveSuggest(ev.key === "ArrowDown" ? 1 : -1); return; }
      if (ev.key === "Tab" || (ev.key === "Enter" && state.suggest.kind === "at")) { ev.preventDefault(); acceptSuggest(); return; }
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); hideSuggest(); return; }
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $("composer").requestSubmit(); return; }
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
  $("send-stop").addEventListener("click", stopTask);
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
  wireSplitters();
}

async function start() {
  // No token in this tab: ask anyway. A host started with --no-token answers, and one that needs
  // a token answers 401, which shows the sign-in box.
  try {
    state.health = await api("GET", "/v1/health");
    $("sb-model").textContent = state.health.model || "";
    state.roles = (await api("GET", "/v1/roles")).roles;
    $("login").hidden = true;
    $("app").hidden = false;
    setConn("connected", "ok");
    const projects = await loadProjects();
    const wanted = state.link.project || localStorage.getItem("crit-project") || (projects[0] && projects[0].name) || "";
    if (wanted && projects.some((p) => p.name === wanted)) {
      await selectProject(wanted);
      if (state.link.file) openFile(state.link.file);
      if (state.link.agent) await openAgent(state.link.agent);
    }
    drawUsage();
    if (window.Notification && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  } catch (err) {
    if (String(err.message) !== "unauthorized") setConn("cannot reach crit host", "bad");
  }
}

restorePanes();
applyTheme();
takeToken();
wire();
start();
setInterval(() => {
  if (!$("app").hidden && !document.hidden) {
    loadAgents().catch(() => {});
    loadProjects().catch(() => {});
    if (!state.task) loadGit().catch(() => {});
  }
}, 6000);
