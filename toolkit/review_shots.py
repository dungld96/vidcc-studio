#!/usr/bin/env python3
"""Review the shot list against the narration, before rendering (1.2).

  python review_shots.py <project> sheets [--only unreviewed|flagged|all] [--from SEC] [--to SEC]
  python review_shots.py <project> flag <ref> ... --issue mismatch|period|duplicate|quality|other --note "..."
  python review_shots.py <project> ok <ref> ... | --rest [--from SEC] [--to SEC]
  python review_shots.py <project> candidates <ref> [--key KEY] [--any]
  python review_shots.py <project> swap <ref> <asset id | cN> [--label "..." | --no-label]
  python review_shots.py <project> status

sheets   work/review/shots_NN.jpg, 16 shots each: the picture (images as they are, clips by a middle
         frame), the time, the narration spoken over the shot, its name label and hints (×n = the
         asset's uses in the plan, DUP = also in one of the 3 shots before, SOFT = low-res,
         LOCKED = edited by the human: leave it). Read every sheet with the Read tool.
<ref>    #12 / 12 (number on the latest sheets), t0012345 (shot id) or s123.4 (a time in seconds).
flag     the picture does not fit: mismatch (another subject than the narration), period (modern
         photo, wrong era or place), duplicate (same picture too close or too often), quality, other.
ok       the shots you looked at and accept; --rest = every shot not flagged or reviewed yet (with --from/--to only
         the shots in that time range, as `sheets` shows them: the part whose sheets you read).
candidates  work/review/cand_<shot>.jpg: approved pictures for that shot (its keyword's keys, the
         chapter's defaults), least used first, numbered c0, c1…
swap     put another asset in the shot (holds the plan lock; locked shots are refused). The shot is
         marked "picked": "qa", so plan.py keeps it while the shot's timing stays the same.
status   counts; open flags are listed, and pictures in the plan enhance.py has not sharpened yet
         (`enhance.py <project> run` before rendering).

Results live in work/qa.json {"shots": {<shot id>: {"asset", "verdict": ok|flagged|fixed,
"issues", "note", "at"}}}. An entry counts only while the shot still shows that asset: a re-plan
or a human edit makes it unreviewed again.
"""
import argparse
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (LockBusy, emit, ffmpeg_bin, font, hold_lock, parse_srt, project_from_argv,  # noqa: E402
                          project_lock, read_json, unsharpened, write_json)

ISSUES = ("mismatch", "period", "duplicate", "quality", "other")
PER, COLS, TW, TH, TXT = 16, 4, 480, 270, 118   # shots per sheet, columns, thumb size, text block height


# --------------------------------------------------------------------------- loading
def load(p):
    plan = read_json(p.work / "plan.json")
    if not plan:
        sys.exit("no work/plan.json yet: run plan.py first")
    man = read_json(p.assets / "manifest.json", {"assets": []}) or {"assets": []}
    qa = read_json(p.work / "qa.json", {}) or {}
    qa.setdefault("shots", {})
    return plan, {a["id"]: a for a in man["assets"]}, qa


def visual(plan):
    """Shots whose picture can be judged: images, clips and chapter-card backgrounds."""
    return [s for s in plan["shots"] if s["kind"] in ("image", "clip") or (s["kind"] == "chapter" and s.get("asset"))]


def verdict(qa, sh):
    """ok | fixed | flagged for the shot's current asset, else None (unreviewed)."""
    e = qa["shots"].get(sh["id"])
    return e["verdict"] if e and e.get("asset") == sh.get("asset") else None


def narration(cues, s, e):
    return " ".join(c["t"].replace("\n", " ") for c in cues if c["e"] > s + 0.05 and c["s"] < e - 0.05).strip()


