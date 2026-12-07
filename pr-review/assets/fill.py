#!/usr/bin/env python3
"""Fill page.html from a review.json, as page.md describes. Standard library only.

  python3 assets/fill.py review.json -o <folder>/index.html
"""
import argparse, html, json, re, sys
from datetime import datetime
from pathlib import Path

# { too, so text holding "{{" is never taken for a slot
E = lambda s: html.escape("" if s is None else str(s), quote=True).replace("{", "&#123;")
ORDER = {"issue": 1, "question": 2, "suggestion": 3, "nit": 4, "praise": 5}


def block(page, name):
    m = re.search(r"<!-- COPY %s:.*?-->\n(.*?)\s*<!-- END %s -->" % (name, name), page, re.S)
    return m


def strip_num(s):
    return re.sub(r"^\s*\d+[.)]?\s+", "", s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("review")
    ap.add_argument("-o", "--out", required=True)
    a = ap.parse_args()
    r = json.loads(Path(a.review).read_text())
    links = [r["pr"]["url"], r.get("github_review_url")] + [f.get("github_url") for f in r["findings"]]
    if bad := [u for u in links if u and not str(u).startswith("https://github.com/")]:
        sys.exit(f"fill.py: links must start with https://github.com/ (validate review.json first): {bad}")
    page = (Path(__file__).resolve().parent.parent / "page.html").read_text()
    pr, run, num = r["pr"], r["run"], r["numbers"]
    head7 = pr["head_sha"][:7]
    when = datetime.fromisoformat(run["at"].replace("Z", "+00:00")).strftime("%-d %b %Y")

    # repeated blocks first, while their markers are there
    def fill_list(name, items, render):
        nonlocal page
        m = block(page, name)
        tpl = m.group(1)
        out = "\n".join(render(tpl, it) for it in items)
        page = page[: m.start()] + out + page[m.end():]

    diffs = sorted(r["key_diffs"], key=lambda d: not d.get("needs_you"))
    parts = list(dict.fromkeys(d["part"] for d in diffs))
    grouped = len(diffs) >= 5 and len(parts) >= 2

    def kd(tpl, d):
        notes = [strip_num(n) for n in d["notes"]]
        t = tpl.replace("diff-{{id}}", "diff-" + E(d["id"]))
        t = t.replace("{{notes[0] without its number}}", E(notes[0]))
        if not d.get("needs_you"):
            t = t.replace(' <span class="tag you">Needs you</span>', "")
        t = t.replace("{{path}}", E(d["path"]))
        t = t.replace("{{patch}}", E(d["patch"].strip("\n")))
        lis = "\n".join(f"        <li><span>{E(n)}</span></li>" for n in notes[1:])
        ol = f'<ol class="kd-notes">\n{lis}\n      </ol>' if lis else ""
        t = re.sub(r"<ol class=\"kd-notes\">.*?</ol>", lambda _: ol, t, flags=re.S)
        t = re.sub(r"\s*<!--.*?-->", "", t, flags=re.S)
        return t

    ph = block(page, "part-heading")
    ph_tpl = ph.group(1)
    page = page[: ph.start()] + page[ph.end():]
    if grouped:
        order = sorted(parts, key=lambda p: not any(d.get("needs_you") for d in diffs if d["part"] == p))
        ordered = []
        for p in order:
            ordered.append(("h", p))
            ordered += [("d", d) for d in diffs if d["part"] == p]
    else:
        ordered = [("d", d) for d in diffs]
    m = block(page, "key-diff")
    tpl = m.group(1)
    out = "\n".join(kd(tpl, x) if k == "d" else ph_tpl.replace("{{part}}", E(x)) for k, x in ordered)
    page = page[: m.start()] + out + page[m.end():]

    stds = sorted(r["standards"], key=lambda s: s["result"] != "flag")

    def std(tpl, s):
        i = stds.index(s) + 1
        t = tpl.replace("{{n}}", str(i)).replace("{{rule}}", E(s["rule"])).replace("{{note}}", E(s["note"]))
        if s["result"] == "pass":
            t = t.replace('<span class="tag flag">⚑ flag</span>', '<span class="tag pass">✓ pass</span>')
        where = f"<code>{E(s['path'])}:{E(s['line'])}</code>" if s["path"] and s["line"] else (f"<code>{E(s['path'])}</code>" if s["path"] else "Whole PR")
        return t.replace("<code>{{path}}:{{line}}</code>", where)

    fill_list("standard", stds, std)

    fs = sorted(r["findings"], key=lambda f: (not f["blocking"], ORDER.get(f["label"], 9)))
    small = [f for f in fs if f["label"] in ("suggestion", "nit", "praise") and not f["blocking"]]
    fold = len(small) > 5
    main_fs = [f for f in fs if not (fold and f in small)]

    def fnd(tpl, f):
        t = tpl.replace("find-{{id}}", "find-" + E(f["id"]))
        if not f["blocking"]:
            t = t.replace('class="card finding is-block"', 'class="card finding"').replace('<span class="tag block">{{label}} · blocking</span>', '<span class="tag">{{label}}</span>')
        t = t.replace("{{label}}", E(f["label"]))
        t = t.replace("{{path}}:{{line}}", E(f["path"]) + (f":{f['line']}" if f.get("line") else ""))
        t = t.replace("{{body}}", E(f["body"]))
        t = t.replace("{{rule}}", E(f["rule"])) if f.get("rule") else t.replace("{{rule}} · ", "")
        t = t.replace("{{found_by}}", E(" and ".join(f.get("found_by") or [f["source"]])))
        if f.get("github_url"):
            t = t.replace("{{github_url}}", E(f["github_url"]))
        elif not f["in_diff"] and r.get("github_review_url"):
            t = t.replace('<a href="{{github_url}}">Comment on GitHub ↗</a>', f'<a href="{E(r["github_review_url"])}">In the review\'s summary ↗</a>')
        else:
            t = t.replace('<a href="{{github_url}}">Comment on GitHub ↗</a>', "<span>Not on GitHub yet</span>")
        return t

    m = block(page, "finding")
    ftpl = m.group(1)
    page = page[: m.start()] + "\n".join(fnd(ftpl, f) for f in main_fs) + page[m.end():]
    if fold:
        page = page.replace("{{n}} suggestions, nits and praise</summary>\n    <div class=\"findings\" role=\"list\"></div>",
                            f"{len(small)} suggestions, nits and praise</summary>\n    <div class=\"findings\" role=\"list\">\n" + "\n".join(fnd(ftpl, f) for f in small) + "\n    </div>")
    else:
        page = re.sub(r"\s*<!-- More than 5 suggestions.*?</details>", "", page, flags=re.S)

    # where the two models differed
    dis = r.get("disagreements") or []
    if dis:
        fill_list("disagreement", dis, lambda t, d: t.replace("{{finding}}", "Finding " + E(d["finding"]) if d.get("finding") else "A dropped finding")
                  .replace("{{said}}", E(d["said"])).replace("{{outcome}}", E(d["outcome"])))
        page = page.replace("{{disagreements, count}}", str(len(dis)))
    else:
        page = re.sub(r"\s*<!-- OPTIONAL: only when review.json has disagreements.*?</details>", "", page, flags=re.S)

    # a proposed split
    sp = r.get("split")
    if sp:
        fill_list("split-part", sp["parts"], lambda t, s: t.replace("{{title}}", E(s["title"]))
                  .replace("{{paths}}", ", ".join(f"<code>{E(x)}</code>" for x in s["paths"])))
        page = page.replace("{{split.parts, count}}", str(len(sp["parts"]))).replace("{{split.why}}", E(sp["why"]))
        page = re.sub(r"\s*<!-- OPTIONAL: only when review.json has split.*?-->", "", page)
    else:
        page = re.sub(r"\s*<!-- OPTIONAL: only when review.json has split.*?<!-- END split -->", "", page, flags=re.S)

    fill_list("not-checked", r["not_checked"] or ["Nothing left out."], lambda t, s: t.replace("{{not_checked[i]}}", E(s)))

    # the verdict
    v = r["verdict"]
    label = {"merge": "✓ Merge", "fix": "✎ Send fixes", "hold": "⏸ Hold"}[v]
    page = page.replace('class="decide v-merge"', f'class="decide v-{v}"').replace('<span class="verdict">✓ Merge</span>', f'<span class="verdict">{label}</span>')
    page = page.replace('<button type="button" class="pick" data-ss-say="Merge', '<button type="button" data-ss-say="Merge')
    word = {"merge": "Merge", "fix": "Send fixes", "hold": "Hold"}[v]
    page = page.replace(f'<button type="button" data-ss-say="{word} ', f'<button type="button" class="pick" data-ss-say="{word} ', 1)
    if num["blocking"]:
        page = page.replace('<div class="kpi good"><div class="v">{{numbers.blocking}}', '<div class="kpi bad"><div class="v">{{numbers.blocking}}')

    if not r.get("diagram"):
        page = re.sub(r"\s*<!-- OPTIONAL: only when.*?data-ss-id=\"diagram\">.*?</div>\n  </div>", "", page, flags=re.S)
    if not run.get("since_sha"):
        page = re.sub(r"\s*<!-- since_sha set: -->.*?</li>", "", page)
    if not r.get("github_review_url"):
        page = re.sub(r"\s*<!-- github_review_url set: -->.*?</li>", "", page)

    flags = sum(s["result"] == "flag" for s in stds)
    blocking = sum(f["blocking"] for f in fs)
    simple = {
        "{{pr.repo}}": pr["repo"], "{{pr.number}}": pr["number"], "{{pr.url}}": pr["url"], "{{pr.title}}": pr["title"],
        "{{pr.base}}": pr["base"], "{{pr.author}}": pr["author"], "{{head7}}": head7, "{{headline}}": r["headline"],
        "{{run.at}}": run["at"], "{{run.at as 7 Dec 2026}}": when, "{{run.reviewer}}": run["reviewer"],
        "{{run.models, joined}}": " and ".join(run["models"]), "{{run.since_sha, 7 characters}}": (run.get("since_sha") or "")[:7],
        "{{github_review_url}}": r.get("github_review_url") or "", "{{story}}": r["story"],
        "{{numbers.added}}": num["added"], "{{numbers.removed}}": num["removed"], "{{numbers.files}}": num["files"],
        "{{numbers.blocking}}": num["blocking"], "{{numbers.tests}}": num.get("tests") or "not run", "{{numbers.ci}}": num.get("ci") or "not run",
    }
    if r.get("diagram"):
        simple.update({"{{diagram.before}}": r["diagram"]["before"], "{{diagram.after}}": r["diagram"]["after"],
                       "{{one sentence: before to after}}": "Before: " + r["diagram"]["before"].replace("\n", " ") + ". After: " + r["diagram"]["after"].replace("\n", " ") + "."})
    page = page.replace("{{count}} changes to read", f"{len(diffs)} changes to read")
    page = page.replace("{{flags}} of {{count}} standards", f"{flags} of {len(stds)} standards")
    page = page.replace("{{blocking}} blocking of {{count}} findings", f"{blocking} blocking of {len(fs)} findings")
    for k, val in simple.items():
        page = page.replace(k, E(val))
    left = re.findall(r"\{\{[^}]*\}\}", re.sub(r"<!--.*?-->", "", page, flags=re.S))
    if left:
        raise SystemExit(f"unfilled: {left}")
    Path(a.out).write_text(page)
    print(f"wrote {a.out}: {len(diffs)} diffs, {len(fs)} findings ({blocking} blocking), {len(stds)} standards")


if __name__ == "__main__":
    main()
