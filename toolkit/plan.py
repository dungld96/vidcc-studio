#!/usr/bin/env python3
"""Turn subtitles + structure + keyword map + asset library into a shot list.

  python plan.py <project>

Inputs
  input/*.srt                 narration subtitles (timing source of truth)
  work/structure.json         written by the agent:
      {"title": "日露戦争の真実", "subtitle": "大国ロシアに挑んだ明治日本、その勝利の代償",
       "chapters": [{"cue": 3, "num": "序章", "title": "勝ったはずの戦争", "defaults": ["portsmouth", "hibiya"]}, ...],
       "fallback_keys": ["rjw_general"]}
     "cue" is the index of the subtitle cue where the chapter title is spoken.
     "defaults" are asset keys used when no keyword matches inside that chapter.
  work/keywords.json          written by the agent, ordered by priority:
      [{"match": "東郷", "keys": ["togo"], "label": "東郷平八郎 連合艦隊司令長官"},
       {"match": "ポーツマス", "keys": ["clip_portsmouth", "map:map_portsmouth", "portsmouth"]}]
     "match" is a plain substring (or a regex if it starts with "re:").
  work/assets/manifest.json   (rejected assets are never used)

Output
  work/plan.json  {"shots": [...], "chapters": [...], "title", "subtitle", "duration"}
  Shot: {id, kind: opening|chapter|image|clip, s, e, asset, file, label, text, locked}

Shots the human edited in the app carry "locked": true and are preserved when the
plan is rebuilt (matched by start time).

The whole read-old-plan → write-new-plan step holds .vidcc/locks/plan.lock (the app
saves shot edits under the same lock), waiting up to 20 s for the other side.
"""
import argparse
import random
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (LockBusy, media_duration, parse_srt, project_from_argv, project_lock,  # noqa: E402
                          read_json, update_stage, write_json)

TARGET_MAX = 9.5   # seconds of narration per shot before cutting
MIN_SHOT = 3.5


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    # Hold the plan lock from reading the old plan (locked shots) to writing the new one,
    # so a shot edit saved in the app can neither be lost nor land half-way.
    try:
        with project_lock(p, "plan", wait=20):
            build(p, a.seed)
    except LockBusy as e:
        sys.exit(f"work/plan.json is being written by {e.info.get('owner')} (pid {e.info.get('pid')}); try again shortly")


