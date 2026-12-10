#!/usr/bin/env python3
"""Sound effects (1.9): accents on the video's moments and ambience beds under scenes, as the channel's style says.

  python sfx.py <project> sounds                      the sounds this channel may use (name, kind, what it is)
  python sfx.py <project> list                        every cue: the automatic accents and the placed ones
  python sfx.py <project> add <sound> --at <s> [--dur <s>] [--gain <dB>] [--note "why"] [--by agent|human]
  python sfx.py <project> set <cue> [--at <s>] [--dur <s>] [--gain <dB>] [--sound <name>] [--lock|--unlock] [--by ...]
  python sfx.py <project> remove <cue> [--by agent|human]
  python sfx.py <project> mute <auto cue> | unmute <auto cue>     (the app's: --by human)
  python sfx.py <project> check                       density, overlaps, sounds the channel does not use (exit 1)
  python sfx.py <project> render [--if-stale]          work/audio/sfx_accents.wav + sfx_ambience.wav (mix.py runs it)
  python sfx.py <project> state                       all of the above as one JSON line (the app's Audio tab)
  python sfx.py <project> search "<words>" [--source commons|freesound|all] [--bed] [--max-dur <s>] [--n 10]
  python sfx.py <project> get <ref> --name <short name> --what "what it is" [--bed]   (a search result → dl:<id>)
  python sfx.py <project> credits                     the description's lines for the sounds that need credit
  python sfx.py --catalog                             every sound as JSON (the app's channel page)
  python sfx.py --sample <sound> <out.wav>            one made sound on its own, to listen to (the app's channel page)

The channel decides (channel/style/style.json "sfx"): enabled, which sound plays on each kind of moment
("accents": opening, chapter, map, label), how many accents a minute at most, whether ambience beds are used, the
sounds allowed, and their levels below the narration (accent_db, ambience_db). Its guide.md says how to use them.
A project switches them off with work/audio.json "sfx": false. A project without a style of its own (made before
channels had styles) has none.

work/sfx.json {"cues": [{"id", "sound", "t", "dur", "gain_db", "by", "locked", "note"}], "muted": ["auto:<shot id>"]}
The automatic accents are not stored: they follow the plan (the opening title, each chapter card, maps, name tags);
the human can mute one. A cue the human added, changed or locked is theirs: the agent's `set`/`remove` refuse it.
Times are seconds of the narration (the plan's clock): a re-plan does not move them. Holds the "sfx" lock to write.

Sounds: the ones made here (no samples: nothing to license, nothing for Content ID to match, the same every time),
the channel's library (lib:<id>) and sounds fetched for this project from Wikimedia Commons or Freesound (dl:<id>),
as the channel allows ("sfx.online"; see sfxlib.py for the licences and how the Freesound key stays in the app).
An accent is levelled so 0 dB sits at the narration's loudness; a bed loops for its cue's length and fades in/out;
mix.py ducks the beds under the voice like the music, never the accents.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sfxlib  # noqa: E402
from vidcc.common import (Project, audio_config, channel_style, die, emit, hold_lock, project_from_argv,  # noqa: E402
                          read_json, replace_file, write_json)

SR = 48000
REF_DBFS = -14.0      # a sound at 0 dB: its loud part at this RMS, which mix.py lines up with the narration
FADE = 1.5            # beds fade in/out
SFX_V = 1             # bump when a sound changes: the tracks are rebuilt
SAMPLE_BED = 8.0      # how long a bed's sample is (--sample)


# ----------------------------------------------------------------------------- the sounds
def _np():
    import numpy as np
    return np


def _noise(n, seed):
    return _np().random.default_rng(seed).normal(0, 1, n)


def _filt(x, hi=None, lo=None, order=2):
    np = _np()
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-9
    H = np.ones_like(f)
    if hi:
        H /= np.sqrt(1 + (f / hi) ** (2 * order))
    if lo:
        H /= np.sqrt(1 + (lo / f) ** (2 * order))
    return np.fft.irfft(X * H, len(x))


def _sweep_noise(n, f0, f1, f2, seed, q=1.2):
    """Noise through a band-pass whose centre moves f0 -> f1 -> f2 (a whoosh), block by block."""
    np = _np()
    x = _noise(n, seed)
    out = np.zeros(n)
    blk = 1024
    for i in range(0, n, blk):
        u = i / max(1, n - 1)
        fc = f0 + (f1 - f0) * (u / 0.5) if u < 0.5 else f1 + (f2 - f1) * ((u - 0.5) / 0.5)
        seg = x[max(0, i - blk):i + 2 * blk]
        y = _filt(seg, hi=fc * (1 + 1 / q), lo=fc / (1 + 1 / q))
        off = i - max(0, i - blk)
        out[i:i + blk] = y[off:off + blk][:len(out[i:i + blk])]
    return out


def _env(n, attack, release, shape=1.0):
    np = _np()
    t = np.arange(n) / SR
    d = n / SR
    return np.clip(t / max(attack, 1e-4), 0, 1) ** shape * np.clip((d - t) / max(release, 1e-4), 0, 1) ** shape


def s_whoosh(seed):
    np = _np()
    n = int(0.9 * SR)
    x = _sweep_noise(n, 300, 2200, 500, seed) * _env(n, 0.45, 0.45, 1.6)
    pan = np.linspace(0.25, 0.75, n)
    return x * (1 - pan), x * pan


def s_swoosh(seed):
    np = _np()
    n = int(0.45 * SR)
    x = _sweep_noise(n, 900, 5000, 2500, seed, q=1.6) * _env(n, 0.18, 0.27, 1.4)
    pan = np.linspace(0.7, 0.3, n)
    return x * (1 - pan), x * pan


def s_boom(seed):
    np = _np()
    n = int(2.2 * SR)
    t = np.arange(n) / SR
    f = 90 * np.exp(-t * 1.2) + 62
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.2)
    thump = _filt(_noise(n, seed), hi=400, lo=70) * np.exp(-t * 9) * 0.6
    tail = _filt(_noise(n, seed + 1), hi=900, lo=90) * np.exp(-t * 2.5) * 0.12
    x = (body + thump + tail) * np.minimum(1, t / 0.004)
    return x, x


def s_riser(seed):
    np = _np()
    n = int(2.0 * SR)
    t = np.arange(n) / SR
    u = t / t[-1]
    tone = np.sin(2 * np.pi * np.cumsum(220 + 900 * u ** 2) / SR) * 0.35
    air = _sweep_noise(n, 400, 1800, 4000, seed) * 0.8
    x = (tone + air) * u ** 2.2 * np.clip((n / SR - t) / 0.03, 0, 1)
    return x * 0.9, x


def s_pop(seed):
    np = _np()
    n = int(0.12 * SR)
    t = np.arange(n) / SR
    x = np.sin(2 * np.pi * np.cumsum(520 + 700 * (t / t[-1])) / SR) * np.exp(-t * 38) * np.minimum(1, t / 0.002)
    return x, x


def s_ding(seed):
    np = _np()
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    f = 1318.5
    x = sum(a * np.sin(2 * np.pi * f * r * t) * np.exp(-t * d) for r, a, d in ((1, 1, 2.4), (2.76, 0.45, 4.5), (5.4, 0.2, 8)))
    x *= np.minimum(1, t / 0.002)
    return x * 0.8, x


def s_click(seed):
    np = _np()
    n = int(0.05 * SR)
    t = np.arange(n) / SR
    x = _filt(_noise(n, seed), hi=6000, lo=1500) * np.exp(-t * 160) + np.sin(2 * np.pi * 1800 * t) * np.exp(-t * 120) * 0.5
    return x, x


def _bed(n, seed, fn):
    return fn(n, seed)


def b_tick(n, seed):
    np = _np()
    out = np.zeros(n)
    k = int(0.03 * SR)
    t = np.arange(k) / SR
    for i, st in enumerate(range(0, n - k, SR)):
        f = 2600 if i % 2 == 0 else 2100
        out[st:st + k] += (np.sin(2 * np.pi * f * t) + 0.5 * _filt(_noise(k, seed + i), hi=7000, lo=2000)) * np.exp(-t * 140)
    return out, out


def b_heartbeat(n, seed):
    np = _np()
    out = np.zeros(n)
    k = int(0.18 * SR)
    t = np.arange(k) / SR
    thump = np.sin(2 * np.pi * np.cumsum(95 - 30 * t / t[-1]) / SR) * np.exp(-t * 22) * np.minimum(1, t / 0.005)
    period = int(0.95 * SR)
    for st in range(0, n - k - int(0.28 * SR), period):
        out[st:st + k] += thump
        out[st + int(0.28 * SR):st + int(0.28 * SR) + k] += thump * 0.7
    return out, out


def _lfo(n, period, seed, depth):
    np = _np()
    t = np.arange(n) / SR
    ph = np.random.default_rng(seed).uniform(0, 6.28)
    return 1 - depth + depth * (0.5 + 0.5 * np.sin(2 * np.pi * t / period + ph))


def b_wind(n, seed):
    a = _filt(_noise(n, seed), hi=700, lo=120) * _lfo(n, 7.0, seed, 0.6)
    b = _filt(_noise(n, seed + 9), hi=1400, lo=300) * _lfo(n, 4.3, seed + 3, 0.7) * 0.4
    return a + b * 0.6, a * 0.8 + b


def b_rain(n, seed):
    np = _np()
    base = _filt(_noise(n, seed), hi=8000, lo=1200) * 0.5
    drops = np.zeros(n)
    rng = np.random.default_rng(seed)
    k = int(0.01 * SR)
    t = np.arange(k) / SR
    for st in rng.integers(0, max(1, n - k), size=int(n / SR * 25)):
        drops[st:st + k] += rng.uniform(0.3, 1) * np.exp(-t * 600)
    drops = _filt(drops, hi=6000, lo=1500)
    return base + drops * 0.6, base * 0.9 + drops * 0.5


def b_sea(n, seed):
    x = _filt(_noise(n, seed), hi=900, lo=80) * _lfo(n, 8.5, seed, 0.85)
    y = _filt(_noise(n, seed + 5), hi=2500, lo=500) * _lfo(n, 8.5, seed, 0.9) ** 2 * 0.35
    return x + y, x * 0.9 + y * 1.1


def b_fire(n, seed):
    np = _np()
    bed = _filt(_noise(n, seed), hi=500, lo=80) * 0.5
    cr = np.zeros(n)
    rng = np.random.default_rng(seed)
    k = int(0.006 * SR)
    for st in rng.integers(0, max(1, n - k), size=int(n / SR * 12)):
        cr[st:st + k] += rng.uniform(0.4, 1) * rng.choice([-1, 1])
    cr = _filt(cr, hi=7000, lo=1500) * 2.5
    return bed + cr, bed + cr * 0.8


def b_rumble(n, seed):
    np = _np()
    out = _filt(_noise(n, seed), hi=220, lo=70) * 0.15
    rng = np.random.default_rng(seed)
    k = int(2.5 * SR)
    t = np.arange(k) / SR
    st = int(rng.uniform(0.5, 3) * SR)
    while st < n - k:
        out[st:st + k] += _filt(_noise(k, int(st)), hi=260, lo=70) * np.exp(-t * 1.6) * np.minimum(1, t / 0.08) * rng.uniform(0.6, 1.2)
        st += int(rng.uniform(4, 9) * SR)
    return out, out


def b_drone(n, seed):
    np = _np()
    t = np.arange(n) / SR
    x = sum(a * np.sin(2 * np.pi * f * t + i) for i, (f, a) in enumerate(((110, 1), (110.4, 0.8), (164.8, 0.5), (220.3, 0.25))))
    x *= _lfo(n, 11, seed, 0.4)
    return x, x * 0.95


# name: (bed?, what it is, maker). An accent is one hit; a bed is any length.
SOUNDS = {
    "whoosh": (False, "soft air sweep (0.9 s), a transition", s_whoosh),
    "swoosh": (False, "short bright sweep (0.45 s), a quick transition", s_swoosh),
    "boom": (False, "deep low hit with a tail (2 s), weight under a title or a reveal", s_boom),
    "riser": (False, "2 s rise that ends on the moment (placed so it ends at --at)", s_riser),
    "pop": (False, "light pop (0.1 s), something appears", s_pop),
    "ding": (False, "bell ding (1.5 s), a surprising number or fact", s_ding),
    "click": (False, "tiny click, a list item or a counter", s_click),
    "tick": (True, "clock ticking, one tick a second: time running out, waiting", b_tick),
    "heartbeat": (True, "slow heartbeat: suspense, fear", b_heartbeat),
    "wind": (True, "wind, gusting slowly: open land, cold, desolation", b_wind),
    "rain": (True, "steady rain", b_rain),
    "sea": (True, "waves on a shore, slow swells: the sea, a voyage", b_sea),
    "fire": (True, "crackling fire", b_fire),
    "rumble": (True, "distant low rumbles: far thunder or far guns, felt more than heard", b_rumble),
    "drone": (True, "low, slowly beating tone: unease, mystery", b_drone),
}


def registry(p: Project) -> dict[str, dict]:
    """Every sound this project can play: made here, the channel's library (lib:), fetched (dl:)."""
    reg = {n: {"bed": bed, "what": what, "kind": "made"} for n, (bed, what, _) in SOUNDS.items()}
    for name, e in sfxlib.entries(p.root).items():
        reg[name] = {"bed": bool(e.get("bed")), "what": e.get("what") or e.get("title") or name, "kind": e["kind"],
                     "path": e["path"], "license": e.get("license"), "credit": sfxlib.credit(e), "title": e.get("title"),
                     "source": e.get("source"), "page": e.get("page")}
    return reg