def resolve(p, plan, refs):
    """Shots named by #n (latest sheets), shot id or s<seconds>."""
    index = read_json(p.work / "review" / "shots_index.json", {}) or {}
    by_id = {s["id"]: s for s in plan["shots"]}
    out = []
    for r in refs:
        r = str(r).strip()
        sh = None
        if re.fullmatch(r"#?\d+", r):
            sid = index.get(r.lstrip("#"))
            if not sid:
                sys.exit(f"{r}: no such number on the latest sheets (run sheets again)")
            sh = by_id.get(sid)
        elif r in by_id:
            sh = by_id[r]
        elif re.fullmatch(r"s\d+(\.\d+)?", r):
            t = float(r[1:])
            sh = next((s for s in plan["shots"] if s["s"] <= t < s["e"]), None)
        if not sh:
            sys.exit(f"{r}: no such shot (the plan may have changed: run sheets again)")
        out.append(sh)
    return out


def fmt(t):
    return f"{int(t // 60):02d}:{t % 60:04.1f}"


# --------------------------------------------------------------------------- drawing
def picture(p, a, cache):
    """A PIL image of the asset: the file (or its sharpened copy), a clip's middle frame."""
    from PIL import Image
    if not a or not a.get("file"):
        return None
    src = p.abs(a.get("enhanced") or a["file"])
    if not src.exists():
        src = p.abs(a["file"])
    if src.suffix.lower() in (".mp4", ".mov", ".webm", ".mkv"):
        out = cache / f"{a['id']}.jpg"
        if not out.exists():
            cache.mkdir(parents=True, exist_ok=True)
            subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-ss", "3", "-i", str(src), "-frames:v", "1",
                            "-vf", "scale=640:-2", str(out)], check=False)
        src = out
    try:
        return Image.open(src).convert("RGB")
    except Exception:
        return None


