#!/usr/bin/env node
// Fill page.html from a review.json, as page.md describes. Node's standard library only.
//
//   node assets/fill.mjs review.json -o <folder>/index.html
import { readFileSync, writeFileSync } from "node:fs";

// Every match, as text: never a regex, never `$&`-style replacement patterns.
const rep = (s, a, b) => s.split(a).join(b);
const repOnce = (s, a, b) => { const i = s.indexOf(a); return i < 0 ? s : s.slice(0, i) + b + s.slice(i + a.length); };
const sub = (s, re, b) => s.replace(re, () => b);
// { too, so text holding "{{" is never taken for a slot
const E = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#x27;").replace(/{/g, "&#123;");
const N = (n) => Number(n).toLocaleString("en-US");
const ORDER = { issue: 1, question: 2, suggestion: 3, nit: 4, praise: 5 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const some = (x) => (Array.isArray(x) ? x.length > 0 : !!x && (typeof x !== "object" || Object.keys(x).length > 0));
const by = (key) => (a, b) => { const [x, y] = [key(a), key(b)]; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
const stripNum = (s) => s.replace(/^\s*\d+[.)]?\s+/, "");
const die = (msg) => { process.stderr.write(msg + "\n"); process.exit(1); };
// A COPY block of `text`: { at, end, tpl }. A list fills it, one copy per item.
const block = (text, name) => {
  const m = text.match(new RegExp(`<!-- COPY ${name}:.*?-->\\n(.*?)\\s*<!-- END ${name} -->`, "s"));
  if (!m) die(`page.html has no COPY ${name} block`);
  return { at: m.index, end: m.index + m[0].length, tpl: m[1] };
};
const fillIn = (text, name, items, render) => {
  const b = block(text, name);
  return text.slice(0, b.at) + items.map((it, i) => render(b.tpl, it, i)).join("\n") + text.slice(b.end);
};

const args = process.argv.slice(2);
let reviewPath, out;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-o" || args[i] === "--out") out = args[++i];
  else if (args[i].startsWith("--out=")) out = args[i].slice(6);
  else if (args[i] === "-h" || args[i] === "--help") { console.log("usage: fill.mjs review.json -o OUT"); process.exit(0); }
  else reviewPath = args[i];
}
if (!reviewPath || !out) die("usage: fill.mjs review.json -o OUT");

const r = JSON.parse(readFileSync(reviewPath, "utf8"));
const links = [r.pr.url, r.github_review_url, ...r.findings.map((f) => f.github_url)];
const bad = links.filter((u) => u && !String(u).startsWith("https://github.com/"));
if (bad.length) die(`fill.mjs: links must start with https://github.com/ (validate review.json first): ${JSON.stringify(bad)}`);
let page = readFileSync(new URL("../page.html", import.meta.url), "utf8");
// The choice block, written once in the finding card; each item that needs you gets one where page.html says CHOICE.
const cb = block(page, "choice"), CHOICE = cb.tpl;
page = page.slice(0, cb.at) + "<!-- CHOICE -->" + page.slice(cb.end);
const decisions = r.decisions || {};
const choice = (c, id) => {
  if (!c) return "";
  const d = decisions[id];
  let t = fillIn(CHOICE, "option", c.options, (x, o, i) => rep(i === c.pick ? x : rep(x, 'class="opt pick"', 'class="opt"'), "{{text}}", E(o)));
  t = rep(rep(t, "{{cid}}", E(id)), "{{question}}", E(c.question));
  if (!d) return sub(t, /\s*<!-- decisions\[cid\] set: -->.*?<\/p>/, "");
  const m = `aria-pressed="false">${E(d)}</button>`;
  t = t.includes(m) ? rep(t, m, `aria-pressed="true">${E(d)}</button>`) : rep(t, 'aria-pressed="false">Your own…', 'aria-pressed="true">Your own…');
  return rep(rep(t, "<!-- decisions[cid] set: -->", ""), "{{decision}}", E(d));
};
const { pr, run, numbers: num } = r;
const head7 = pr.head_sha.slice(0, 7);
// The day as written in run.at, in its own offset, as "7 Dec 2026".
const [, yy, mm, dd] = run.at.match(/^(\d{4})-(\d{2})-(\d{2})/);
const when = `${Number(dd)} ${MONTHS[Number(mm) - 1]} ${yy}`;