def make(name: str, n: int | None, seed: int, reg: dict | None = None):
    """(left, right) of a sound at REF_DBFS; a bed of n samples, faded in/out."""
    np = _np()
    info = (reg or {}).get(name) or {"kind": "made"}
    if info["kind"] != "made":
        bed = bool(info["bed"])
        l, r = sfxlib.from_file(info["path"], bed, n)
        fn = None
    else:
        bed, _, fn = SOUNDS[name]
    if bed:
        if fn:
            loop = max(int(4 * SR), n or 0)
            l, r = fn(loop, seed)
        l, r = l[:n], r[:n]
        fade = np.clip(np.minimum(np.arange(n), n - np.arange(n)) / (FADE * SR), 0, 1)
        l, r = l * fade, r * fade
        rms = float(np.sqrt(np.mean(np.concatenate([l, r]) ** 2)) + 1e-9)
    else:
        if fn:
            l, r = fn(seed)
        e = np.concatenate([l, r]) ** 2
        w = int(0.1 * SR)
        win = np.convolve(e, np.ones(w) / w, mode="valid") if len(e) > w else e
        rms = float(np.sqrt(win.max()) + 1e-9)
    g = 10 ** (REF_DBFS / 20) / rms
    return l * g, r * g


# ----------------------------------------------------------------------------- the channel's settings and the cues
def settings(p: Project) -> dict:
    """The channel's sfx block; "active" = there are sound effects in this project's mix."""
    own = (p.root / "channel" / "style" / "style.json").is_file()
    st = dict(channel_style(p.root).get("sfx") or {})
    st["active"] = bool(own and st.get("enabled") and audio_config(p).get("sfx", True) is not False)
    return st


