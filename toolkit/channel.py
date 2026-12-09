#!/usr/bin/env python3
"""The channel assistant's draft (3.5 step 5): read it, change it one field at a time, check it, preview it.

  python channel.py <assistant_dir> show
  python channel.py <assistant_dir> set <field> (--value '<json or text>' | --file <path>) --by <source> [--note "why"]
  python channel.py <assistant_dir> keep <field> --by <source> [--note "why"]     (the value stays, its source is recorded)
  python channel.py <assistant_dir> check
  python channel.py <assistant_dir> preview

<assistant_dir> is <channel>/assistant/: the assistant works there, on a draft of the channel that the human
reviews and, when it is complete, activates (the app copies it into the channel). The draft:

  draft/channel.json           name, language, defaults {brief, notes, title, mode, light, render, audio}
  draft/thumbnail/style.json   the thumbnail profile (skills/yt-thumbnail), guide.md next to it
  draft/sources.json           where every field's value came from: user | research | assumption | human
  draft/proposals.json         changes the assistant proposes to fields the human set by hand
  draft/preview.json           the sample thumbnails made with the draft profile and check.py's verdicts
  human.json                   the fields the human set by hand (written by the app only)

Fields: name language brief notes title mode light render audio brand colors fonts text layouts preview guide.
Sources: user (the human answered a question), research (found out, say what in --note), assumption (the
assistant decided without being told: the human checks these first). `human` is the app's alone.

A field the human set by hand is never changed: `set` writes the value as a proposal instead (exit 3), which the
human accepts or rejects in the app. Writes hold the draft's lock ("draft"), like every shared file.
`check` exits 1 until the draft is complete: every field set and sourced, the profile valid, the fonts able to
draw the brand and sample words, and the sample thumbnails made (`preview`) and passing check.py.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import Project, die, emit, hold_lock, read_json, write_json  # noqa: E402

FIELDS = {
    # field: (file, path in it, kind)
    "name": ("channel", ["name"], "text"),
    "language": ("channel", ["language"], "language"),
    "brief": ("channel", ["defaults", "brief"], "text"),
    "notes": ("channel", ["defaults", "notes"], "text"),
    "title": ("channel", ["defaults", "title"], "object"),
    "mode": ("channel", ["defaults", "mode"], "mode"),
    "light": ("channel", ["defaults", "light"], "bool"),
    "render": ("channel", ["defaults", "render"], "object"),
    "audio": ("channel", ["defaults", "audio"], "object"),
    "brand": ("style", ["channel"], "text"),
    "colors": ("style", ["colors"], "colors"),
    "fonts": ("style", ["font_files"], "object"),
    "text": ("style", ["text"], "object"),
    "layouts": ("style", ["layouts"], "layouts"),
    "preview": ("style", ["preview"], "object"),
    "guide": ("guide", [], "text"),
}
SOURCES = ("user", "research", "assumption", "human")
LABEL = {
    "name": "Tên kênh", "language": "Ngôn ngữ", "brief": "Mô tả yêu cầu mặc định", "notes": "Ghi chú cho agent", "title": "Tiêu đề video",
    "mode": "Cách làm", "light": "Bản nhẹ 720p", "render": "Thiết lập hình", "audio": "Thiết lập âm thanh",
    "brand": "Tên kênh trên thumbnail", "colors": "Màu thumbnail", "fonts": "Font", "text": "Cách đếm và giới hạn chữ",
    "layouts": "Bố cục thumbnail", "preview": "Chữ mẫu thumbnail", "guide": "Hướng dẫn viết thumbnail (guide.md)",
}
LAYOUTS = ("left", "right", "split", "center")
RENDER_KEYS = {"subtitles", "sub_size", "grain", "crossfade"}
AUDIO_KEYS = {"music", "mood", "level_db", "duck_db", "chapter_accents"}
TITLE_KEYS = {"guide", "min", "max", "candidates"}
MOODS = ("somber", "tense", "hopeful", "calm")
HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")


def skill_scripts() -> Path:
    for base in (os.environ.get("VIDCC_SKILLS", ""), str(Path(__file__).resolve().parent.parent / "skills")):
        p = Path(base) / "yt-thumbnail" / "scripts" if base else None
        if p and (p / "thumbprofile.py").is_file():
            return p
    die("the yt-thumbnail skill was not found (VIDCC_SKILLS)")


# ----------------------------------------------------------------------------- the draft on disk
class Draft:
    def __init__(self, root: Path):
        self.root = root
        self.dir = root / "draft"
        self.channel_file = self.dir / "channel.json"
        self.style_file = self.dir / "thumbnail" / "style.json"
        self.guide_file = self.dir / "thumbnail" / "guide.md"
        if not self.channel_file.is_file() or not self.style_file.is_file():
            die(f"no draft in {self.dir} (the app creates it when the assistant starts)")

    def load(self):
        return (read_json(self.channel_file, {}) or {}, read_json(self.style_file, {}) or {},
                self.guide_file.read_text(encoding="utf-8") if self.guide_file.is_file() else "")

    def get(self, field: str):
        ch, st, guide = self.load()
        f, path, _ = FIELDS[field]
        if f == "guide":
            return guide
        node = ch if f == "channel" else st
        for k in path:
            node = (node or {}).get(k) if isinstance(node, dict) else None
        return node

    def put(self, field: str, value) -> None:
        f, path, _ = FIELDS[field]
        if f == "guide":
            tmp = self.guide_file.with_suffix(".md.tmp")
            tmp.write_text(value, encoding="utf-8")
            tmp.replace(self.guide_file)
            return
        file = self.channel_file if f == "channel" else self.style_file
        data = read_json(file, {}) or {}
        node = data
        for k in path[:-1]:
            node = node.setdefault(k, {})
        node[path[-1]] = value
        write_json(file, data)

    sources = property(lambda self: read_json(self.dir / "sources.json", {}) or {})
    proposals = property(lambda self: read_json(self.dir / "proposals.json", []) or [])
    human = property(lambda self: read_json(self.root / "human.json", {}) or {})


def parse_value(field: str, raw: str | None, file: str | None, current):
    kind = FIELDS[field][2]
    if file:
        text = Path(file).read_text(encoding="utf-8")
        if kind != "text":
            raw = text
        else:
            return text.strip() + "\n" if field == "guide" else text.strip()
    if raw is None:
        die("give --value or --file")
    try:
        v = json.loads(raw)
    except ValueError:
        v = raw
    if kind == "text":
        if not isinstance(v, str):
            v = raw
        v = v.strip()
        if not v and field != "brand":
            die(f"{field}: empty")
        return v + "\n" if field == "guide" else v
    if kind == "language":
        if not (isinstance(v, str) and re.fullmatch(r"[a-z]{2}", v)):
            die("language: a two-letter ISO 639-1 code (ja, en, vi, …)")
        return v
    if kind == "mode":
        if v not in ("guided", "auto"):
            die("mode: guided or auto")
        return v
    if kind == "bool":
        if not isinstance(v, bool):
            die(f"{field}: true or false")
        return v
    if kind == "layouts":
        if not (isinstance(v, list) and v and all(x in LAYOUTS for x in v)):
            die(f"layouts: a non-empty list of {', '.join(LAYOUTS)}")
        return list(dict.fromkeys(v))
    if not isinstance(v, dict):
        die(f"{field}: a JSON object")
    merged = dict(current or {})
    for k, x in v.items():   # objects are merged; null removes a key
        if x is None:
            merged.pop(k, None)
        else:
            merged[k] = x
    if kind == "colors":
        bad = [k for k, x in merged.items() if not k.startswith("_") and not (isinstance(x, str) and HEX.match(x))]
        if bad:
            die(f"colors: #RRGGBB values ({', '.join(bad)})")
    if field == "render" and set(merged) - RENDER_KEYS:
        die(f"render: only {', '.join(sorted(RENDER_KEYS))}")
    if field == "audio":
        if set(merged) - AUDIO_KEYS:
            die(f"audio: only {', '.join(sorted(AUDIO_KEYS))}")
        if "mood" in merged and merged["mood"] not in MOODS:
            die(f"audio.mood: one of {', '.join(MOODS)}")
    if field == "text":
        if merged.get("count") not in ("chars", "words"):
            die("text.count: chars or words")
    if field == "title":
        # the channel's YouTube title rules (3.7): its prompt, the length in characters, how many candidates
        if set(merged) - TITLE_KEYS:
            die(f"title: only {', '.join(sorted(TITLE_KEYS))}")
        if not (isinstance(merged.get("guide"), str) and merged["guide"].strip()):
            die("title.guide: how the channel writes and picks its titles (text)")
        mn, mx, nc = merged.get("min"), merged.get("max"), merged.get("candidates")
        if not all(isinstance(x, int) and not isinstance(x, bool) for x in (mn, mx, nc)) or not (1 <= mn <= mx <= 100) or not 1 <= nc <= 10:
            die("title: min ≤ max, both 1–100 characters; candidates 1–10")
        merged["guide"] = merged["guide"].strip()
    return merged


def cmd_set(d: Draft, a, keep: bool = False) -> None:
    if a.field not in FIELDS:
        die(f"unknown field {a.field}; one of: {' '.join(FIELDS)}")
    if a.by == "human" and os.environ.get("VIDCC_OWNER") != "app":
        die("--by human is the app's: the human's edits come from the app")
    p = Project(d.root)
    hold_lock(p, "draft", wait=30)
    if keep:
        value = d.get(a.field)
        if value is None:
            die(f"{a.field} has no value to keep: set it")
    else:
        value = parse_value(a.field, a.value, a.file, d.get(a.field))
    human = d.human
    if a.by != "human" and a.field in human:
        props = [x for x in d.proposals if x.get("field") != a.field]
        props.append({"field": a.field, "value": value, "by": a.by, "note": a.note or ""})
        write_json(d.dir / "proposals.json", props)
        emit("channel_proposal", field=a.field)
        print(f"{a.field} was set by the human: not changed. Your value is saved as a proposal for them to accept or reject.")
        sys.exit(3)
    d.put(a.field, value)
    src = d.sources
    src[a.field] = {"by": a.by, "note": a.note or ""}
    write_json(d.dir / "sources.json", src)
    if a.by == "human":
        human[a.field] = value
        write_json(d.root / "human.json", human)
        write_json(d.dir / "proposals.json", [x for x in d.proposals if x.get("field") != a.field])
    emit("channel_set", field=a.field, by=a.by)
    print(f"{a.field} set ({a.by})")


# ----------------------------------------------------------------------------- check
def style_digest(d: Draft) -> str:
    return hashlib.sha1(d.style_file.read_bytes() + (d.guide_file.read_bytes() if d.guide_file.is_file() else b"")).hexdigest()[:16]


def check(d: Draft) -> dict:
    ch, st, guide = d.load()
    src = d.sources
    missing, problems = [], []
    for f in FIELDS:
        v = d.get(f)
        empty = v is None or (isinstance(v, str) and not v.strip() and f != "brand") or (isinstance(v, (list, dict)) and not v and f not in ("render", "audio"))
        if empty:
            missing.append(f)
        elif f not in src:
            problems.append({"field": f, "text": f"{LABEL[f]}: chưa ghi nguồn (user / research / assumption)"})
    sys.path.insert(0, str(skill_scripts()))
    import thumbprofile as TP   # noqa: E402
    try:
        prof = TP.load(d.style_file)
    except Exception as e:  # noqa: BLE001
        problems.append({"field": "text", "text": f"style.json không đọc được: {e}"})
        prof = None
    if prof is not None:
        t = prof["text"]
        for k in ("headline_max", "line_max", "label_max"):
            if not (isinstance(t.get(k), (int, float)) and t[k] > 0):
                problems.append({"field": "text", "text": f"Giới hạn chữ {k} phải là số dương"})
        if prof["language"] != ch.get("language"):
            problems.append({"field": "language", "text": f"Hồ sơ thumbnail theo ngôn ngữ {prof['language']}, kênh là {ch.get('language')}"})
        words = " ".join([str(prof.get("channel") or "")] + [str(x) for x in (prof.get("preview") or {}).get("headline") or []]
                         + [str((prof.get("preview") or {}).get("label") or "")])
        for role in ("sans", "serif"):
            try:
                lost = TP.missing_glyphs(prof, role, words)
            except SystemExit as e:
                problems.append({"field": "fonts", "text": f"Font {role}: {e}"})
                continue
            if lost:
                problems.append({"field": "fonts", "text": f"Font {role} không có ký tự: {' '.join(lost)}"})
    pv = read_json(d.dir / "preview.json", None)
    if not pv:
        problems.append({"field": "preview", "text": "Chưa dựng thumbnail mẫu (channel.py preview)"})
    elif pv.get("digest") != style_digest(d):
        problems.append({"field": "preview", "text": "Thumbnail mẫu dựng từ hồ sơ cũ: dựng lại (channel.py preview)"})
    else:
        for im in pv.get("images", []):
            for ln in im.get("check", []):
                if not ln["ok"]:
                    problems.append({"field": "preview", "text": f"Thumbnail mẫu ({im['layout']}): {ln['text']}"})
    assumed = [f for f, s in src.items() if s.get("by") == "assumption"]
    return {"ok": not missing and not problems, "missing": [{"field": f, "text": f"{LABEL[f]}: còn trống"} for f in missing],
            "problems": problems, "assumed": assumed, "proposals": len(d.proposals)}


# ----------------------------------------------------------------------------- preview
def cmd_preview(d: Draft) -> dict:
    scripts = skill_scripts()
    p = Project(d.root)
    hold_lock(p, "draft", wait=30)
    st = read_json(d.style_file, {}) or {}
    out = d.dir / "thumbnail" / "preview"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*"):
        old.unlink()
    src = scripts.parent / "profiles" / "ja" / "examples" / "src"
    pv = st.get("preview") or {}
    words = {"headline": pv.get("headline") or ["Headline", "Punch"], "label": pv.get("label") or ""}
    layouts = st.get("layouts") or ["left"]
    specs = [{"layout": "left" if "left" in layouts else layouts[0], "image": str(src / "matsuyama_painting.jpg"),
              "subject": [0.05, 0.0, 0.95, 0.75], "mood": "neutral", **words}]
    if "split" in layouts:
        specs.append({"layout": "split", "image": str(src / "togo_painting.jpg"), "subject": [0.12, 0.02, 0.92, 0.62],
                      "mood": "victory", "image2": str(src / "matsuyama_painting.jpg"), "subject2": [0.05, 0.0, 0.95, 0.75],
                      "mood2": "tragic", **words})
    res = {"digest": style_digest(d), "images": []}
    for spec in specs:
        name = spec["layout"]
        sf = out / f"{name}.json"
        write_json(sf, spec)
        img = out / f"{name}.jpg"
        r = subprocess.run([sys.executable, str(scripts / "make.py"), str(sf), "--out", str(img), "--style", str(d.style_file)],
                           capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            res["images"].append({"layout": name, "file": None, "check": [{"ok": False, "hard": True,
                                  "text": "make.py: " + ((r.stderr or r.stdout).strip().splitlines() or ["?"])[-1]}]})
            continue
        c = subprocess.run([sys.executable, str(scripts / "check.py"), str(img), "--style", str(d.style_file)],
                           capture_output=True, text=True, encoding="utf-8")
        lines = [{"ok": ln[0] == "✓", "hard": ln[0] == "✗", "text": ln[2:]} for ln in c.stdout.splitlines()
                 if ln[:2] in ("✓ ", "✗ ", "! ") and not re.match(r"^. (Con số trong headline|Facts có trong)", ln)]
        res["images"].append({"layout": name, "file": f"draft/thumbnail/preview/{name}.jpg", "check": lines})
    write_json(d.dir / "preview.json", res)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("show")
    s = sub.add_parser("set")
    s.add_argument("field")
    s.add_argument("--value")
    s.add_argument("--file")
    s.add_argument("--by", required=True, choices=SOURCES)
    s.add_argument("--note", default="")
    k = sub.add_parser("keep")
    k.add_argument("field")
    k.add_argument("--by", required=True, choices=SOURCES)
    k.add_argument("--note", default="")
    sub.add_parser("check")
    sub.add_parser("preview")
    a = ap.parse_args()
    d = Draft(Path(a.dir).resolve())
    if a.cmd in ("set", "keep"):
        cmd_set(d, a, keep=a.cmd == "keep")
    elif a.cmd == "preview":
        res = cmd_preview(d)
        bad = sum(1 for im in res["images"] for ln in im["check"] if not ln["ok"])
        emit("channel_preview", images=len(res["images"]), problems=bad)
        for im in res["images"]:
            print(f"{im['layout']}: {im['file'] or 'not made'}")
            for ln in im["check"]:
                if not ln["ok"]:
                    print(f"  {'✗' if ln['hard'] else '!'} {ln['text']}")
        print("Sample thumbnails pass check.py" if not bad else f"{bad} problems: change the profile fields and run preview again")
    else:
        r = check(d)
        if a.cmd == "show":
            ch, st, guide = d.load()
            print(json.dumps({"channel": ch, "thumbnail": {k: st.get(k) for k in ("channel", "language", "font_files", "layouts", "text", "colors", "preview")},
                              "guide_chars": len(guide), "sources": d.sources, "human": sorted(d.human), "proposals": d.proposals, "check": r},
                             ensure_ascii=False, indent=1))
            return
        emit("channel_check", **r)
        for m in r["missing"] + r["problems"]:
            print(f"✗ {m['text']}")
        if r["assumed"]:
            print("assumed (the human checks these first): " + ", ".join(r["assumed"]))
        print("CHECK: complete" if r["ok"] else "CHECK: not complete")
        sys.exit(0 if r["ok"] else 1)


if __name__ == "__main__":
    main()