const diffs = [...r.key_diffs].sort(by((d) => [!d.needs_you]));
const parts = [...new Set(diffs.map((d) => d.part))];
const grouped = diffs.length >= 5 && parts.length >= 2;
const fs = [...r.findings].sort(by((f) => [!f.blocking, ORDER[f.label] ?? 9]));

// The lines a patch shows, by side: a finding on one of them sits inside that key diff.
const shown = (patch) => {
  const right = new Set(), left = new Set();
  let o = 0, n = 0, hunk = false;
  for (const line of patch.split("\n")) {
    const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (m) { o = +m[1]; n = +m[2]; hunk = true; continue; }
    if (!hunk || line.startsWith("\\")) continue;
    if (line[0] === "+") right.add(n++);
    else if (line[0] === "-") left.add(o++);
    else { right.add(n++); left.add(o++); }
  }
  return { RIGHT: right, LEFT: left };
};
const inlineOf = new Map(); // finding id → key diff id, the first diff on the page that shows its line
const inDiff = new Map(diffs.map((d) => [d.id, []]));
for (const d of diffs) {
  const lines = shown(d.patch);
  for (const f of fs) {
    if (inlineOf.has(f.id) || f.path !== d.path || !f.line || !lines[f.side === "LEFT" ? "LEFT" : "RIGHT"].has(f.line)) continue;
    inlineOf.set(f.id, d.id);
    inDiff.get(d.id).push(f);
  }
}

// One finding, as a card in the list or a review comment inside its diff (the same words either way).
const fnd = (tpl, f) => {
  let t = rep(rep(tpl, "find-{{id}}", "find-" + E(f.id)), "find-{{fid}}", "find-" + E(f.id));
  if (!f.blocking) {
    t = rep(rep(t, ' is-block"', '"'), '<span class="tag you">Needs you</span>', "");
  }
  t = rep(t, "<!-- CHOICE -->", f.blocking ? choice(f.choices, f.id) : "");
  t = rep(t, "{{label}}", E(f.label));
  t = rep(t, "{{path}}:{{line}}", f.path ? E(f.path) + (f.line ? `:${f.line}` : "") : "Whole PR");
  if (f.side === "LEFT") t = rep(t, 'data-line="', 'data-side="LEFT" data-line="');
  t = rep(t, "{{line}}", E(f.line));
  t = rep(t, "{{body}}", E(f.body));
  t = f.rule ? rep(t, "{{rule}}", E(f.rule)) : rep(t, "{{rule}} · ", "");
  t = rep(t, "{{found_by}}", E((some(f.found_by) ? f.found_by : [f.source]).join(" and ")));
  const gh = '<a href="{{github_url}}">Comment on GitHub ↗</a>';
  if (f.github_url) t = rep(t, "{{github_url}}", E(f.github_url));
  else if (!f.in_diff && r.github_review_url) t = rep(t, gh, `<a href="${E(r.github_review_url)}">In the review's summary ↗</a>`);
  else t = rep(t, gh, "<span>Not on GitHub yet</span>");
  return t;
};

// The file map: the files this review points at (a key diff or a finding), else the biggest.
const files = r.files.map((f) => ({ ...f, size: f.added + f.removed }));
const pointed = files.filter((f) => diffs.some((d) => d.path === f.path) || fs.some((x) => x.path === f.path))
  .sort(by((f) => [f.path]));