def load(p: Project) -> dict:
    d = read_json(p.work / "sfx.json", None) or {}
    return {"cues": list(d.get("cues") or []), "muted": list(d.get("muted") or [])}


def auto_cues(p: Project, st: dict, reg: dict | None = None) -> list[dict]:
    """The accents the channel puts on the plan's moments: the opening title, chapter cards, maps (pictures drawn by
    maps.py) and name tags (they appear 0.4 s into their shot). A riser ends on its moment."""
    plan = read_json(p.work / "plan.json", None) or {}
    acc = st.get("accents") or {}
    reg = reg or registry(p)
    out = []
    for sh in plan.get("shots", []):
        f = str(sh.get("file") or "")
        hits = []
        if sh["kind"] == "opening" and acc.get("opening"):   # the title fades in from 0.3 s; a riser needs 2 s to build
            hits.append((acc["opening"], max(sh["s"] + 2.0, 2.0) if acc["opening"] == "riser" else sh["s"] + 0.3))
        if sh["kind"] == "chapter" and acc.get("chapter"):
            hits.append((acc["chapter"], sh["s"] - 0.2))
        if sh["kind"] == "image" and f.startswith("work/gen/") and acc.get("map"):
            hits.append((acc["map"], sh["s"] + 0.2))
        if sh.get("label") and sh["kind"] in ("image", "clip") and acc.get("label"):
            hits.append((acc["label"], sh["s"] + 0.4))
        for k, (snd, t) in enumerate(hits):
            if snd in reg and not reg[snd]["bed"]:
                out.append({"id": f"auto:{sh['id']}" + (f":{k}" if k else ""), "sound": snd, "t": round(max(0.0, t), 3),
                            "dur": None, "gain_db": 0.0, "by": "auto"})
    return out


