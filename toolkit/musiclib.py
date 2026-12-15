#!/usr/bin/env python3
"""The channel's background-music library: picked per chapter by mood, mixed into work/audio/music.wav.

  python musiclib.py <project> list               # the clips (id, group, mood, length, loop), as a table
  python musiclib.py <project> pick               # fill the missing clips in work/music_cues.json
  python musiclib.py <project> check              # what is wrong with the cues (exit 1 when something is)
  python musiclib.py <project> report             # the choices as Markdown, for output/report.md
  python musiclib.py --analyze <file>...          # the app's library: length, loudness, suggested group (JSON lines)

The clips are the project's `channel/music/`: the app writes there the clips of the sets its channel picked from the
app's music library (musiclibrary.ts), with usage.json (videos per clip: `pick` prefers the less used). A clip is an
audio file named `<GROUP>-<NN>[ anything].mp3` (also .wav/.m4a/.ogg/.flac):

  BED   investigation bed, almost no melody, sits under narration (loops)
  TEN   tension, slow pulse (loops)
  REV   reveal, rising (plays once, then the chapter goes on over a bed)
  AFT   aftermath, sad (loops)
  STING a 3-5 s transition, played at chapter changes

An optional `<same name>.json` next to a clip overrides what the name implies:
  {"uid": "a1b2c3", "title": "Money Trail", "mood": "tension", "tags": ["pulse", "synth"], "loop": true, "gain_db": 0}

work/music_cues.json, written by the agent (one entry per chapter of work/plan.json, in order; the opening
belongs to the first):
  {"stings": true,
   "chapters": [{"mood": "investigation", "clip": "BED-02", "why": "the scheme is introduced"}, ...]}
"clip" may be left out: `pick` (and the mix) choose one of that mood, never the clip of the chapter before.
Entries "by": "human" are the human's: `pick` never changes them.

The mix itself is music.py's (source "library" in work/audio.json): each chapter's clip, looped with crossfades
or followed by a bed, crossfaded into the next chapter, a sting at each chapter change, every clip levelled to
the same loudness; mix.py then ducks it under the voice and normalises the whole to the target LUFS. An empty
library means no music (and no failure).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import channel_style, ffmpeg_bin, loudness, project_from_argv, read_json, write_json  # noqa: E402

AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".flac", ".opus"}
NAME = re.compile(r"^([A-Za-z]+)-(\d+)\b\s*[-_ ]*(.*)$")
GROUPS = {   # group -> (mood, loops by default)
    "BED": ("investigation", True),
    "TEN": ("tension", True),
    "REV": ("reveal", False),
    "AFT": ("aftermath", True),
    "STING": ("sting", False),
}
MOODS = ("investigation", "tension", "reveal", "aftermath")
SR = 48000
REF_LUFS = -20.0       # every clip is levelled to this before mixing; mix.py sets the music against the voice
LIB_V = 1              # bump when the library mix's sound changes

# the channel decides (style.json "music.library"); these are the defaults when it says nothing
DEFAULTS = {"stings": True, "sting_db": 0.0, "crossfade": 3.0, "chapter_crossfade": 2.5, "fade_in": 2.0, "fade_out": 6.0}


def settings(p) -> dict:
    lib = ((channel_style(p.root).get("music") or {}).get("library") or {})
    return {**DEFAULTS, **{k: v for k, v in lib.items() if not k.startswith("_")}}


def library_dir(p) -> Path:
    return p.root / "channel" / "music"


def _length(path: Path) -> float:
    """Decoded length (never a header's claim)."""
    out = subprocess.run([ffmpeg_bin(), "-v", "error", "-i", str(path), "-ac", "1", "-ar", "8000", "-f", "s16le", "-"],
                         capture_output=True).stdout
    return round(len(out) / 2 / 8000, 2)


def _sig(path: Path) -> str:
    st = path.stat()
    return f"{st.st_size}:{int(st.st_mtime)}"


def clips(p) -> list[dict]:
    """The library's clips, sorted by id. Length and loudness are measured once (cache in work/audio/)."""
    d = library_dir(p)
    if not d.is_dir():
        return []
    usage = read_json(d / "usage.json", {}) or {}   # the app-wide library's record: videos per clip (by uid)
    cache_f = p.work / "audio" / "musiclib_cache.json"
    cache = read_json(cache_f, {}) or {}
    out, changed = [], False
    for f in sorted(d.iterdir()):
        if f.suffix.lower() not in AUDIO_EXT or f.name.startswith("."):
            continue
        m = NAME.match(f.stem)
        if not m or m.group(1).upper() not in GROUPS:
            print(f"WARNING: {f.name}: not named <GROUP>-<NN> with GROUP one of {', '.join(GROUPS)}; skipped", file=sys.stderr)
            continue
        group = m.group(1).upper()
        cid = f"{group}-{int(m.group(2)):02d}"
        side = read_json(f.with_suffix(".json"), {}) or {}
        mood, loop = GROUPS[group]
        c = cache.get(f.name) or {}
        if c.get("sig") != _sig(f):
            try:
                c = {"sig": _sig(f), "length": _length(f), "lufs": loudness(f)}
            except Exception as e:   # an unreadable file: say so, use the rest
                print(f"WARNING: {f.name}: cannot be read ({e}); skipped", file=sys.stderr)
                continue
            cache[f.name], changed = c, True
        out.append({"id": cid, "uid": side.get("uid") or cid, "uses": int((usage.get(side.get("uid") or cid) or {}).get("uses") or 0),
                    "group": group, "file": f"channel/music/{f.name}", "title": side.get("title") or m.group(3).strip() or cid,
                    "mood": side.get("mood") or mood, "tags": side.get("tags") or [], "loop": bool(side.get("loop", loop)),
                    "gain_db": float(side.get("gain_db") or 0), "length": c["length"], "lufs": c["lufs"], "sig": c["sig"]})
    if changed:
        write_json(cache_f, cache)
    seen = set()
    for c in out:
        if c["id"] in seen:
            print(f"WARNING: two files are {c['id']}; the first one is used", file=sys.stderr)
        seen.add(c["id"])
    return [c for i, c in enumerate(out) if c["id"] not in {x["id"] for x in out[:i]}]


def segments(plan: dict) -> list[dict]:
    """One segment per chapter: [its start, the next chapter's start); the opening belongs to the first."""
    dur = float(plan["duration"])
    ch = plan.get("chapters") or []
    if not ch:
        return [{"n": 1, "title": plan.get("title") or "", "s": 0.0, "e": dur}]
    starts = [0.0] + [float(c["s"]) for c in ch[1:]]
    ends = starts[1:] + [dur]
    return [{"n": i + 1, "title": c.get("title", ""), "s": round(s, 3), "e": round(e, 3)} for i, (c, s, e) in enumerate(zip(ch, starts, ends))]


def resolve(cues: dict, segs: list[dict], lib: list[dict]) -> list[dict]:
    """Every segment's clip: the one the cue names if the library has it, else one of the cue's mood (else a bed),
    the least used so far and never the clip of the segment before. Deterministic."""
    music = [c for c in lib if c["group"] != "STING"]
    by_id = {c["id"]: c for c in music}
    entries = list((cues or {}).get("chapters") or [])
    used: dict[str, int] = {}
    out, prev = [], None
    for i, sg in enumerate(segs):
        e = entries[i] if i < len(entries) and isinstance(entries[i], dict) else {}
        mood = e.get("mood") or "investigation"
        clip = by_id.get(e.get("clip") or "")
        if clip and clip["id"] == prev and e.get("by") != "human":   # never twice in a row (the human's pick stands)
            clip = None
        auto = clip is None
        if auto:
            pool = [c for c in music if c["mood"] == mood] or [c for c in music if c["group"] == "BED"] or music
            pool = [c for c in pool if c["id"] != prev] or pool
            # least used in this video, then across the channel's earlier videos: videos should not sound alike
            clip = min(pool, key=lambda c: (used.get(c["id"], 0), c.get("uses", 0), c["id"])) if pool else None
        if clip:
            used[clip["id"]] = used.get(clip["id"], 0) + 1
        out.append({**sg, "mood": mood, "clip": clip["id"] if clip else None, "auto": auto, "why": e.get("why", ""),
                    "by": e.get("by")})
        prev = clip["id"] if clip else None
    return out


def stings_at(segs: list[dict], lib: list[dict], cfg: dict, cues: dict) -> list[dict]:
    if not cfg["stings"] or (cues or {}).get("stings") is False:
        return []
    st = [c for c in lib if c["group"] == "STING"]
    if not st:
        return []
    return [{"t": sg["s"], "clip": st[i % len(st)]["id"]} for i, sg in enumerate(segs[1:])]


def load_cues(p) -> dict:
    return read_json(p.work / "music_cues.json", {}) or {}


def wanted(p, plan: dict) -> dict:
    """What music.wav must be made from (music.py --status compares it)."""
    lib = clips(p)
    cfg = settings(p)
    cues = load_cues(p)
    segs = segments(plan)
    picks = resolve(cues, segs, lib)
    used = {x["clip"] for x in picks} | {s["clip"] for s in stings_at(segs, lib, cfg, cues)}
    return {"v": LIB_V, "source": "library", "duration": round(float(plan["duration"]), 3),
            "chapters": [s["s"] for s in segs],
            "cues": [{"s": x["s"], "e": x["e"], "title": x["title"], "mood": x["mood"], "clip": x["clip"]} for x in picks],
            "stings": stings_at(segs, lib, cfg, cues),
            # a clip of the app's library is known by its uid (a re-copied file keeps it); a hand-made one by its file
            "clips": hashlib.sha1(json.dumps(sorted((c["id"], c["uid"] if c["uid"] != c["id"] else c["sig"], c["loop"],
                                                     c["gain_db"]) for c in lib if c["id"] in used)).encode()).hexdigest()[:12],
            "uids": {c["id"]: c["uid"] for c in lib if c["id"] in used},   # which videos used which clip (the app)
            "settings": cfg, "library": len(lib)}


# --------------------------------------------------------------------------- the mix
def _decode(p, clip: dict):
    import numpy as np
    raw = subprocess.run([ffmpeg_bin(), "-v", "error", "-i", str(p.abs(clip["file"])), "-ac", "2", "-ar", str(SR),
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, np.float32).reshape(-1, 2).T.copy()
    a *= 10 ** ((REF_LUFS - clip["lufs"] + clip["gain_db"]) / 20)
    return a


def placements(want: dict, lib: list[dict]) -> list[tuple]:
    """(clip id, start s, offset in clip s, length s, fade in s, fade out s, gain dB) for every piece of the track."""
    by_id = {c["id"]: c for c in lib}
    cfg = want["settings"]
    xf, cxf, dur = float(cfg["crossfade"]), float(cfg["chapter_crossfade"]), want["duration"]
    beds = [c for c in lib if c["group"] == "BED"]
    out = []
    prev_bed = None
    for i, cue in enumerate(want["cues"]):
        clip = by_id.get(cue["clip"] or "")
        if not clip:
            continue
        a = max(0.0, cue["s"] - cxf / 2)
        b = min(dur, cue["e"] + cxf / 2)
        fin = cfg["fade_in"] if a <= 0 else cxf
        fout = cfg["fade_out"] if b >= dur else cxf
        t, cur, first = a, clip, True
        while t < b - 0.05:
            if cur["length"] <= xf + 0.5:   # too short to crossfade into itself: once only
                out.append((cur["id"], t, 0.0, min(cur["length"], b - t), fin if first else xf, min(fout, cur["length"] / 2), 0.0))
                break
            n = min(cur["length"], b - t)
            last = t + n >= b - 0.05
            out.append((cur["id"], t, 0.0, n, fin if first else xf, fout if last else xf, 0.0))
            if last:
                break
            t += n - xf
            first = False
            if not cur["loop"]:   # a reveal plays once; the chapter goes on over a bed (or the clip again if none)
                alt = [c for c in beds if c["id"] != prev_bed] or beds
                cur = alt[0] if alt else cur
                prev_bed = cur["id"]
    for s in want["stings"]:
        c = by_id.get(s["clip"])
        if c and s["t"] < dur:
            n = min(c["length"], dur - s["t"])
            out.append((c["id"], s["t"], 0.0, n, 0.02, min(0.5, n / 2), float(cfg["sting_db"])))
    return out


def render(p, want: dict, dest: Path, progress=None) -> None:
    """Write the library track to dest (48 kHz stereo 16-bit WAV), window by window: memory stays small."""
    import wave

    import numpy as np
    lib = clips(p)
    pcs = placements(want, lib)
    pcm = {cid: _decode(p, next(c for c in lib if c["id"] == cid)) for cid in {x[0] for x in pcs}}
    n_total = int(want["duration"] * SR)
    win = 30 * SR
    with wave.open(str(dest), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        for w0 in range(0, n_total, win):
            w1 = min(n_total, w0 + win)
            buf = np.zeros((2, w1 - w0), np.float32)
            for cid, start, off, length, fin, fout, gdb in pcs:
                a0, a1 = int(start * SR), int((start + length) * SR)
                lo, hi = max(a0, w0), min(a1, w1)
                if lo >= hi:
                    continue
                src = pcm[cid]
                i0 = int(off * SR) + (lo - a0)
                seg = src[:, i0:i0 + (hi - lo)]
                if seg.shape[1] < hi - lo:
                    seg = np.pad(seg, ((0, 0), (0, hi - lo - seg.shape[1])))
                tt = (np.arange(lo, hi) - a0) / SR
                g = np.ones(hi - lo, np.float32)
                if fin > 0:
                    g *= np.sin(np.clip(tt / fin, 0, 1) * np.pi / 2)              # equal-power crossfades
                if fout > 0:
                    g *= np.sin(np.clip((length - tt) / fout, 0, 1) * np.pi / 2)
                buf[:, lo - w0:hi - w0] += seg * g * (10 ** (gdb / 20))
            w.writeframes((np.clip(buf, -1, 1).T * 32767).astype("<i2").tobytes())
            if progress:
                progress(w1 / n_total)


# --------------------------------------------------------------------------- commands
# --------------------------------------------------------------------------- analysis (the app's music library)
KEYWORDS = [   # (group, words in a file name)
    ("STING", ("sting", "transition", "stinger", "hit", "whoosh", "impact", "swoosh")),
    ("REV", ("reveal", "rise", "rising", "riser", "build", "buildup", "climax", "crescendo")),
    ("TEN", ("tension", "tense", "suspense", "pulse", "thriller", "danger", "chase", "money trail")),
    ("AFT", ("aftermath", "sad", "grief", "loss", "lament", "elegy", "melancholy", "sorrow", "requiem")),
    ("BED", ("bed", "underscore", "investigation", "ambient", "background", "drone", "atmosphere", "pad")),
]


def analyze(path: Path) -> dict:
    """Length (decoded), loudness and a suggested group for one file of the app's library:
    from a GROUP-NN name (certain), words in the name, else the sound (energy rise, pulse, dynamics)."""
    import numpy as np
    out: dict = {"file": str(path)}
    sr = 11025
    raw = subprocess.run([ffmpeg_bin(), "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                         capture_output=True).stdout
    x = np.frombuffer(raw, np.float32)
    if not len(x):
        return {**out, "error": "cannot decode"}
    out["length"] = round(len(x) / sr, 2)
    try:
        out["lufs"] = loudness(path)
    except Exception:
        out["lufs"] = None
    m = NAME.match(path.stem)
    if m and m.group(1).upper() in GROUPS:
        g = m.group(1).upper()
        return {**out, "group": g, "title": m.group(3).strip(), "suggest": None}
    low = path.stem.lower().replace("_", " ").replace("-", " ")
    for g, words in KEYWORDS:
        w = next((w for w in words if re.search(rf"\b{re.escape(w)}\b", low)), None)
        if w:
            return {**out, "suggest": {"group": g, "why": f"tên file có “{w}”"}}
    # the sound: 0.25 s frames
    fr = int(sr * 0.25)
    n = len(x) // fr
    e = np.sqrt((x[: n * fr].reshape(n, fr) ** 2).mean(1)) + 1e-6
    db = 20 * np.log10(e)
    if out["length"] < 10:
        return {**out, "suggest": {"group": "STING", "why": f"ngắn ({out['length']:.0f} s)"}}
    third = max(1, n // 3)
    rise = float(np.median(db[-third:]) - np.median(db[:third]))
    dyn = float(np.percentile(db, 95) - np.percentile(db, 10))
    on = np.maximum(0, np.diff(db))
    on = on - on.mean()
    ac = np.correlate(on, on, "full")[len(on) - 1:]
    ac = ac / (ac[0] + 1e-9)
    pulse = float(ac[2:9].max()) if len(ac) > 9 else 0.0     # a repeat every 0.5-2 s
    feats = {"rise_db": round(rise, 1), "dynamics_db": round(dyn, 1), "pulse": round(pulse, 2)}
    if rise > 6:
        sug = ("REV", f"âm lượng dâng {rise:.0f} dB từ đầu tới cuối")
    elif pulse > 0.3:
        sug = ("TEN", "có nhịp đập đều")
    elif dyn < 10:
        sug = ("BED", "đều, ít biến động")
    else:
        sug = ("AFT", "không rõ nhịp, có biến động (đoán, nên nghe lại)")
    return {**out, "features": feats, "suggest": {"group": sug[0], "why": sug[1]}}


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--analyze":   # the app's library: no project
        for f in sys.argv[2:]:
            try:
                r = analyze(Path(f))
            except Exception as e:
                r = {"file": f, "error": str(e)}
            print(json.dumps(r, ensure_ascii=False), flush=True)
        return
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("cmd", choices=["list", "pick", "check", "report"])
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    lib = clips(p)
    if a.cmd == "list":
        if not lib:
            print("The channel has no music library (channel/music/ is empty): use the generated score (source \"generated\").")
            return
        print(f"{'id':9s} {'mood':13s} {'len':>6s} loop  title / tags")
        for c in lib:
            print(f"{c['id']:9s} {c['mood']:13s} {c['length']:6.1f} {'yes ' if c['loop'] else 'no  '}  {c['title']}"
                  + (f"  [{', '.join(c['tags'])}]" if c["tags"] else ""))
        print(f"\n{len(lib)} clips. Moods: {', '.join(MOODS)}. Write work/music_cues.json, then `musiclib.py . pick`.")
        return
    plan = read_json(p.work / "plan.json", None)
    if not plan:
        sys.exit("no work/plan.json yet: the music follows the plan's chapters")
    segs = segments(plan)
    cues = load_cues(p)
    if a.cmd == "pick":
        if not lib:
            sys.exit("the music library is empty: nothing to pick")
        picks = resolve(cues, segs, lib)
        old = list(cues.get("chapters") or [])
        new = []
        for i, x in enumerate(picks):
            e = dict(old[i]) if i < len(old) and isinstance(old[i], dict) else {}
            if e.get("by") != "human":
                e.setdefault("mood", x["mood"])
                e["clip"] = x["clip"]
            e["chapter"] = x["title"]
            new.append(e)
        write_json(p.work / "music_cues.json", {**cues, "chapters": new, "stings": cues.get("stings", True)})
        for x, e in zip(picks, new):
            print(f"{x['s']:8.1f}s  {e.get('clip') or '-':9s} {e.get('mood', ''):13s} {x['title']}")
        return
    if a.cmd == "check":
        bad = []
        if not lib:
            print("music library empty: the video gets no background music from it")
            return
        ids = {c["id"] for c in lib if c["group"] != "STING"}
        entries = cues.get("chapters") or []
        if len(entries) != len(segs):
            bad.append(f"{len(entries)} cue(s) for {len(segs)} chapter(s): one per chapter of work/plan.json")
        for i, e in enumerate(entries):
            if e.get("mood") not in MOODS:
                bad.append(f"chapter {i + 1}: mood {e.get('mood')!r} is not one of {', '.join(MOODS)}")
            if e.get("clip") and e["clip"] not in ids:
                bad.append(f"chapter {i + 1}: clip {e['clip']} is not in the library")
        picks = resolve(cues, segs, lib)
        for x, y in zip(picks, picks[1:]):
            if x["clip"] and x["clip"] == y["clip"]:
                bad.append(f"chapters {x['n']} and {y['n']} both use {x['clip']}: never the same clip twice in a row")
        print("\n".join(f"✗ {b}" for b in bad) or "✓ music cues OK")
        sys.exit(1 if bad else 0)
    if a.cmd == "report":
        if not lib:
            print("Background music: the channel's music library is empty, no library music.")
            return
        picks = resolve(cues, segs, lib)
        by_id = {c["id"]: c for c in lib}
        print("| Chương | Bắt đầu | Tâm trạng | Đoạn nhạc | Lý do |\n|---|---|---|---|---|")
        for x in picks:
            c = by_id.get(x["clip"] or "")
            m, s = divmod(int(x["s"]), 60)
            print(f"| {x['n']}. {x['title']} | {m}:{s:02d} | {x['mood']} | {x['clip'] or '—'}"
                  f"{' ' + c['title'] if c and c['title'] != c['id'] else ''} | {x['why'] or ('tự chọn theo tâm trạng' if x['auto'] else '')} |")
        st = stings_at(segs, lib, settings(p), cues)
        if st:
            print(f"\nChuyển chương: {', '.join(sorted({s['clip'] for s in st}))} ({len(st)} lần).")


if __name__ == "__main__":
    main()