def build(p, seed: int):
    rnd = random.Random(seed)
    srt = p.find_input(".srt")
    audio = p.find_input(".mp3", ".wav", ".m4a", ".aac", ".flac")
    if not srt or not audio:
        sys.exit("need input/*.srt and an audio file in input/")
    cues = parse_srt(srt)
    duration = media_duration(audio)
    structure = read_json(p.work / "structure.json", {}) or {}
    keywords = read_json(p.work / "keywords.json", []) or []
    man = read_json(p.assets / "manifest.json", {"assets": []})
    old = read_json(p.work / "plan.json", {}) or {}
    locked = {round(s["s"], 1): s for s in old.get("shots", []) if s.get("locked")}
    update_stage(p, "plan", "running", 0.1, "Building shot list")

    pools: dict[str, list[dict]] = {}
    for x in man["assets"]:
        if x.get("status") == "rejected" or x.get("kind") not in ("image", "clip"):
            continue
        for k in x["keys"]:
            pools.setdefault(k, []).append(x)
    use: dict[str, float] = {}

    def candidates(keys):
        for k in keys:
            for x in pools.get(k, []):
                yield x

    def pick(keys, recent, ordered=True):
        best_list = []
        for k in keys:
            c = [x for x in pools.get(k, []) if x["id"] not in recent]
            if not c:
                continue
            best_list += c
            if ordered and min(use.get(x["id"], 0) + (0.5 if x.get("generated") else 0) for x in c) == 0:
                break
        if not best_list:
            return None
        score = lambda x: use.get(x["id"], 0) + (0.5 if x.get("generated") else 0)  # noqa: E731
        m = min(score(x) for x in best_list)
        tops = [x for x in best_list if score(x) == m]
        ch = rnd.choice(tops) if m == 0 else tops[0]
        use[ch["id"]] = use.get(ch["id"], 0) + 1
        return ch

    def kw_match(text):
        for kw in keywords:
            m = kw["match"]
            if (m.startswith("re:") and re.search(m[3:], text)) or (not m.startswith("re:") and m in text):
                return kw
        return None

    chapters = structure.get("chapters") or []
    if not chapters:  # fallback: Japanese-style chapter headings
        for c in cues:
            mm = re.match(r"^(序章|終章|第.+?章|Chapter \d+|Chương \w+)[\s　:：]*(.*)$", c["t"])
            if mm:
                chapters.append({"cue": c["i"], "num": mm.group(1), "title": mm.group(2) or mm.group(1)})
    fallback = structure.get("fallback_keys") or list(pools.keys())[:5]
    shots = []

    def add(kind, s, e, **kw):
        if e - s > 0.05:
            shots.append({"id": f"sh{len(shots):04d}", "kind": kind, "s": round(s, 3), "e": round(e, 3), **kw})

    first = cues[chapters[0]["cue"]]["s"] if chapters else (cues[0]["s"] if cues else 0)
    if first > 2.5:
        add("opening", 0, first, title=structure.get("title", ""), subtitle=structure.get("subtitle", ""))
    sections = []
    if chapters:
        for ci, ch in enumerate(chapters):
            nxt = chapters[ci + 1]["cue"] if ci + 1 < len(chapters) else len(cues)
            sections.append((ch, ch["cue"], nxt))
    else:
        sections.append(({"cue": 0, "num": "", "title": "", "defaults": fallback, "no_card": True}, 0, len(cues)))
    recent: list[str] = []
    for si, (ch, c0, c1) in enumerate(sections):
        defaults = ch.get("defaults") or fallback
        body_start = cues[c0]["s"] if c0 < len(cues) else duration
        if not ch.get("no_card"):
            c = cues[c0]
            t_end = cues[c0 + 1]["s"] if c0 + 1 < c1 else c["e"] + 1
            t_end = max(t_end, c["s"] + 4.5)
            bg = pick(defaults, recent) or pick(fallback, recent)
            add("chapter", c["s"], t_end, num=ch.get("num", ""), title=ch.get("title", ""),
                asset=bg and bg["id"], file=bg and bg["file"])
            body = [x for x in cues[c0 + 1:c1] if x["s"] >= t_end - 0.01]
            body_start = t_end
        else:
            body = cues[c0:c1]
        seg_end = cues[c1]["s"] if c1 < len(cues) else duration
        groups, cur = [], []
        for x in body:
            if cur and x["e"] - cur[0]["s"] > TARGET_MAX:
                groups.append(cur)
                cur = []
            cur.append(x)
        if cur:
            groups.append(cur)
        merged = []
        for g in groups:
            if merged and g[-1]["e"] - g[0]["s"] < MIN_SHOT:
                merged[-1] += g
            else:
                merged.append(g)
        for gi, g in enumerate(merged):
            s = body_start if gi == 0 else g[0]["s"]
            e = merged[gi + 1][0]["s"] if gi + 1 < len(merged) else seg_end
            txt = "".join(x["t"] for x in g)
            lk = locked.get(round(s, 1))
            if lk:
                lk = dict(lk, s=round(s, 3), e=round(e, 3), text=txt[:60])
                shots.append(dict(lk, id=f"sh{len(shots):04d}"))
                if lk.get("asset"):
                    use[lk["asset"]] = use.get(lk["asset"], 0) + 1
                    recent = (recent + [lk["asset"]])[-3:]
                continue
            kw = kw_match(txt)
            asset = pick(kw["keys"], recent) if kw else None
            label = kw.get("label") if (kw and asset) else None
            if not asset:
                asset = pick(defaults, recent, ordered=False) or pick(fallback, recent, ordered=False)
            if not asset:
                asset = next(iter(candidates(list(pools.keys()))), None)
            if label and any(sh.get("label") == label for sh in shots[-6:]):
                label = None
            if asset:
                recent = (recent + [asset["id"]])[-3:]
            add("clip" if asset and asset.get("kind") == "clip" else "image", s, e,
                asset=asset and asset["id"], file=asset and asset["file"], label=label, text=txt[:60])
        update_stage(p, "plan", progress=0.1 + 0.9 * (si + 1) / len(sections))
    plan = {"title": structure.get("title", ""), "subtitle": structure.get("subtitle", ""), "duration": duration,
            "chapters": [{"num": s["num"], "title": s["title"], "s": s["s"]} for s in shots if s["kind"] == "chapter"],
            "shots": shots}
    write_json(p.work / "plan.json", plan)
    n_img = sum(1 for s in shots if s["kind"] in ("image", "clip"))
    uniq = len({s.get("asset") for s in shots if s.get("asset")})
    update_stage(p, "plan", "done", 1.0, f"{len(shots)} shots, {uniq} distinct assets")
    print(f"{len(shots)} shots ({n_img} visual), {uniq} distinct assets, max reuse "
          f"{max(use.values()) if use else 0}")


if __name__ == "__main__":
    main()