def all_cues(p: Project, st: dict | None = None, reg: dict | None = None) -> list[dict]:
    st = st or settings(p)
    d = load(p)
    muted = set(d["muted"])
    cues = [dict(c, muted=c["id"] in muted) for c in auto_cues(p, st, reg)] + d["cues"]
    return sorted(cues, key=lambda c: c["t"])


def span(c: dict, reg: dict) -> tuple[float, float]:
    """When a cue sounds: a riser ends at its time, everything else starts there."""
    info = reg.get(c["sound"]) or {"bed": False, "kind": "made"}
    if info["bed"]:
        return c["t"], c["t"] + float(c.get("dur") or 0)
    if c["sound"] == "riser":
        return c["t"] - 2.0, c["t"]
    if info["kind"] != "made":
        return c["t"], c["t"] + min(sfxlib.ACCENT_MAX, sfxlib.length(info["path"]))
    return c["t"], c["t"] + 1.0


def online(st: dict) -> dict:
    o = dict(st.get("online") or {})
    return {"enabled": bool(o.get("enabled")), "sources": list(o.get("sources") or ["commons", "freesound"]),
            "licenses": list(o.get("licenses") or ["cc0", "pd", "cc-by"])}


def usable(name: str, info: dict, st: dict) -> str | None:
    """Why the agent may not use this sound (None: it may)."""
    if info["kind"] == "made" and name not in (st.get("sounds") or []):
        return f"{name} is not one of the channel's sounds ({', '.join(st.get('sounds') or [])})"
    if info["kind"] == "download":
        on = online(st)
        if not on["enabled"]:
            return f"{name}: the channel uses no sounds from the internet (sfx.online)"
        if info.get("license") not in on["licenses"]:
            return f"{name}: licence {info.get('license')} is not one the channel accepts ({', '.join(on['licenses'])})"
    if info["bed"] and not st.get("ambience"):
        return "the channel uses no ambience beds"
    return None