const bySize = by((f) => [-f.size, f.path]);
const mapShown = pointed.length ? pointed : [...files].sort(bySize).slice(0, 8);
const mapRest = files.filter((f) => !mapShown.includes(f)).sort(bySize);
const mapRow = (tpl, f) => {
  const cut = f.path.lastIndexOf("/");
  let t = cut < 0 ? rep(tpl, '<span class="dir">{{dir}}/</span>', "") : rep(tpl, "{{dir}}", E(f.path.slice(0, cut)));
  t = rep(t, "{{name}}", E(f.path.slice(cut + 1)));
  const blk = fs.filter((x) => x.path === f.path && x.blocking), oth = fs.filter((x) => x.path === f.path && !x.blocking);
  const kd = diffs.find((d) => d.path === f.path);
  t = blk.length ? rep(rep(t, "{{first blocking id}}", E(blk[0].id)), "{{n}} need you", `${blk.length} need${blk.length > 1 ? "" : "s"} you`)
    : rep(t, '<a class="mk you" href="#find-{{first blocking id}}">{{n}} need you</a>', "");
  t = oth.length ? rep(rep(t, "{{first other id}}", E(oth[0].id)), "{{n}} findings", `${oth.length} finding${oth.length > 1 ? "s" : ""}`)
    : rep(t, '<a class="mk" href="#find-{{first other id}}">{{n}} findings</a>', "");
  t = kd ? rep(t, "{{first key diff id}}", E(kd.id)) : rep(t, '<a class="mk kd" href="#diff-{{first key diff id}}">Change ↓</a>', "");
  t = rep(rep(t, "{{added, 1,234}}", N(f.added)), "{{removed, 1,234}}", N(f.removed));
  return rep(rep(t, "{{added}}", String(f.added)), "{{removed}}", String(f.removed));
};
{
  const b = block(page, "map-file");
  const row = b.tpl;
  page = page.slice(0, b.at) + mapShown.map((f) => mapRow(row, f)).join("\n") + page.slice(b.end);
  if (mapRest.length) {
    page = rep(page, '{{n}} more files</summary>\n      <ul class="files"></ul>',
      `${mapRest.length} more files</summary>\n      <ul class="files">\n` + mapRest.map((f) => mapRow(row, f)).join("\n") + "\n      </ul>");
  } else {
    page = sub(page, /\s*<!-- More files than shown.*?<\/details>/s, "");
  }
  const caption = pointed.length ? `the ${pointed.length} file${pointed.length > 1 ? "s" : ""} this review points at, of ${files.length}`
    : files.length > mapShown.length ? `the ${mapShown.length} with the most lines changed, of ${files.length}` : `all ${files.length} file${files.length > 1 ? "s" : ""}`;
  page = rep(page, "{{map caption}}", E(caption));
}

// Key diffs: title, context, the patch, its findings under their lines, its notes pinned to theirs.
const kd = (tpl, d) => {
  let t = fillIn(tpl, "inline-finding", inDiff.get(d.id), (x, f) => fnd(x, f));
  t = fillIn(t, "note", d.notes, (x, note, i) => {
    let li = rep(rep(x, "note-{{id}}-{{n}}", `note-${E(d.id)}-${i + 1}`), "{{text}}", E(stripNum(note.text)));
    if (note.line == null) return rep(li, ' data-line="{{line}}"', "");
    if (note.side === "LEFT") li = rep(li, 'data-line="', 'data-side="LEFT" data-line="');
    return rep(li, "{{line}}", E(note.line));
  });
  t = rep(t, "diff-{{id}}", "diff-" + E(d.id));
  t = rep(t, "{{title}}", E(d.title));
  if (!d.needs_you) t = rep(t, ' <span class="tag you">Needs you</span>', "");
  t = sub(t, /<!-- CHOICE:.*?-->/s, d.needs_you ? choice(d.choices, d.id) : "");
  t = rep(t, "{{context}}", E(d.context));
  t = rep(t, "{{path}}", E(d.path));
  t = rep(t, "{{patch}}", E(d.patch.replace(/^\n+|\n+$/g, "")));
  return sub(t, /\s*<!--.*?-->/gs, "");
};

