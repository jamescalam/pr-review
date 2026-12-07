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
const ORDER = { issue: 1, question: 2, suggestion: 3, nit: 4, praise: 5 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const some = (x) => (Array.isArray(x) ? x.length > 0 : !!x && (typeof x !== "object" || Object.keys(x).length > 0));
const by = (key) => (a, b) => { const [x, y] = [key(a), key(b)]; for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
const block = (page, name) => page.match(new RegExp(`<!-- COPY ${name}:.*?-->\\n(.*?)\\s*<!-- END ${name} -->`, "s"));
const stripNum = (s) => s.replace(/^\s*\d+[.)]?\s+/, "");
const die = (msg) => { process.stderr.write(msg + "\n"); process.exit(1); };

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
const { pr, run, numbers: num } = r;
const head7 = pr.head_sha.slice(0, 7);
// The day as written in run.at, in its own offset, as "7 Dec 2026".
const [, yy, mm, dd] = run.at.match(/^(\d{4})-(\d{2})-(\d{2})/);
const when = `${Number(dd)} ${MONTHS[Number(mm) - 1]} ${yy}`;

// repeated blocks first, while their markers are there
const fillList = (name, items, render) => {
  const m = block(page, name);
  page = page.slice(0, m.index) + items.map((it, i) => render(m[1], it, i)).join("\n") + page.slice(m.index + m[0].length);
};

const diffs = [...r.key_diffs].sort(by((d) => [!d.needs_you]));
const parts = [...new Set(diffs.map((d) => d.part))];
const grouped = diffs.length >= 5 && parts.length >= 2;

const kd = (tpl, d) => {
  const notes = d.notes.map(stripNum);
  let t = rep(tpl, "diff-{{id}}", "diff-" + E(d.id));
  t = rep(t, "{{notes[0] without its number}}", E(notes[0]));
  if (!d.needs_you) t = rep(t, ' <span class="tag you">Needs you</span>', "");
  t = rep(t, "{{path}}", E(d.path));
  t = rep(t, "{{patch}}", E(d.patch.replace(/^\n+|\n+$/g, "")));
  const lis = notes.slice(1).map((n) => `        <li><span>${E(n)}</span></li>`).join("\n");
  const ol = lis ? `<ol class="kd-notes">\n${lis}\n      </ol>` : "";
  t = sub(t, /<ol class="kd-notes">.*?<\/ol>/gs, ol);
  return sub(t, /\s*<!--.*?-->/gs, "");
};

const ph = block(page, "part-heading");
page = page.slice(0, ph.index) + page.slice(ph.index + ph[0].length);
let ordered;
if (grouped) {
  const order = [...parts].sort(by((p) => [!diffs.some((d) => d.needs_you && d.part === p)]));
  ordered = order.flatMap((p) => [["h", p], ...diffs.filter((d) => d.part === p).map((d) => ["d", d])]);
} else {
  ordered = diffs.map((d) => ["d", d]);
}
const kdm = block(page, "key-diff");
page = page.slice(0, kdm.index) + ordered.map(([k, x]) => (k === "d" ? kd(kdm[1], x) : rep(ph[1], "{{part}}", E(x)))).join("\n") + page.slice(kdm.index + kdm[0].length);

const stds = [...r.standards].sort(by((s) => [s.result !== "flag"]));
fillList("standard", stds, (tpl, s, i) => {
  let t = rep(rep(rep(tpl, "{{n}}", String(i + 1)), "{{rule}}", E(s.rule)), "{{note}}", E(s.note));
  if (s.result === "pass") t = rep(t, '<span class="tag flag">⚑ flag</span>', '<span class="tag pass">✓ pass</span>');
  const where = s.path && s.line ? `<code>${E(s.path)}:${E(s.line)}</code>` : s.path ? `<code>${E(s.path)}</code>` : "Whole PR";
  return rep(t, "<code>{{path}}:{{line}}</code>", where);
});

const fs = [...r.findings].sort(by((f) => [!f.blocking, ORDER[f.label] ?? 9]));
const small = fs.filter((f) => ["suggestion", "nit", "praise"].includes(f.label) && !f.blocking);
const fold = small.length > 5;
const mainFs = fs.filter((f) => !(fold && small.includes(f)));

const fnd = (tpl, f) => {
  let t = rep(tpl, "find-{{id}}", "find-" + E(f.id));
  if (!f.blocking) {
    t = rep(rep(t, 'class="card finding is-block"', 'class="card finding"'), '<span class="tag block">{{label}} · blocking</span>', '<span class="tag">{{label}}</span>');
  }
  t = rep(t, "{{label}}", E(f.label));
  t = rep(t, "{{path}}:{{line}}", E(f.path) + (f.line ? `:${f.line}` : ""));
  t = rep(t, "{{body}}", E(f.body));
  t = f.rule ? rep(t, "{{rule}}", E(f.rule)) : rep(t, "{{rule}} · ", "");
  t = rep(t, "{{found_by}}", E((some(f.found_by) ? f.found_by : [f.source]).join(" and ")));
  const gh = '<a href="{{github_url}}">Comment on GitHub ↗</a>';
  if (f.github_url) t = rep(t, "{{github_url}}", E(f.github_url));
  else if (!f.in_diff && r.github_review_url) t = rep(t, gh, `<a href="${E(r.github_review_url)}">In the review's summary ↗</a>`);
  else t = rep(t, gh, "<span>Not on GitHub yet</span>");
  return t;
};

const fm = block(page, "finding");
page = page.slice(0, fm.index) + mainFs.map((f) => fnd(fm[1], f)).join("\n") + page.slice(fm.index + fm[0].length);
if (fold) {
  page = rep(page, '{{n}} suggestions, nits and praise</summary>\n    <div class="findings" role="list"></div>',
    `${small.length} suggestions, nits and praise</summary>\n    <div class="findings" role="list">\n` + small.map((f) => fnd(fm[1], f)).join("\n") + "\n    </div>");
} else {
  page = sub(page, /\s*<!-- More than 5 suggestions.*?<\/details>/gs, "");
}

// where the two models differed
const dis = r.disagreements || [];
if (some(dis)) {
  fillList("disagreement", dis, (t, d) => rep(rep(rep(t, "{{finding}}", d.finding ? "Finding " + E(d.finding) : "A dropped finding"),
    "{{said}}", E(d.said)), "{{outcome}}", E(d.outcome)));
  page = rep(page, "{{disagreements, count}}", String(dis.length));
} else {
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has disagreements.*?<\/details>/gs, "");
}