def problems(p: Project, st: dict) -> list[tuple[bool, str]]:
    """(hard, text): hard ones must be fixed; the rest are the channel's limits to keep."""
    out = []
    plan = read_json(p.work / "plan.json", None) or {}
    dur = float(plan.get("duration") or 0)
    reg = registry(p)
    live = [c for c in all_cues(p, st, reg) if not c.get("muted")]
    for c in live:
        info = reg.get(c["sound"])
        if not info:
            out.append((True, f"{c['id']}: unknown sound {c['sound']} (its file was removed?)"))
            continue
        why = usable(c["sound"], info, st) if c["by"] == "agent" else None
        if why:
            out.append((True, f"{c['id']}: {why}"))
        if info["bed"] and (not c.get("dur") or float(c["dur"]) < 3):
            out.append((True, f"{c['id']}: a bed needs --dur of 3 s or more"))
        a, b = span(c, reg)
        if dur and (a < 0 or b > dur + 0.5):
            out.append((True, f"{c['id']}: outside the video (0–{dur:.1f} s)"))
    accents = [c for c in live if c["sound"] in reg and not reg[c["sound"]]["bed"]]
    for x, y in zip(accents, accents[1:]):
        if y["t"] - x["t"] < 1.0:
            out.append((False, f"{x['id']} and {y['id']} sound within {y['t'] - x['t']:.2f} s of each other"))
    mx = int(st.get("max_per_minute") or 0)
    if mx:
        ts = [c["t"] for c in accents]
        worst, at = 0, 0.0
        for i, t in enumerate(ts):
            n = sum(1 for u in ts[i:] if u < t + 60)
            if n > worst:
                worst, at = n, t
        if worst > mx:
            out.append((False, f"{worst} accents in the minute from {at:.0f} s (the channel's limit: {mx} a minute)"))
    beds = sorted((span(c, reg) for c in live if c["sound"] in reg and reg[c["sound"]]["bed"]))
    for (a0, b0), (a1, b1) in zip(beds, beds[1:]):
        if a1 < b0 - FADE:
            out.append((False, f"two beds overlap at {a1:.1f}–{min(b0, b1):.1f} s"))
    return out


# ----------------------------------------------------------------------------- the tracks
def render_key(p: Project, st: dict, dur: float, reg: dict) -> str:
    cues = [c for c in all_cues(p, st, reg) if not c.get("muted")]
    keep = {k: st.get(k) for k in ("accent_db", "ambience_db")}
    files = {}
    for c in cues:   # a sound from a file: its size and time, so a replaced file is mixed again
        info = reg.get(c["sound"]) or {}
        if info.get("path"):
            s = os.stat(info["path"])
            files[c["sound"]] = [s.st_size, int(s.st_mtime)]
    blob = {"v": SFX_V, "cues": cues, "st": keep, "dur": round(dur, 3)}
    if files:
        blob["files"] = files
    return hashlib.sha1(json.dumps(blob, sort_keys=True).encode()).hexdigest()


def _write(path: Path, l, r) -> None:
    np = _np()
    part = path.with_name(path.stem + ".part.wav")
    with wave.open(str(part), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.stack([l, r], 1) * 32767).clip(-32767, 32767).astype("<i2").tobytes())
    replace_file(part, path)


def build(p: Project, dur: float, if_stale: bool = True) -> tuple[Path | None, Path | None]:
    """work/audio/sfx_accents.wav and sfx_ambience.wav for the mix (None when there is nothing to play)."""
    np = _np()
    st = settings(p)
    out_dir = p.work / "audio"
    acc_f, amb_f, meta_f = out_dir / "sfx_accents.wav", out_dir / "sfx_ambience.wav", out_dir / "sfx_tracks.json"
    if not st["active"]:
        return None, None
    reg = registry(p)
    cues = [c for c in all_cues(p, st, reg) if not c.get("muted") and c["sound"] in reg]
    if not cues:
        return None, None
    key = render_key(p, st, dur, reg)
    meta = read_json(meta_f, {}) or {}
    have = {"acc": acc_f if meta.get("acc") else None, "amb": amb_f if meta.get("amb") else None}
    if if_stale and meta.get("key") == key and all(f is None or f.exists() for f in have.values()):
        return have["acc"], have["amb"]
    n = int(dur * SR) + SR
    tracks = {"acc": [np.zeros(n), np.zeros(n)], "amb": [np.zeros(n), np.zeros(n)]}
    used = {"acc": False, "amb": False}
    for c in cues:
        bed = reg[c["sound"]]["bed"]
        which = "amb" if bed else "acc"
        base = float(st.get("ambience_db" if bed else "accent_db", -20))
        g = 10 ** ((base + float(c.get("gain_db") or 0)) / 20)
        a, b = span(c, reg)
        seed = int(hashlib.sha1(c["id"].encode()).hexdigest()[:6], 16)
        l, r = make(c["sound"], int((b - a) * SR) if bed else None, seed, reg)
        st0 = int(a * SR)
        if st0 < 0:
            l, r, st0 = l[-st0:], r[-st0:], 0
        m = min(len(l), n - st0)
        if m <= 0:
            continue
        tracks[which][0][st0:st0 + m] += l[:m] * g
        tracks[which][1][st0:st0 + m] += r[:m] * g
        used[which] = True
    out_dir.mkdir(parents=True, exist_ok=True)
    if used["acc"]:
        _write(acc_f, *tracks["acc"])
    if used["amb"]:
        _write(amb_f, *tracks["amb"])
    write_json(meta_f, {"key": key, "acc": used["acc"], "amb": used["amb"], "cues": len(cues)})
    return (acc_f if used["acc"] else None), (amb_f if used["amb"] else None)


