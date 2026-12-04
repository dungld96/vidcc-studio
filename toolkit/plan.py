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
plan is rebuilt: a locked chapter card follows its chapter (num + title, else start
time) and keeps its background; a locked image/clip shot goes back to the shot that
starts at the same time, or the nearest one within 1 s. A locked shot that fits nowhere
(chapters moved, subtitles changed) is never dropped: it is kept in
plan["orphaned_locked"] (printed here, shown in the app, offered again on every rebuild)
until the human applies or discards it.

The whole read-old-plan → write-new-plan step holds .vidcc/locks/plan.lock (the app
saves shot edits under the same lock), waiting up to 20 s for the other side.
"""
import argparse
import random
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (LockBusy, audio_duration, media_duration, parse_srt, project_from_argv, project_lock,  # noqa: E402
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
    duration = audio_duration(p, audio)
    try:
        header = media_duration(audio)
    except Exception:
        header = duration
    note = ""
    if abs(header - duration) > 1.0:   # M5: joined with `cat`, or exported without a Xing header
        print(f"NOTE: {audio.name} says {header:.1f} s in its header but holds {duration:.1f} s of audio "
              f"(a VBR MP3 without a Xing header, or parts joined together); the measured {duration:.1f} s is used. "
              "Other players may show the wrong length; re-exporting the file fixes that.")
        note = f"; audio header says {header:.0f} s, measured {duration:.0f} s"
    structure = read_json(p.work / "structure.json", {}) or {}
    keywords = read_json(p.work / "keywords.json", []) or []
    man = read_json(p.assets / "manifest.json", {"assets": []})
    old = read_json(p.work / "plan.json", {}) or {}
    # human edits from the last plan, plus those that found no place last time
    keep = [s for s in old.get("shots", []) if s.get("locked")] + list(old.get("orphaned_locked") or [])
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
    # 1. the shot slots, in time order: (kind, s, e, info)
    slots = []

    def slot(kind, s, e, **info):
        if e - s > 0.05:
            slots.append({"kind": kind, "s": round(s, 3), "e": round(e, 3), **info})

    first = cues[chapters[0]["cue"]]["s"] if chapters else (cues[0]["s"] if cues else 0)
    if first > 2.5:
        slot("opening", 0, first, title=structure.get("title", ""), subtitle=structure.get("subtitle", ""))
    sections = []
    if chapters:
        for ci, ch in enumerate(chapters):
            nxt = chapters[ci + 1]["cue"] if ci + 1 < len(chapters) else len(cues)
            sections.append((ch, ch["cue"], nxt))
    else:
        sections.append(({"cue": 0, "num": "", "title": "", "defaults": fallback, "no_card": True}, 0, len(cues)))
    for si, (ch, c0, c1) in enumerate(sections):
        defaults = ch.get("defaults") or fallback
        body_start = cues[c0]["s"] if c0 < len(cues) else duration
        if not ch.get("no_card"):
            c = cues[c0]
            t_end = cues[c0 + 1]["s"] if c0 + 1 < c1 else c["e"] + 1
            t_end = max(t_end, c["s"] + 4.5)
            slot("chapter", c["s"], t_end, num=ch.get("num", ""), title=ch.get("title", ""), defaults=defaults, section=si)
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
            slot("body", s, e, text="".join(x["t"] for x in g)[:60], defaults=defaults, section=si)

    # 2. put the human's locked shots back (one per slot), the rest become orphans
    orphans = place_locked(slots, keep)

    # 3. pick assets for everything the human did not lock
    shots, recent = [], []
    for sl in slots:
        si = sl.get("section")
        base = {"id": f"sh{len(shots):04d}", "kind": sl["kind"], "s": sl["s"], "e": sl["e"]}
        lk = sl.get("locked")
        if sl["kind"] == "opening":
            shots.append({**base, "title": sl["title"], "subtitle": sl["subtitle"],
                          **({k: lk[k] for k in ("asset", "file", "locked") if k in lk} if lk else {})})
            continue
        if sl["kind"] == "chapter":
            if lk:   # the human's background; number and title stay the agent's
                bg = {"asset": lk.get("asset"), "file": lk.get("file"), "locked": True}
            else:
                b = pick(sl["defaults"], recent) or pick(fallback, recent)
                bg = {"asset": b and b["id"], "file": b and b["file"]}
            if bg.get("asset"):
                use[bg["asset"]] = use.get(bg["asset"], 0) + (1 if lk else 0)
            shots.append({**base, "num": sl["num"], "title": sl["title"], **bg})
        elif lk:
            shot = {k: v for k, v in lk.items() if k not in ("id", "s", "e", "text", "oid", "orphanedAt")}
            shots.append({**base, **shot, "text": sl["text"], "locked": True})
            if lk.get("asset"):
                use[lk["asset"]] = use.get(lk["asset"], 0) + 1
                recent = (recent + [lk["asset"]])[-3:]
        else:
            txt, defaults = sl["text"], sl["defaults"]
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
            shots.append({**base, "kind": "clip" if asset and asset.get("kind") == "clip" else "image",
                          "asset": asset and asset["id"], "file": asset and asset["file"], "label": label, "text": txt})
        if si is not None:
            update_stage(p, "plan", progress=0.1 + 0.9 * (si + 1) / len(sections))
    plan = {"title": structure.get("title", ""), "subtitle": structure.get("subtitle", ""), "duration": duration,
            "chapters": [{"num": s["num"], "title": s["title"], "s": s["s"]} for s in shots if s["kind"] == "chapter"],
            "shots": shots}
    if orphans:
        plan["orphaned_locked"] = orphans
    write_json(p.work / "plan.json", plan)
    n_img = sum(1 for s in shots if s["kind"] in ("image", "clip"))
    uniq = len({s.get("asset") for s in shots if s.get("asset")})
    update_stage(p, "plan", "done", 1.0, f"{len(shots)} shots, {uniq} distinct assets{note}")
    print(f"{len(shots)} shots ({n_img} visual), {uniq} distinct assets, max reuse "
          f"{max(use.values()) if use else 0}")
    kept = sum(1 for sh in shots if sh.get("locked"))
    if kept:
        print(f"{kept} shot(s) locked by the human kept as they are")
    if orphans:
        print(f"WARNING: {len(orphans)} shot(s) the human locked no longer fit the new timing; they are kept in "
              f"plan.json orphaned_locked and shown in the app for the human to re-apply or discard:")
        for o in orphans:
            what = f"{o.get('num', '')} {o.get('title', '')}".strip() if o["kind"] == "chapter" else (o.get("label") or o.get("text") or "")
            print(f"  was at {o['s']:.1f} s  {o['kind']:7s} asset={o.get('asset')}  {what[:50]}")


def place_locked(slots: list, keep: list) -> list:
    """Attach each locked shot to one slot: chapter cards by number + title (else the same
    start time), other shots by the same start (±0.05 s), else the nearest start within
    1 s. Returns what fits nowhere, never dropped."""
    import time
    free = set(range(len(slots)))
    orphans = []
    body = [k for k in keep if k.get("kind") in ("image", "clip")]
    for k in keep:
        if k.get("kind") == "opening":
            i = next((i for i in free if slots[i]["kind"] == "opening"), None)
        elif k.get("kind") == "chapter":
            i = next((i for i in free if slots[i]["kind"] == "chapter"
                      and (slots[i]["num"], slots[i]["title"]) == (k.get("num", ""), k.get("title", ""))), None)
            if i is None:
                i = next((i for i in free if slots[i]["kind"] == "chapter" and abs(slots[i]["s"] - k["s"]) <= 0.05), None)
        else:
            continue
        if i is None:
            orphans.append(k)
        else:
            slots[i]["locked"] = k
            free.discard(i)
    pairs = sorted((abs(slots[i]["s"] - k["s"]), n, i) for n, k in enumerate(body)
                   for i in free if slots[i]["kind"] == "body" and abs(slots[i]["s"] - k["s"]) <= 1.0)
    placed = set()
    for _d, n, i in pairs:            # closest first: exact matches win, then the nearest
        if n in placed or i not in free:
            continue
        slots[i]["locked"] = body[n]
        free.discard(i)
        placed.add(n)
    orphans += [k for n, k in enumerate(body) if n not in placed]
    now = time.time()
    return [{**o, "oid": o.get("oid") or f"{o['s']:.3f}:{o.get('kind')}:{o.get('asset') or ''}",
             "orphanedAt": o.get("orphanedAt") or now} for o in orphans]


if __name__ == "__main__":
    main()