{
  const ph = block(page, "part-heading");
  page = page.slice(0, ph.at) + page.slice(ph.end);
  const ordered = grouped
    ? [...parts].sort(by((p) => [!diffs.some((d) => d.needs_you && d.part === p)]))
      .flatMap((p) => [["h", p], ...diffs.filter((d) => d.part === p).map((d) => ["d", d])])
    : diffs.map((d) => ["d", d]);
  const b = block(page, "key-diff");
  page = page.slice(0, b.at) + ordered.map(([k, x]) => (k === "d" ? kd(b.tpl, x) : rep(ph.tpl, "{{part}}", E(x)))).join("\n") + page.slice(b.end);
}

// End to end: lanes, then each step with the arrow in from the one before it.
{
  const { lanes, steps, links } = r.flow;
  const L = (s) => { const i = lanes.indexOf(s.lane); if (i < 0) die(`flow: step "${s.name}" has lane "${s.lane}", not one of flow.lanes`); return i + 1; };
  for (const k of links) if (k.to !== k.from + 1 || k.to > steps.length) die(`flow: link ${k.from}→${k.to} must join a step to the next`);
  page = fillIn(page, "flow-lane", lanes, (t, s, i) => rep(rep(t, "{{l}}", String(i + 1)), "{{lane}}", E(s)));
  page = rep(rep(page, "--lanes:{{lanes}}", `--lanes:${lanes.length}`), "--rows:{{rows}}", `--rows:${2 * steps.length - 1}`);
  page = fillIn(page, "flow-step", steps, (tpl, s, i) => {
    const [hop, step] = tpl.split(/\n\s*(?=<li class="step)/);
    const n = i + 1, l = L(s), p = i && L(steps[i - 1]);
    let h = "";
    if (i) {
      const label = links.find((k) => k.to === n)?.label;
      h = rep(rep(rep(rep(hop, "--s:{{s}}", `--s:${Math.min(p, l)}`), "--e:{{e}}", `--e:${Math.max(p, l) + 1}`), "--n:{{m}}", `--n:${Math.abs(p - l) + 1}`), "--r:{{r-1}}", `--r:${2 * n - 1}`);
      h = rep(h, "hop ltr", `hop ${p === l ? "down" : p < l ? "ltr" : "rtl"}`);
      h = label ? rep(h, "{{label}}", E(label)) : rep(rep(h, "<b>{{label}}</b>", ""), 'class="hop', 'aria-hidden="true" class="hop');
      h = rep(h, "{{l}}", String(l)) + "\n    ";
    }
    let t = rep(rep(rep(step, "--r:{{r}}", `--r:${2 * n}`), "{{l}}", String(l)), "{{n}}", String(n));
    t = rep(rep(rep(t, "{{lane}}", E(s.lane)), "{{name}}", E(s.name)), "{{does}}", E(s.does));
    t = s.stops ? rep(t, "{{stops}}", E(s.stops)) : sub(t, /\s*<span class="stop">.*?<\/span>/, "");
    if (!s.where.length) return h + sub(rep(t, "step chg", "step"), /\s*<span class="where">.*?<!-- END flow-pill -->\s*<\/span>/s, "");
    return h + fillIn(t, "flow-pill", s.where, (x, w) => {
      const d = diffs.find((k) => k.path === w), f = E(w.slice(w.lastIndexOf("/") + 1));
      return d ? rep(rep(rep(x, "{{id}}", E(d.id)), "{{path}}", E(w)), "{{file}}", f) : `<span class="pill" title="${E(w)}">${f}</span>`;
    });
  });
  page = rep(page, "{{flow.title}}", E(r.flow.title));
}

const stds = [...r.standards].sort(by((s) => [s.result !== "flag"]));
page = fillIn(page, "standard", stds, (tpl, s, i) => {
  let t = rep(rep(rep(tpl, "{{n}}", String(i + 1)), "{{rule}}", E(s.rule)), "{{note}}", E(s.note));
  if (s.result === "pass") t = rep(t, '<span class="tag flag">⚑ flag</span>', '<span class="tag pass">✓ pass</span>');
  const where = s.path && s.line ? `<code>${E(s.path)}:${E(s.line)}</code>` : s.path ? `<code>${E(s.path)}</code>` : "Whole PR";
  return rep(t, "<code>{{path}}:{{line}}</code>", where);
});

// Findings: those inside a key diff as jump links, the rest as cards.
const inline = fs.filter((f) => inlineOf.has(f.id));
const rest = fs.filter((f) => !inlineOf.has(f.id));
if (inline.length) {
  page = fillIn(page, "jump", inline, (tpl, f) => {
    let t = rep(tpl, "find-{{id}}", "find-" + E(f.id));
    if (!f.blocking) t = rep(t, '<span class="tag you">Needs you</span>', "");
    return rep(rep(t, "{{label}}", E(f.label)), "{{path}}:{{line}}", E(f.path) + `:${f.line}`);
  });
  page = rep(page, "{{inline count}} of them", `${inline.length} of them`);
  page = sub(page, /\s*<!-- OPTIONAL: only when findings sit inside.*?-->/s, "");
  page = sub(page, /\s*<!-- END inline-list -->/, "");
} else {
  page = sub(page, /\s*<!-- OPTIONAL: only when findings sit inside.*?<!-- END inline-list -->/s, "");
}
const small = rest.filter((f) => ["suggestion", "nit", "praise"].includes(f.label) && !f.blocking);
const fold = small.length > 5;
const fb = block(page, "finding");
page = page.slice(0, fb.at) + rest.filter((f) => !(fold && small.includes(f))).map((f) => fnd(fb.tpl, f)).join("\n") + page.slice(fb.end);
if (fold) {
  page = rep(page, "{{n}} suggestions, nits and praise</summary>\n    <div class=\"findings\" role=\"list\"></div>",
    `${small.length} suggestions, nits and praise</summary>\n    <div class="findings" role="list">\n` + small.map((f) => fnd(fb.tpl, f)).join("\n") + "\n    </div>");
} else {
  page = sub(page, /\s*<!-- More than 5 suggestions.*?<\/details>/gs, "");
}

// where the two models differed
const dis = r.disagreements || [];
if (some(dis)) {
  page = fillIn(page, "disagreement", dis, (t, d) => rep(rep(rep(t, "{{finding}}", d.finding ? "Finding " + E(d.finding) : "A dropped finding"),
    "{{said}}", E(d.said)), "{{outcome}}", E(d.outcome)));
  page = rep(page, "{{disagreements, count}}", String(dis.length));
} else {
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has disagreements.*?<\/details>/gs, "");
}

// a proposed split
const sp = r.split;
if (some(sp)) {
  page = fillIn(page, "split-part", sp.parts, (t, s) => rep(rep(t, "{{title}}", E(s.title)), "{{paths}}", s.paths.map((x) => `<code>${E(x)}</code>`).join(", ")));
  page = rep(rep(page, "{{split.parts, count}}", String(sp.parts.length)), "{{split.why}}", E(sp.why));
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has split.*?-->/g, "");
} else {
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has split.*?<!-- END split -->/gs, "");
}