// a proposed split
const sp = r.split;
if (some(sp)) {
  fillList("split-part", sp.parts, (t, s) => rep(rep(t, "{{title}}", E(s.title)), "{{paths}}", s.paths.map((x) => `<code>${E(x)}</code>`).join(", ")));
  page = rep(rep(page, "{{split.parts, count}}", String(sp.parts.length)), "{{split.why}}", E(sp.why));
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has split.*?-->/g, "");
} else {
  page = sub(page, /\s*<!-- OPTIONAL: only when review.json has split.*?<!-- END split -->/gs, "");
}

fillList("not-checked", some(r.not_checked) ? r.not_checked : ["Nothing left out."], (t, s) => rep(t, "{{not_checked[i]}}", E(s)));

// the verdict
const v = r.verdict;
const label = { merge: "✓ Merge", fix: "✎ Send fixes", hold: "⏸ Hold" }[v];
page = rep(rep(page, 'class="decide v-merge"', `class="decide v-${v}"`), '<span class="verdict">✓ Merge</span>', `<span class="verdict">${label}</span>`);
page = rep(page, '<button type="button" class="pick" data-ss-say="Merge', '<button type="button" data-ss-say="Merge');
const word = { merge: "Merge", fix: "Send fixes", hold: "Hold" }[v];
page = repOnce(page, `<button type="button" data-ss-say="${word} `, `<button type="button" class="pick" data-ss-say="${word} `);
if (num.blocking) page = rep(page, '<div class="kpi good"><div class="v">{{numbers.blocking}}', '<div class="kpi bad"><div class="v">{{numbers.blocking}}');

if (!some(r.diagram)) page = sub(page, /\s*<!-- OPTIONAL: only when.*?data-ss-id="diagram">.*?<\/div>\n  <\/div>/gs, "");
if (!run.since_sha) page = sub(page, /\s*<!-- since_sha set: -->.*?<\/li>/g, "");
if (!r.github_review_url) page = sub(page, /\s*<!-- github_review_url set: -->.*?<\/li>/g, "");

const flags = stds.filter((s) => s.result === "flag").length;
const blocking = fs.filter((f) => f.blocking).length;
const simple = {
  "{{pr.repo}}": pr.repo, "{{pr.number}}": pr.number, "{{pr.url}}": pr.url, "{{pr.title}}": pr.title,
  "{{pr.base}}": pr.base, "{{pr.author}}": pr.author, "{{head7}}": head7, "{{headline}}": r.headline,
  "{{run.at}}": run.at, "{{run.at as 7 Dec 2026}}": when, "{{run.reviewer}}": run.reviewer,
  "{{run.models, joined}}": run.models.join(" and "), "{{run.since_sha, 7 characters}}": (run.since_sha || "").slice(0, 7),
  "{{github_review_url}}": r.github_review_url || "", "{{story}}": r.story,
  "{{numbers.added}}": num.added, "{{numbers.removed}}": num.removed, "{{numbers.files}}": num.files,
  "{{numbers.blocking}}": num.blocking, "{{numbers.tests}}": num.tests || "not run", "{{numbers.ci}}": num.ci || "not run",
};
if (some(r.diagram)) {
  const { before, after } = r.diagram;
  Object.assign(simple, { "{{diagram.before}}": before, "{{diagram.after}}": after,
    "{{one sentence: before to after}}": `Before: ${rep(before, "\n", " ")}. After: ${rep(after, "\n", " ")}.` });
}
page = rep(page, "{{count}} changes to read", `${diffs.length} changes to read`);
page = rep(page, "{{flags}} of {{count}} standards", `${flags} of ${stds.length} standards`);
page = rep(page, "{{blocking}} blocking of {{count}} findings", `${blocking} blocking of ${fs.length} findings`);
for (const [k, val] of Object.entries(simple)) page = rep(page, k, E(val));
const left = page.replace(/<!--.*?-->/gs, "").match(/\{\{[^}]*\}\}/g);
if (left) die(`unfilled: ${JSON.stringify(left)}`);
writeFileSync(out, page);
console.log(`wrote ${out}: ${diffs.length} diffs, ${fs.length} findings (${blocking} blocking), ${stds.length} standards`);