def fit(im, w, h):
    from PIL import Image
    canvas = Image.new("RGB", (w, h), (20, 20, 20))
    if im is not None:
        t = im.copy()
        t.thumbnail((w, h))
        canvas.paste(t, ((w - t.width) // 2, (h - t.height) // 2))
    return canvas


def wrap(d, text, fnt, width, lines):
    """Greedy wrap by words, or by characters for CJK text (no spaces)."""
    words = text.split(" ") if " " in text else list(text)
    sep = " " if " " in text else ""
    out, cur = [], ""
    for w in words:
        nxt = (cur + sep + w) if cur else w
        if d.textlength(nxt, font=fnt) <= width:
            cur = nxt
            continue
        out.append(cur)
        cur = w
        if len(out) == lines:
            break
    if len(out) < lines and cur:
        out.append(cur)
    if len(out) == lines and d.textlength(" ".join(out), font=fnt) < d.textlength(text, font=fnt) - 1:
        out[-1] = out[-1][:-1] + "…"
    return out[:lines]


def draw_cells(items, path, title_of):
    """items: [(number label, PIL image, header, header colour, text lines…)] → one sheet."""
    from PIL import Image, ImageDraw
    rows = -(-len(items) // COLS)
    sheet = Image.new("RGB", (COLS * TW, rows * (TH + TXT)), (34, 34, 34))
    d = ImageDraw.Draw(sheet)
    head, body = font("sans", 19), font("sans", 17)
    for i, (num, im, header, colour, text, label) in enumerate(items):
        x, y = (i % COLS) * TW, (i // COLS) * (TH + TXT)
        sheet.paste(fit(im, TW - 4, TH - 4), (x + 2, y + 2))
        d.rectangle((x + 2, y + 2, x + 64, y + 30), fill=(0, 0, 0))
        d.text((x + 6, y + 4), num, font=head, fill=(255, 230, 0))
        d.text((x + 6, y + TH + 2), header, font=head, fill=colour)
        ty = y + TH + 26
        if label:
            d.text((x + 6, ty), f"[{label}]"[:48], font=body, fill=(120, 210, 255))
            ty += 21
        for ln in wrap(d, text or "", body, TW - 12, 4 if not label else 3):
            d.text((x + 6, ty), ln, font=body, fill=(235, 235, 235))
            ty += 21
    sheet.save(path, quality=82)


# --------------------------------------------------------------------------- commands
def cmd_sheets(p, a):
    plan, assets, qa = load(p)
    srt = p.find_input(".srt")
    cues = parse_srt(srt) if srt else []
    shots = visual(plan)
    uses = {}
    for s in plan["shots"]:
        if s.get("asset"):
            uses[s["asset"]] = uses.get(s["asset"], 0) + 1
    order = {s["id"]: i for i, s in enumerate(plan["shots"])}
    pick = []
    for s in shots:
        v = verdict(qa, s)
        if a.only == "unreviewed" and (v or s.get("locked")):
            continue
        if a.only == "flagged" and v != "flagged":
            continue
        if (a.start is not None and s["e"] <= a.start) or (a.end is not None and s["s"] >= a.end):
            continue
        pick.append(s)
    out = p.work / "review"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("shots_*.jpg"):
        old.unlink()
    cache = out / "frames"
    index, cells = {}, []
    for n, s in enumerate(pick):
        index[str(n)] = s["id"]
        x = assets.get(s.get("asset"))
        i = order[s["id"]]
        before = [t.get("asset") for t in plan["shots"][max(0, i - 3):i]]
        hints = [f"×{uses.get(s.get('asset'), 0)}"]
        if s.get("asset") and s.get("asset") in before:
            hints.append("DUP")
        if x and x.get("quality") in ("soft", "blurry") and not x.get("enhanced"):
            hints.append("SOFT")
        v = verdict(qa, s)
        if s.get("locked"):
            hints.append("LOCKED")
        elif v:
            hints.append(v.upper())
        kind = "CARD " if s["kind"] == "chapter" else "CLIP " if s["kind"] == "clip" else ""
        key = (x or {}).get("keys", ["?"])[0]
        header = f"{fmt(s['s'])} {s['e'] - s['s']:.0f}s {kind}{key[:16]} {' '.join(hints)}"
        colour = (255, 110, 110) if "DUP" in hints or v == "flagged" else (160, 160, 160) if s.get("locked") else (255, 230, 0)
        text = f"{s.get('num', '')} {s.get('title', '')}".strip() if s["kind"] == "chapter" else narration(cues, s["s"], s["e"]) or s.get("text", "")
        cells.append((f"#{n}", picture(p, x, cache), header, colour, text, s.get("label")))
    files = []
    for k in range(0, len(cells), PER):
        f = out / f"shots_{k // PER:02d}.jpg"
        draw_cells(cells[k:k + PER], f, None)
        files.append(p.rel(f))
    write_json(out / "shots_index.json", index)
    print(f"{len(pick)} shot(s) on {len(files)} sheet(s): {', '.join(files) if files else '-'}")
    print("Read each sheet; then flag what does not fit and mark the rest ok (ok --rest).")


def save_qa(p, qa):
    qa["updatedAt"] = time.time()
    write_json(p.work / "qa.json", qa)


def cmd_mark(p, a, flagged: bool):
    hold_lock(p, "qa", wait=10)
    plan, _assets, qa = load(p)
    if not flagged and a.rest:
        lo = a.start if a.start is not None else float("-inf")
        hi = a.end if a.end is not None else float("inf")
        shots = [s for s in visual(plan) if not s.get("locked") and not verdict(qa, s) and s["e"] > lo and s["s"] < hi]
    else:
        shots = resolve(p, plan, a.refs)
    now, n = time.time(), 0
    for s in shots:
        if s.get("locked"):
            print(f"{s['id']} ({fmt(s['s'])}): locked by the human, left as it is")
            continue
        if flagged:
            qa["shots"][s["id"]] = {"asset": s.get("asset"), "verdict": "flagged", "issues": [a.issue], "note": a.note, "at": now}
        else:
            qa["shots"][s["id"]] = {"asset": s.get("asset"), "verdict": "ok", "at": now}
        n += 1
    save_qa(p, qa)
    emit("qa", flagged=n if flagged else 0, ok=0 if flagged else n)
    print(f"{n} shot(s) {'flagged ' + a.issue if flagged else 'marked ok'}")


def pool_for(p, plan, sh, assets, key=None, any_key=False):
    """Approved assets that could stand in the shot, least used first."""
    if any_key:
        keys = None
    elif key:
        keys = [key]
    else:
        keys = []
        kws = read_json(p.work / "keywords.json", []) or []
        text = sh.get("text", "")
        for kw in kws:
            m = kw["match"]
            if (m.startswith("re:") and re.search(m[3:], text)) or (not m.startswith("re:") and m in text):
                keys += kw["keys"]
                break
        st = read_json(p.work / "structure.json", {}) or {}
        chap = None
        for c in plan.get("chapters", []):
            if c["s"] <= sh["s"] + 0.01:
                chap = c
        for c in st.get("chapters", []):
            if chap and (c.get("num", ""), c.get("title", "")) == (chap.get("num", ""), chap.get("title", "")):
                keys += c.get("defaults", [])
        keys += st.get("fallback_keys", [])
        if sh.get("asset") in assets:
            keys += assets[sh["asset"]]["keys"]
    uses = {}
    for s in plan["shots"]:
        if s.get("asset"):
            uses[s["asset"]] = uses.get(s["asset"], 0) + 1
    ok_kind = ("image",) if sh["kind"] == "chapter" else ("image", "clip")
    out = [x for x in assets.values() if x.get("status") != "rejected" and x.get("kind") in ok_kind
           and x["id"] != sh.get("asset") and (keys is None or set(x["keys"]) & set(keys))]
    rank = {k: i for i, k in enumerate(dict.fromkeys(keys or []))}
    out.sort(key=lambda x: (uses.get(x["id"], 0), min((rank.get(k, 99) for k in x["keys"]), default=99)))
    return out, uses


def cmd_candidates(p, a):
    plan, assets, _qa = load(p)
    sh = resolve(p, plan, [a.ref])[0]
    pool, uses = pool_for(p, plan, sh, assets, a.key, a.any)
    pool = pool[:32]
    out = p.work / "review"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("cand_*.jpg"):
        old.unlink()
    cells, index = [], {}
    for i, x in enumerate(pool):
        index[f"c{i}"] = x["id"]
        soft = " SOFT" if x.get("quality") in ("soft", "blurry") and not x.get("enhanced") else ""
        clip = "CLIP " if x["kind"] == "clip" else ""
        cells.append((f"c{i}", picture(p, x, out / "frames"), f"{clip}{x['keys'][0][:20]} ×{uses.get(x['id'], 0)}{soft}",
                      (255, 230, 0), x.get("title", ""), None))
    if not cells:
        print(f"no other approved asset fits shot {sh['id']} ({fmt(sh['s'])}); try --key KEY or --any, or fetch more")
        return
    f = out / f"cand_{sh['id']}.jpg"
    draw_cells(cells, f, None)
    write_json(out / "cand_index.json", {"shot": sh["id"], "items": index})
    print(f"{len(cells)} candidate(s) for {sh['id']} ({fmt(sh['s'])}): {p.rel(f)}")
    print(f"narration: {sh.get('text', '')}")
    print(f"then: review_shots.py . swap {sh['id']} cN")


def cmd_swap(p, a):
    hold_lock(p, "qa", wait=10)
    plan0, assets, _ = load(p)
    target = resolve(p, plan0, [a.ref])[0]
    aid = a.asset
    if re.fullmatch(r"c\d+", aid):
        ci = read_json(p.work / "review" / "cand_index.json", {}) or {}
        if ci.get("shot") != target["id"] or aid not in ci.get("items", {}):
            sys.exit(f"{aid}: not on the candidates sheet of {target['id']} (run candidates {target['id']} first)")
        aid = ci["items"][aid]
    x = assets.get(aid)
    if not x or x.get("status") == "rejected" or x.get("kind") not in ("image", "clip"):
        sys.exit(f"{aid}: not an approved image or clip in the library")
    if x["id"] == target.get("asset"):
        sys.exit(f"{target['id']} already shows {aid}")
    if target["kind"] == "chapter" and x["kind"] != "image":
        sys.exit("a chapter card's background must be an image")
    try:
        with project_lock(p, "plan", wait=20):   # the app saves shot edits under the same lock
            plan = read_json(p.work / "plan.json")
            sh = next((s for s in plan["shots"] if s["id"] == target["id"] and abs(s["s"] - target["s"]) < 0.01), None)
            if not sh:
                sys.exit("the plan changed meanwhile: run sheets again")
            if sh.get("locked"):
                sys.exit(f"{sh['id']} is locked: the human chose that picture; leave it")
            old = sh.get("asset")
            sh.update(asset=x["id"], file=x["file"], picked="qa")
            if sh["kind"] in ("image", "clip"):
                sh["kind"] = "clip" if x["kind"] == "clip" else "image"
            if a.no_label:
                sh["label"] = None
            elif a.label is not None:
                sh["label"] = a.label
            write_json(p.work / "plan.json", plan)
    except LockBusy as e:
        sys.exit(f"work/plan.json is being written by {e.info.get('owner')} (pid {e.info.get('pid')}); try again shortly")
    qa = read_json(p.work / "qa.json", {}) or {}
    qa.setdefault("shots", {})
    prev = qa["shots"].get(sh["id"], {})
    qa["shots"][sh["id"]] = {"asset": x["id"], "verdict": "fixed", "issues": prev.get("issues", []),
                             "note": (prev.get("note") or "") + f" (was {old})", "at": time.time()}
    save_qa(p, qa)
    emit("qa_swap", shot=sh["id"], asset=x["id"])
    print(f"{sh['id']} ({fmt(sh['s'])}): {old} -> {x['id']} ({x['keys'][0]}); render.py re-renders that segment")


def summary(plan, qa):
    c = {"ok": 0, "fixed": 0, "flagged": 0, "unreviewed": 0, "locked": 0}
    flagged = []
    for s in visual(plan):
        if s.get("locked"):
            c["locked"] += 1
            continue
        v = verdict(qa, s)
        c[v or "unreviewed"] += 1
        if v == "flagged":
            flagged.append(s)
    return c, flagged


def cmd_status(p, _a):
    plan, assets, qa = load(p)
    c, flagged = summary(plan, qa)
    print(f"{c['ok']} ok, {c['fixed']} fixed, {c['flagged']} flagged, {c['unreviewed']} not reviewed, {c['locked']} locked by the human")
    for s in flagged:
        e = qa["shots"][s["id"]]
        print(f"  {s['id']} {fmt(s['s'])} {','.join(e.get('issues', []))}: {e.get('note', '')}")
    soft = unsharpened(p, {"assets": list(assets.values())}, plan)
    if soft:
        print(f"{len(soft)} picture(s) in the plan not sharpened yet: run enhance.py . run before rendering "
              f"({', '.join(x['id'] for x in soft[:8])}{' …' if len(soft) > 8 else ''})")
    emit("qa_status", **c, unsharpened=len(soft))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sheets")
    s.add_argument("--only", choices=["unreviewed", "flagged", "all"], default="all")
    s.add_argument("--from", dest="start", type=float)
    s.add_argument("--to", dest="end", type=float)
    f = sub.add_parser("flag")
    f.add_argument("refs", nargs="+")
    f.add_argument("--issue", choices=ISSUES, required=True)
    f.add_argument("--note", default="")
    o = sub.add_parser("ok")
    o.add_argument("refs", nargs="*")
    o.add_argument("--rest", action="store_true")
    o.add_argument("--from", dest="start", type=float)
    o.add_argument("--to", dest="end", type=float)
    c = sub.add_parser("candidates")
    c.add_argument("ref")
    c.add_argument("--key")
    c.add_argument("--any", action="store_true")
    w = sub.add_parser("swap")
    w.add_argument("ref")
    w.add_argument("asset")
    w.add_argument("--label")
    w.add_argument("--no-label", action="store_true")
    sub.add_parser("status")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if a.cmd == "ok" and not a.refs and not a.rest:
        sys.exit("name the shots, or --rest")
    {"sheets": cmd_sheets, "flag": lambda p, a: cmd_mark(p, a, True), "ok": lambda p, a: cmd_mark(p, a, False),
     "candidates": cmd_candidates, "swap": cmd_swap, "status": cmd_status}[a.cmd](p, a)


if __name__ == "__main__":
    main()