page = fillIn(page, "not-checked", some(r.not_checked) ? r.not_checked : ["Nothing left out."], (t, s) => rep(t, "{{not_checked[i]}}", E(s)));

// the verdict
const v = r.verdict;
const label = { merge: "✓ Merge", fix: "✎ Send fixes", hold: "⏸ Hold" }[v];
page = rep(rep(page, 'class="decide v-merge"', `class="decide v-${v}"`), '<span class="verdict">✓ Merge</span>', `<span class="verdict">${label}</span>`);
page = rep(page, '<button type="button" class="pick" data-ss-say="Merge', '<button type="button" data-ss-say="Merge');
const word = { merge: "Merge", fix: "Send fixes", hold: "Hold" }[v];
page = repOnce(page, `<button type="button" data-ss-say="${word} `, `<button type="button" class="pick" data-ss-say="${word} `);
// What needs a decision, in page order: decided ones count, the first open one is the link.
const asks = [...diffs.filter((d) => d.needs_you && d.choices).map((d) => ["diff-" + d.id, d.id]),
  ...fs.filter((f) => f.blocking && f.choices).map((f) => ["find-" + f.id, f.id])];
const open = asks.filter(([, id]) => !decisions[id]);
if (asks.length) {
  page = rep(rep(page, "{{decided}} of {{count}} decided", `${asks.length - open.length} of ${asks.length} decided`), "{{first open}}", E((open[0] || asks[0])[0]));
  page = sub(page, /\s*<!-- OPTIONAL: only when an item needs you.*?-->/s, "");
} else page = sub(rep(page, "{{first open}}", "findings"), /\s*<!-- OPTIONAL: only when an item needs you.*?<\/p>/s, "");
page = rep(page, "{{open}}", String(open.length));
if (open.length) page = rep(page, '<a class="kpi good"', '<a class="kpi bad"');

