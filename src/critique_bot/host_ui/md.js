// SPDX-License-Identifier: Apache-2.0
// Markdown and code for the crit host page. Builds DOM nodes, never HTML strings:
// whatever a model writes is shown as text.
"use strict";

(function () {
  const KEYWORDS = new Set((
    "abstract as assert async await break case catch class const continue def default del delete do elif else enum " +
    "export extends final finally fn for from fun func function go if impl import in instanceof interface internal is " +
    "lambda let loop match mod module mut namespace new nonlocal not object of operator or out override package pass " +
    "private protected pub public raise return sealed self static struct super switch synchronized template this throw " +
    "throws trait try type typedef typeof union unsafe use using val var virtual void volatile when where while with " +
    "yield true false null nil None True False undefined int long short char float double bool boolean string String " +
    "auto unsigned signed size_t uint8_t uint16_t uint32_t uint64_t int32_t int64_t sizeof include define ifdef ifndef " +
    "endif pragma echo fi then esac done local readonly export"
  ).split(" "));

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ------------------------------------------------------------------ code highlighting

  const LANG_ALIAS = { py: "python", js: "javascript", ts: "typescript", sh: "bash", shell: "bash", zsh: "bash",
    kt: "kotlin", kts: "kotlin", rs: "rust", yml: "yaml", md: "markdown", h: "c", hpp: "cpp", cc: "cpp", cxx: "cpp",
    mk: "make", bp: "json", aidl: "java", rc: "bash" };

  function langOf(name) {
    const lower = String(name || "").toLowerCase();
    const ext = lower.includes(".") ? lower.split(".").pop() : lower;
    return LANG_ALIAS[ext] || ext;
  }

  function commentStyle(lang) {
    if (["python", "bash", "yaml", "make", "toml", "ruby", "perl", "r", "dockerfile", "conf", "ini"].includes(lang)) return "#";
    if (["sql", "lua", "haskell"].includes(lang)) return "--";
    return "//";
  }

  // One pass over a line: strings, comments, numbers, keywords. Good enough for reading code.
  function highlightLine(line, lang, state) {
    const out = document.createDocumentFragment();
    const hash = commentStyle(lang);
    let i = 0;
    let plain = "";
    const flush = () => { if (plain) { out.append(document.createTextNode(plain)); plain = ""; } };
    const push = (cls, text) => { flush(); out.append(el("span", cls, text)); };
    if (state.block) {
      const end = line.indexOf("*/");
      if (end < 0) { push("tok-comment", line); return out; }
      push("tok-comment", line.slice(0, end + 2));
      i = end + 2;
      state.block = false;
    }
    while (i < line.length) {
      const rest = line.slice(i);
      const ch = line[i];
      if (hash !== "#" && rest.startsWith("/*")) {
        const end = line.indexOf("*/", i + 2);
        if (end < 0) { push("tok-comment", rest); state.block = true; return out; }
        push("tok-comment", line.slice(i, end + 2)); i = end + 2; continue;
      }
      if (rest.startsWith(hash) && !(hash === "#" && lang === "c")) { push("tok-comment", rest); return out; }
      if (ch === '"' || ch === "'" || ch === "`") {
        let j = i + 1;
        while (j < line.length && line[j] !== ch) j += line[j] === "\\" ? 2 : 1;
        push("tok-string", line.slice(i, j + 1)); i = j + 1; continue;
      }
      if (/[0-9]/.test(ch) && !/[A-Za-z_]/.test(line[i - 1] || "")) {
        const m = /^(0x[0-9a-fA-F]+|[0-9][0-9_]*(\.[0-9]+)?([eE][-+]?[0-9]+)?)[a-zA-Z]*/.exec(rest);
        push("tok-number", m[0]); i += m[0].length; continue;
      }
      if (/[A-Za-z_@$]/.test(ch)) {
        const m = /^[@$]?[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
        const word = m[0];
        if (KEYWORDS.has(word)) push("tok-keyword", word);
        else if (word[0] === "@") push("tok-meta", word);
        else if (line[i + word.length] === "(") push("tok-fn", word);
        else if (/^[A-Z][a-z0-9]/.test(word)) push("tok-type", word);
        else plain += word;
        i += word.length; continue;
      }
      plain += ch; i += 1;
    }
    flush();
    return out;
  }

  // Code with line numbers (numbered) or a plain block; diffs get +/- colours.
  function codeView(text, lang, opts) {
    const options = opts || {};
    const language = langOf(lang);
    const pre = el("pre", "code" + (options.numbered ? " numbered" : ""));
    const lines = String(text).replace(/\n$/, "").split("\n");
    const state = { block: false };
    const limit = options.maxLines || 4000;
    lines.slice(0, limit).forEach((line, index) => {
      const row = el("span", "line");
      if (options.numbered) row.append(el("span", "ln", String(index + 1)));
      const body = el("span", "lc");
      if (language === "diff" || language === "patch") {
        if (line.startsWith("+++") || line.startsWith("---")) body.className += " diff-file";
        else if (line.startsWith("@@")) body.className += " diff-hunk";
        else if (line.startsWith("+")) body.className += " diff-add";
        else if (line.startsWith("-")) body.className += " diff-del";
        body.textContent = line;
      } else if (language && language !== "text" && language !== "plain" && language !== "markdown") {
        body.append(highlightLine(line, language, state));
      } else {
        body.textContent = line;
      }
      if (!line) body.textContent = " ";
      row.append(body);
      pre.append(row);
    });
    if (lines.length > limit) pre.append(el("span", "muted", `… ${lines.length - limit} more lines`));
    return pre;
  }

  function copyButton(getText) {
    const button = el("button", "copy", "Copy");
    button.type = "button";
    button.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      try {
        await navigator.clipboard.writeText(getText());
        button.textContent = "Copied";
      } catch (err) {
        button.textContent = "Select and copy";
      }
      setTimeout(() => { button.textContent = "Copy"; }, 1500);
    });
    return button;
  }

  function codeBlock(text, lang) {
    const wrap = el("div", "codeblock");
    const head = el("div", "codeblock-head");
    head.append(el("span", "muted", lang || "text"), copyButton(() => text));
    wrap.append(head, codeView(text, lang));
    return wrap;
  }

  // ------------------------------------------------------------------ inline markdown

  function inline(text) {
    const out = document.createDocumentFragment();
    const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.append(document.createTextNode(text.slice(last, m.index)));
      if (m[1]) out.append(el("code", "inline", m[2]));
      else if (m[3] || m[4]) { const b = el("strong"); b.append(inline(m[3] || m[4])); out.append(b); }
      else if (m[5] || m[6]) { const i = el("em"); i.append(inline(m[5] || m[6])); out.append(i); }
      else if (m[7]) out.append(link(m[7], m[8]));
      else if (m[9]) out.append(link(m[9], m[9]));
      last = re.lastIndex;
    }
    if (last < text.length) out.append(document.createTextNode(text.slice(last)));
    return out;
  }

  // A link a model wrote can carry data out in its address (https://evil/?q=<code>). It shows
  // the whole address on hover and asks before the browser leaves for another site.
  function link(label, href) {
    if (!/^https?:\/\//i.test(href)) return document.createTextNode(label);  // no javascript:, no file:
    const a = el("a", "", label);
    a.href = href;
    a.title = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.referrerPolicy = "no-referrer";
    a.addEventListener("click", (ev) => {
      let host = "";
      try { host = new URL(href).host; } catch (err) { ev.preventDefault(); return; }
      if (host === location.host) return;
      if (!window.confirm(`Open this address the model wrote?\n\n${href}`)) ev.preventDefault();
    });
    return a;
  }

  // ------------------------------------------------------------------ blocks

  function render(source) {
    const root = el("div", "md");
    const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
      if (fence) {
        const close = fence[1];
        const body = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith(close)) { body.push(lines[i]); i += 1; }
        i += 1;
        root.append(codeBlock(body.join("\n"), fence[2]));
        continue;
      }
      if (!line.trim()) { i += 1; continue; }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const h = el(`h${Math.min(6, heading[1].length + 2)}`);
        h.append(inline(heading[2]));
        root.append(h); i += 1; continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { root.append(el("hr")); i += 1; continue; }
      if (/^\s*>/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { quote.push(lines[i].replace(/^\s*>\s?/, "")); i += 1; }
        const q = el("blockquote");
        q.append(render(quote.join("\n")));
        root.append(q); continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(lines[i]); i += 1; }
        root.append(table(rows));
        continue;
      }
      const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) {
        const ordered = /\d/.test(item[2]);
        const list = el(ordered ? "ol" : "ul");
        while (i < lines.length) {
          const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
          if (!m) {
            if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && list.lastChild) {
              list.lastChild.append(document.createTextNode(" "), inline(lines[i].trim())); i += 1; continue;
            }
            break;
          }
          const li = el("li");
          const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
          if (task) {
            li.className = "task" + (task[1] === " " ? "" : " done");
            li.append(el("span", "box", task[1] === " " ? "☐" : "☑"), inline(task[2]));
          } else {
            li.append(inline(m[3]));
          }
          if (m[1].length >= 2) li.className += " nested";
          list.append(li); i += 1;
        }
        root.append(list); continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\|)/.test(lines[i])) {
        para.push(lines[i]); i += 1;
      }
      if (!para.length) { para.push(line); i += 1; }
      const p = el("p");
      para.forEach((text, index) => { if (index) p.append(el("br")); p.append(inline(text)); });
      root.append(p);
    }
    return root;
  }

  function table(rows) {
    const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    const t = el("table");
    const head = el("tr");
    cells(rows[0]).forEach((cell) => { const th = el("th"); th.append(inline(cell)); head.append(th); });
    t.append(head);
    rows.slice(2).forEach((row) => {
      const tr = el("tr");
      cells(row).forEach((cell) => { const td = el("td"); td.append(inline(cell)); tr.append(td); });
      t.append(tr);
    });
    const wrap = el("div", "table-wrap");
    wrap.append(t);
    return wrap;
  }

  window.CritMD = { render, codeView, codeBlock, copyButton, langOf, el };
})();
