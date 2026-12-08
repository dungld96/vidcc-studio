#!/usr/bin/env python3
"""The video's YouTube title (3.7): the candidates, the one picked, and the checks.

  python title.py <project> rules
  python title.py <project> set --file candidates.json --pick <n> [--headline "<thumbnail headline>"]
  python title.py <project> pick (<n> | --text "<title>") [--by agent|human]
  python title.py <project> check

`rules` prints the channel's title rules: channel/title.json (the app copies the channel's "Tiêu đề video"
settings there: guide, min, max, candidates), or the defaults for the channel's language when there is none.
candidates.json is a list of {"text": "...", "why": "one line"}; <n> counts from 1.

Writes output/titles.json {candidates, pick (index, or null for a typed title), title, by, headline, rules, check,
length, at} and output/title.txt (the title alone, for the human to copy or upload). Holds the "title" lock.
A title the human picked or typed (by: human, the app's `pick --by human`) is never replaced: `set` updates the
candidates and keeps it (exit 3).

Checks: length within the channel's range, at most 100 characters (YouTube), no < or >, one line (hard: exit 1);
a leading 【…】 tag, the same words as the thumbnail headline, fewer candidates than the channel asks for (warnings).
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import time
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import Project, die, emit, fsync_file, hold_lock, is_cjk, read_json, write_json  # noqa: E402

CJK_LANGS = ("ja", "zh", "ko")     # also in src/shared/types.ts (titleRulesOf)
YOUTUBE_MAX = 100


def norm(t: str) -> str:
    return unicodedata.normalize("NFC", (t or "").strip())


def default_rules(language: str | None, sample: str = "") -> dict:
    cjk = language in CJK_LANGS if language else is_cjk(sample)
    return {"guide": "", "min": 30, "max": 40, "candidates": 5} if cjk else {"guide": "", "min": 45, "max": 70, "candidates": 5}


def rules_of(p: Project, sample: str = "") -> dict:
    r = read_json(p.root / "channel" / "title.json", None)
    lang = ((read_json(p.root / "project.json", {}) or {}).get("channel") or {}).get("language")
    base = default_rules(lang, sample)
    if isinstance(r, dict):
        for k in ("guide", "min", "max", "candidates"):
            if r.get(k) not in (None, ""):
                base[k] = r[k]
    return base


def squash(t: str) -> str:
    return re.sub(r"[\W_]+", "", norm(t).lower())


def check(title: str, rules: dict, headline: str = "", candidates: int | None = None, by: str = "agent") -> list[dict]:
    t = norm(title)
    n = len(t)
    out = []
    add = lambda ok, hard, text: out.append({"ok": ok, "hard": hard, "text": text})  # noqa: E731
    if not t:
        add(False, True, "Tiêu đề trống")
        return out
    lo, hi = int(rules["min"]), int(rules["max"])
    add(lo <= n <= hi, True, f"Độ dài {n} ký tự (kênh: {lo}–{hi})")
    if n > YOUTUBE_MAX:
        add(False, True, f"Quá {YOUTUBE_MAX} ký tự, YouTube không nhận")
    if "<" in t or ">" in t:
        add(False, True, "Có ký tự < hoặc >, YouTube không nhận")
    if "\n" in t or "\r" in t:
        add(False, True, "Tiêu đề phải nằm trên một dòng")
    if t.startswith("【"):
        add(False, False, "Mở đầu bằng thẻ 【…】 (chỉ dùng khi hướng dẫn của kênh muốn vậy)")
    h = squash(headline)
    if h and (h == squash(t) or (len(h) >= 4 and h in squash(t))):
        add(False, False, "Trùng chữ với dòng tiêu đề trên thumbnail (thumbnail gây tò mò, tiêu đề nói video là gì)")
    if by != "human" and candidates is not None and candidates < int(rules["candidates"]):
        add(False, False, f"Chỉ có {candidates} phương án (kênh yêu cầu {rules['candidates']})")
    return out


def write_title_txt(p: Project, title: str) -> None:
    p.output.mkdir(parents=True, exist_ok=True)
    dst = p.output / "title.txt"
    tmp = dst.with_name("title.txt.tmp")
    tmp.write_text(norm(title) + "\n", encoding="utf-8")
    fsync_file(tmp)
    os.replace(tmp, dst)


def save(p: Project, data: dict) -> dict:
    rules = rules_of(p, data.get("title", ""))
    data["title"] = norm(data.get("title", ""))
    data["rules"] = rules
    data["length"] = len(data["title"])
    data["check"] = check(data["title"], rules, data.get("headline", ""), len(data.get("candidates") or []), data.get("by", "agent"))
    data["at"] = time.time()
    write_json(p.output / "titles.json", data)
    write_title_txt(p, data["title"])
    return data


def report(data: dict) -> int:
    hard = [c for c in data["check"] if not c["ok"] and c["hard"]]
    for c in data["check"]:
        print(("✓ " if c["ok"] else "✗ " if c["hard"] else "! ") + c["text"])
    emit("title", title=data["title"], by=data.get("by"), ok=not hard)
    print(f"title ({data.get('by')}): {data['title']}")
    return 1 if hard else 0


def load_candidates(file: str) -> list[dict]:
    raw = read_json(Path(file), None)
    if not isinstance(raw, list) or not raw:
        die("candidates: a non-empty JSON list of {\"text\": ..., \"why\": ...}")
    out = []
    for x in raw:
        if isinstance(x, str):
            x = {"text": x}
        if not isinstance(x, dict) or not norm(str(x.get("text", ""))):
            die("every candidate needs a non-empty \"text\"")
        out.append({"text": norm(str(x["text"])), "why": str(x.get("why", "")).strip()})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("rules")
    s = sub.add_parser("set")
    s.add_argument("--file", required=True)
    s.add_argument("--pick", type=int, required=True)
    s.add_argument("--headline", default=None)
    k = sub.add_parser("pick")
    k.add_argument("n", nargs="?", type=int)
    k.add_argument("--text")
    k.add_argument("--by", choices=("agent", "human"), default="agent")
    sub.add_parser("check")
    a = ap.parse_args()
    p = Project(Path(a.dir).resolve())
    cur = read_json(p.output / "titles.json", None) or {}

    if a.cmd == "rules":
        r = rules_of(p)
        print(f"Title: {r['min']}–{r['max']} characters, write {r['candidates']} candidates, in the channel's language.")
        print("Channel guide (channel/title.json):" if r["guide"].strip() else "No channel guide: follow the playbook's default title rules.")
        if r["guide"].strip():
            print(r["guide"].strip())
        return
    hold_lock(p, "title", wait=30)
    cur = read_json(p.output / "titles.json", None) or {}   # again, under the lock
    if a.cmd == "check":
        if not cur.get("title"):
            print("✗ No title yet: title.py . set --file candidates.json --pick <n>")
            sys.exit(1)
        sys.exit(report(save(p, cur)))   # the channel's rules may have changed ("Cập nhật theo kênh")
    if a.cmd == "set":
        cands = load_candidates(a.file)
        if not 1 <= a.pick <= len(cands):
            die(f"--pick: 1..{len(cands)}")
        headline = norm(a.headline) if a.headline is not None else cur.get("headline", "")
        if cur.get("by") == "human" and cur.get("title"):
            # the human's title stays; it points at a candidate only if one has the same text
            same = next((i for i, c in enumerate(cands) if c["text"] == cur["title"]), None)
            data = save(p, {**cur, "candidates": cands, "pick": same, "headline": headline})
            report(data)
            print("The human picked or typed this title in the app: it stays. Your candidates are saved for them to see.")
            sys.exit(3)
        data = save(p, {"candidates": cands, "pick": a.pick - 1, "title": cands[a.pick - 1]["text"], "by": "agent", "headline": headline})
        sys.exit(report(data))

    # pick
    if a.by == "human" and os.environ.get("VIDCC_OWNER") != "app":
        die("--by human is the app's: the human picks in the app")
    if a.by == "agent" and cur.get("by") == "human":
        print("The human picked or typed the title in the app: it stays.")
        sys.exit(3)
    cands = cur.get("candidates") or []
    if a.text is not None:
        title = norm(a.text)
        if not title:
            die("--text: empty")
        pick = next((i for i, c in enumerate(cands) if c["text"] == title), None)
    else:
        if a.n is None or not 1 <= a.n <= len(cands):
            die(f"give a candidate number 1..{len(cands)} or --text")
        pick, title = a.n - 1, cands[a.n - 1]["text"]
    data = save(p, {**cur, "candidates": cands, "pick": pick, "title": title, "by": a.by, "headline": cur.get("headline", "")})
    sys.exit(report(data))


if __name__ == "__main__":
    main()