# ----------------------------------------------------------------------------- the command line
def by_of(a) -> str:
    if a.by == "human" and os.environ.get("VIDCC_OWNER") != "app":
        die("--by human is the app's: the human edits sound effects in the app")
    return a.by


def save(p: Project, d: dict) -> None:
    write_json(p.work / "sfx.json", {"cues": sorted(d["cues"], key=lambda c: c["t"]), "muted": sorted(set(d["muted"]))})
    emit("sfx", cues=len(d["cues"]), muted=len(d["muted"]))


def find(d: dict, cid: str) -> dict:
    c = next((c for c in d["cues"] if c["id"] == cid), None)
    if not c:
        die(f"no cue {cid} (sfx.py . list)")
    return c


def theirs(c: dict, by: str) -> None:
    if by != "human" and (c.get("by") == "human" or c.get("locked")):
        print(f"{c['id']} is the human's (added, changed or locked in the app): it stays.")
        sys.exit(3)


def urllib_path(url: str) -> str:
    from urllib.parse import unquote, urlsplit
    return unquote(urlsplit(url).path)


def catalog() -> list[dict]:
    return [{"name": n, "bed": bed, "what": what} for n, (bed, what, _) in SOUNDS.items()]


def sample(name: str, out: Path) -> None:
    """One made sound alone, as the mix uses it before the channel's level (a bed: SAMPLE_BED seconds)."""
    if name not in SOUNDS:
        die(f"unknown sound: {name}")
    bed = SOUNDS[name][0]
    l, r = make(name, int(SAMPLE_BED * SR) if bed else None, 1)
    out.parent.mkdir(parents=True, exist_ok=True)
    _write(out, l, r)