if (!some(r.diagram)) page = sub(page, /\s*<!-- OPTIONAL: only when review.json has diagram.*?data-ss-id="diagram">.*?<\/div>\n  <\/div>/gs, "");
if (!run.since_sha) page = sub(page, /\s*<!-- since_sha set: -->.*?<\/li>/g, "");
if (!r.github_review_url) page = sub(page, /\s*<!-- github_review_url set: -->.*?<\/li>/g, "");
if (!run.posted_as) page = sub(page, /\s*<!-- posted_as set: -->.*?<\/li>/g, "");

const flags = stds.filter((s) => s.result === "flag").length;
const blocking = fs.filter((f) => f.blocking).length;
const simple = {
  "{{pr.repo}}": pr.repo, "{{pr.number}}": pr.number, "{{pr.url}}": pr.url, "{{pr.title}}": pr.title,
  "{{pr.base}}": pr.base, "{{pr.author}}": pr.author, "{{head7}}": head7, "{{headline}}": r.headline,
  "{{run.at}}": run.at, "{{run.at as 7 Dec 2026}}": when, "{{run.reviewer}}": run.reviewer,
  "{{run.models, joined}}": run.models.join(" and "), "{{run.since_sha, 7 characters}}": (run.since_sha || "").slice(0, 7),
  "{{github_review_url}}": r.github_review_url || "", "{{story}}": r.story, "{{run.posted_as}}": run.posted_as || "",
  "{{numbers.added, 1,234}}": N(num.added), "{{numbers.removed, 1,234}}": N(num.removed),
  "{{numbers.added}}": num.added, "{{numbers.removed}}": num.removed, "{{numbers.files}}": num.files,
"{{numbers.tests}}": num.tests || "not run", "{{numbers.ci}}": num.ci || "not run",
};
if (some(r.diagram)) {
  const { before, after } = r.diagram;
  Object.assign(simple, { "{{diagram.before}}": before, "{{diagram.after}}": after,
    "{{one sentence: before to after}}": `Before: ${rep(before, "\n", " ")}. After: ${rep(after, "\n", " ")}.` });
}
page = rep(page, "{{count}} changes to read", `${diffs.length} changes to read`);
page = rep(page, "{{flags}} of {{count}} standards", `${flags} of ${stds.length} standards`);
page = rep(page, "{{count}} findings, {{blocking}} need you", `${fs.length} findings, ${blocking} need you`);
for (const [k, val] of Object.entries(simple)) page = rep(page, k, E(val));
const left = page.replace(/<!--.*?-->/gs, "").match(/\{\{[^}]*\}\}/g);
if (left) die(`unfilled: ${JSON.stringify(left)}`);
writeFileSync(out, page);
console.log(`wrote ${out}: ${diffs.length} diffs (${inline.length} findings inside them), ${fs.length} findings (${blocking} need you), ${asks.length - open.length} of ${asks.length} decided, ${files.length} files (${mapShown.length} on the map), ${stds.length} standards`);