def main():
    if sys.argv[1:] == ["--catalog"]:
        print(json.dumps(catalog(), ensure_ascii=False))
        return
    if sys.argv[1:2] == ["--sample"] and len(sys.argv) == 4:
        sample(sys.argv[2], Path(sys.argv[3]))
        return
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("sounds")
    sub.add_parser("list")
    sub.add_parser("check")
    sub.add_parser("state")
    sub.add_parser("credits")
    se_ = sub.add_parser("search")
    se_.add_argument("query")
    se_.add_argument("--source", choices=("commons", "freesound", "all"), default="all")
    se_.add_argument("--bed", action="store_true", help="looking for a bed (longer recordings)")
    se_.add_argument("--max-dur", type=float)
    se_.add_argument("--n", type=int, default=10)
    g = sub.add_parser("get")
    g.add_argument("ref")
    g.add_argument("--name", required=True)
    g.add_argument("--what", required=True)
    g.add_argument("--bed", action="store_true")
    r = sub.add_parser("render")
    r.add_argument("--if-stale", action="store_true")
    ad = sub.add_parser("add")
    ad.add_argument("sound")
    ad.add_argument("--at", type=float, required=True)
    ad.add_argument("--dur", type=float)
    ad.add_argument("--gain", type=float, default=0.0)
    ad.add_argument("--note", default="")
    ad.add_argument("--by", choices=("agent", "human"), default="agent")
    se = sub.add_parser("set")
    se.add_argument("cue")
    se.add_argument("--at", type=float)
    se.add_argument("--dur", type=float)
    se.add_argument("--gain", type=float)
    se.add_argument("--sound")
    se.add_argument("--note")
    se.add_argument("--lock", action="store_true")
    se.add_argument("--unlock", action="store_true")
    se.add_argument("--by", choices=("agent", "human"), default="agent")
    for name in ("remove", "mute", "unmute"):
        x = sub.add_parser(name)
        x.add_argument("cue")
        x.add_argument("--by", choices=("agent", "human"), default="agent")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    st = settings(p)

    if a.cmd == "sounds":
        allowed = set(st.get("sounds") or [])
        print("Sound effects are " + ("ON" if st["active"] else "OFF") + " for this project"
              + ("" if st["active"] else " (channel/style/style.json sfx.enabled, work/audio.json \"sfx\")") + ".")
        acc = st.get("accents") or {}
        print("Automatic accents: " + (", ".join(f"{k} → {v}" for k, v in acc.items() if v) or "none")
              + f"; at most {st.get('max_per_minute')} accents a minute; ambience beds " + ("allowed" if st.get("ambience") else "not used") + ".")
        print("Made here:")
        for name, (bed, what, _) in SOUNDS.items():
            if name in allowed and (not bed or st.get("ambience")):
                print(f"  {name:10s} {'bed   ' if bed else 'accent'}  {what}")
        reg = registry(p)
        for kind, title in (("library", "The channel's library:"), ("download", "Fetched for this video:")):
            rows = [(n, i) for n, i in reg.items() if i["kind"] == kind]
            if rows:
                print(title)
                for n, i in rows:
                    flag = "" if usable(n, i, st) is None else "  (not usable: " + usable(n, i, st) + ")"
                    print(f"  {n:10s} {'bed   ' if i['bed'] else 'accent'}  {i['what']}  [{i.get('license') or '?'}]{flag}")
        on = online(st)
        print("From the internet: " + (f"allowed ({', '.join(on['sources'])}; licences {', '.join(on['licenses'])}): "
                                       "sfx.py . search \"<words>\" then sfx.py . get <ref> --name … --what …" if on["enabled"] else "not used by this channel") + ".")
        return
    if a.cmd == "list":
        for c in all_cues(p, st):
            extra = f" dur={c['dur']}" if c.get("dur") else ""
            flags = (" MUTED" if c.get("muted") else "") + (" LOCKED" if c.get("locked") else "")
            print(f"{c['id']:22s} {c['t']:8.2f}s  {c['sound']:10s} {c.get('gain_db', 0):+.1f} dB{extra}  by {c['by']}{flags}  {c.get('note', '')}")
        print(f"sound effects {'on' if st['active'] else 'off'}")
        return
    if a.cmd == "check":
        probs = problems(p, st)
        for hard, text in probs:
            print(("✗ " if hard else "! ") + text)
        n = len([c for c in all_cues(p, st) if not c.get("muted")])
        print(f"{n} cues, sound effects {'on' if st['active'] else 'off'}")
        sys.exit(1 if any(h for h, _ in probs) else 0)
    if a.cmd == "state":
        own = {k: v for k, v in st.items() if k != "active" and not k.startswith("_")}
        reg = registry(p)
        files = [{"name": n, "bed": i["bed"], "what": i["what"], "kind": i["kind"], "license": i.get("license"),
                  "credit": i.get("credit") or "", "title": i.get("title") or "", "page": i.get("page") or "",
                  "source": i.get("source") or ""} for n, i in reg.items() if i["kind"] != "made"]
        print(json.dumps({"active": st["active"], "style": own, "sounds": catalog() + files, "cues": all_cues(p, st, reg),
                          "problems": [{"hard": h, "text": t} for h, t in problems(p, st)]}, ensure_ascii=False))
        return
    if a.cmd == "credits":
        reg = registry(p)
        used = {c["sound"] for c in all_cues(p, st, reg) if not c.get("muted")} if st["active"] else set()
        lines = sorted({reg[n]["credit"] for n in used if n in reg and reg[n].get("credit")})
        print("\n".join(lines) if lines else "(no sound needs a credit)")
        return
    if a.cmd == "search":
        on = online(st)
        if not on["enabled"]:
            die("the channel uses no sounds from the internet (channel/style/style.json sfx.online)")
        sources = on["sources"] if a.source == "all" else [a.source]
        if a.source != "all" and a.source not in on["sources"]:
            die(f"the channel does not use {a.source} (sfx.online.sources: {', '.join(on['sources'])})")
        max_dur = a.max_dur or (None if a.bed else 8)
        shown = 0
        for src in sources:
            try:
                res = sfxlib.search_commons(a.query, a.n) if src == "commons" else sfxlib.search_freesound(a.query, a.n, max_dur)
            except RuntimeError as e:
                print(f"{src}: {e}")
                continue
            for x in res:
                if x["license"] not in on["licenses"]:
                    continue           # unclear, non-commercial or not one the channel accepts: never offered
                if max_dur and x.get("duration") and float(x["duration"]) > max_dur and not a.bed:
                    continue
                shown += 1
                d = f"{float(x['duration']):.1f}s" if x.get("duration") else "?s"
                print(f"{x['ref']}\n    {x['title'][:70]} · {d} · {sfxlib.LICENSE_LABEL.get(x['license'], x['license'])}"
                      f" · {x['author'][:40]}{(' · ' + x['what'][:90]) if x.get('what') else ''}")
        if not shown:
            print("nothing usable found: other words (English works best), --bed for longer recordings, or a made sound")
        return
    if a.cmd == "get":
        on = online(st)
        if not on["enabled"]:
            die("the channel uses no sounds from the internet (channel/style/style.json sfx.online)")
        try:
            x = sfxlib.lookup(a.ref)
        except RuntimeError as e:
            die(str(e))
        if x["source"] not in on["sources"]:
            die(f"the channel does not use {x['source']}")
        if x["license"] not in on["licenses"]:
            die(f"licence {x.get('license_name') or '?'} is not one the channel accepts ({', '.join(on['licenses'])}): not fetched")
        if not x.get("url"):
            die("no downloadable file for this sound")
        hold_lock(p, "sfx", wait=30)
        d = sfxlib.download_dir(p.root)
        d.mkdir(parents=True, exist_ok=True)
        lib = read_json(d / "library.json", None) or {"sounds": []}
        if any(e.get("ref") == a.ref for e in lib["sounds"]):
            e = next(e for e in lib["sounds"] if e.get("ref") == a.ref)
            print(f"already fetched: dl:{e['id']}")
            return
        n = 1
        while any(e["id"] == str(n) for e in lib["sounds"]):
            n += 1
        ext = (os.path.splitext(urllib_path(x["url"]))[1] or ".mp3").lower()[:6]
        f = d / f"dl_{n}{ext}"
        part = f.with_name(f.name + ".part")
        try:
            part.write_bytes(sfxlib.http(x["url"]))
            sfxlib.decode(str(part), 1.0)           # it is audio ffmpeg can read
        except Exception as e:  # noqa: BLE001
            part.unlink(missing_ok=True)
            die(f"could not fetch {a.ref}: {e}")
        replace_file(part, f)
        e = {"id": str(n), "name": a.name, "what": a.what, "bed": bool(a.bed), "file": f.name, "source": x["source"],
             "ref": a.ref, "title": x["title"], "author": x["author"], "license": x["license"],
             "license_name": x.get("license_name", ""), "url": x["url"], "page": x.get("page"), "at": time.time()}
        lib["sounds"].append(e)
        write_json(d / "library.json", lib)
        emit("sfx_fetched", id=f"dl:{n}", source=x["source"], license=x["license"])
        print(f"fetched dl:{n} ({sfxlib.LICENSE_LABEL.get(x['license'])}, {sfxlib.length(str(f)):.1f}s): use it as --sound dl:{n}"
              + (" — needs a credit in the description (sfx.py . credits)" if sfxlib.credit(e) else ""))
        return
    if a.cmd == "render":
        plan = read_json(p.work / "plan.json", None) or die("run plan.py first")
        acc, amb = build(p, float(plan["duration"]), if_stale=a.if_stale)
        print(f"accents: {p.rel(acc) if acc else 'none'}, ambience: {p.rel(amb) if amb else 'none'}")
        return

    by = by_of(a)
    hold_lock(p, "sfx", wait=30)
    d = load(p)
    if a.cmd == "add":
        reg = registry(p)
        if a.sound not in reg:
            die(f"unknown sound {a.sound}; sfx.py . sounds")
        bed = reg[a.sound]["bed"]
        why = usable(a.sound, reg[a.sound], st) if by == "agent" else None
        if why:
            die(why + " (sfx.py . sounds)")
        if bed and not a.dur:
            die(f"{a.sound} is a bed: give --dur (seconds)")
        n = 1
        while any(c["id"] == f"c{n}" for c in d["cues"]):
            n += 1
        c = {"id": f"c{n}", "sound": a.sound, "t": round(a.at, 3), "dur": round(a.dur, 3) if bed else None,
             "gain_db": a.gain, "by": by, "note": a.note}
        d["cues"].append(c)
        save(p, d)
        print(f"added {c['id']}: {a.sound} at {a.at:.2f}s")
    elif a.cmd == "set":
        c = find(d, a.cue)
        theirs(c, by)
        for k, v in (("t", a.at), ("dur", a.dur), ("gain_db", a.gain), ("note", a.note)):
            if v is not None:
                c[k] = round(v, 3) if isinstance(v, float) else v
        if a.sound:
            if a.sound not in registry(p):
                die(f"unknown sound {a.sound}")
            c["sound"] = a.sound
        if a.lock or a.unlock:
            if by != "human":
                die("locking is the human's")
            c["locked"] = bool(a.lock)
        if by == "human":
            c["by"] = "human"
        save(p, d)
        print(f"{c['id']} updated")
    elif a.cmd == "remove":
        c = find(d, a.cue)
        theirs(c, by)
        d["cues"] = [x for x in d["cues"] if x["id"] != a.cue]
        save(p, d)
        print(f"removed {a.cue}")
    else:   # mute / unmute an automatic accent
        if not a.cue.startswith("auto:"):
            die("only automatic accents (auto:…) are muted; remove a placed cue instead")
        if by != "human":
            die("muting the channel's accents is the human's")
        d["muted"] = [m for m in d["muted"] if m != a.cue] + ([a.cue] if a.cmd == "mute" else [])
        save(p, d)
        print(f"{a.cmd}d {a.cue}")


if __name__ == "__main__":
    main()
