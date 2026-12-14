#!/usr/bin/env python3
"""Compose an original background score for the project (procedural, no samples,
so there is nothing to license and nothing for Content ID to match).

  python music.py <project> [--mood somber|tense|hopeful|calm] [--seed N] [--if-stale | --status]

With work/audio.json "source": "library" it builds music.wav from the channel's music library instead
(musiclib.py: one clip per chapter by mood, crossfades, stings at chapter changes); an empty library
means no music.wav and no failure.

Reads   work/plan.json (duration, chapter times), work/audio.json (mood, accents, seed)
Writes  work/audio/music.wav (48 kHz stereo, reverb applied) and work/audio/music.json,
        the settings it was composed from. When those no longer match the current
        audio.json / plan the music is stale: --if-stale composes only then (assemble.py
        and the app's listening preview use it), --status prints the comparison as JSON.
        "seed" in audio.json picks a variation of the same mood (null = the default one).

Sound: a soft felt piano and a warm string pad in the middle register, built to sit
under a voice for 45 minutes without fatigue: nothing below ~70 Hz (no drone, no
booms), no vibrato or chorus wobble, a top end rolled off well below the voice's
presence range, and no random pings. A sparse piano phrase recurs every few chords;
at each chapter card the progression restarts with a short piano motif and a gentle
string swell. "somber" ends on a major chord under the last chapter.
That is the "chamber" palette; the channel may pick "bright" or "ambient" instead (channel/style/style.json
"music.palette").
Memory use is constant: events are rendered into a rolling buffer.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import time
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import musiclib  # noqa: E402
from vidcc.common import (audio_config, channel_style, ffmpeg_bin, hold_lock, project_from_argv, read_json,  # noqa: E402
                          replace_file, update_stage, write_json)

SR = 32000
WINDOW = 30.0
TAIL = 24.0          # longest event (an ambient pad: two calm chords + release), seconds

# Chords are mid-register triads (MIDI); "bass" is a soft octave note, never below MIDI 38 (73 Hz).
# Phrases: (beat offset in seconds, MIDI note, velocity).
MOODS = {
    "somber": {   # D minor
        "prog": [("Dm", 50), ("Bb", 46), ("F", 41 + 12), ("C", 48), ("Dm", 50), ("Bb", 46), ("Gm", 43), ("A", 45),
                 ("Dm", 50), ("F", 53), ("C", 48), ("Bb", 46), ("Gm", 43), ("Dm", 50), ("Am", 45), ("A", 45)],
        "ending": [("Gm", 43), ("Bb", 46), ("A", 45), ("D", 50)],
        "phrases": [[(0, 69, .30), (1.5, 67, .22), (3, 65, .26), (4.5, 64, .20)],
                    [(0, 65, .28), (2, 69, .24), (3.5, 72, .30), (5, 70, .20)],
                    [(0, 74, .26), (1.5, 72, .20), (3, 69, .24), (6, 67, .20), (8, 69, .26)],
                    [(0, 62, .26), (2, 65, .22), (4, 64, .20), (6, 62, .24)]],
        "motif": [(0, 62, .30), (0.9, 69, .26), (1.8, 74, .24)],
        "chord_len": 6.0, "strings": 0.010, "piano": 0.11, "phrase_every": 4,
    },
    "tense": {    # C minor, lower, repeated low piano notes instead of a melody
        "prog": [("Cm", 48), ("Ab", 44), ("Fm", 41 + 12), ("G", 43), ("Cm", 48), ("Ab", 44), ("Bb", 46), ("G", 43)],
        "ending": [("Ab", 44), ("G", 43), ("Cm", 48)],
        "phrases": [[(0, 60, .22), (1, 60, .16), (2, 60, .2), (3, 63, .18), (4, 62, .2)],
                    [(0, 55, .22), (1.5, 56, .2), (3, 55, .18), (4.5, 51, .2)]],
        "motif": [(0, 48, .3), (0.7, 55, .26), (1.4, 60, .24)],
        "chord_len": 5.0, "strings": 0.011, "piano": 0.10, "phrase_every": 2,
    },
    "hopeful": {  # F major
        "prog": [("F", 53), ("C", 48), ("Dm", 50), ("Bb", 46), ("F", 53), ("C", 48), ("Bb", 46), ("C", 48)],
        "ending": [("Bb", 46), ("C", 48), ("F", 53)],
        "phrases": [[(0, 72, .28), (1.5, 74, .24), (3, 77, .28), (5, 76, .22)],
                    [(0, 69, .26), (1.5, 72, .24), (3, 70, .22), (4.5, 69, .24)]],
        "motif": [(0, 65, .3), (0.8, 69, .26), (1.6, 72, .26)],
        "chord_len": 6.0, "strings": 0.009, "piano": 0.12, "phrase_every": 3,
    },
    "calm": {     # A minor, very sparse
        "prog": [("Am", 45), ("F", 53), ("C", 48), ("G", 43)],
        "ending": [("F", 53), ("Am", 45)],
        "phrases": [[(0, 69, .22), (3, 72, .2), (6, 71, .18)]],
        "motif": [(0, 57, .24), (1.2, 64, .2)],
        "chord_len": 8.0, "strings": 0.008, "piano": 0.09, "phrase_every": 4,
    },
}
TRIADS = {"Dm": [62, 65, 69], "D": [62, 66, 69], "Bb": [58, 62, 65], "F": [60, 65, 69], "C": [60, 64, 67],
          "Gm": [58, 62, 67], "A": [61, 64, 69], "Am": [60, 64, 69], "Cm": [60, 63, 67], "Ab": [60, 63, 68],
          "Fm": [60, 65, 68], "G": [59, 62, 67]}


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def filt(x, hi=None, lo=None, order=2):
    """Butterworth-like magnitude response applied in the frequency domain (zero phase)."""
    import numpy as np
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-9
    H = np.ones_like(f)
    if hi:
        H /= np.sqrt(1 + (f / hi) ** (2 * order))
    if lo:
        H /= np.sqrt(1 + (lo / f) ** (2 * order))
    return np.fft.irfft(X * H, len(x))


_cache: dict = {}


def string_voice(m, n):
    """Warm, band-limited sawtooth ensemble for one note (3 voices, ~0.3 Hz beating), cached."""
    import numpy as np
    key = ("s", m, n)
    if key not in _cache:
        rng = np.random.default_rng(m)
        t = np.arange(n) / SR
        L, R = np.zeros(n), np.zeros(n)
        for d, pan in ((-0.0012, 0.35), (0.0, 0.5), (0.0011, 0.65)):
            sig = np.zeros(n)
            for h in range(1, 24):
                fh = hz(m) * (1 + d) * h
                if fh > 5000:
                    break
                sig += np.sin(2 * np.pi * fh * t + rng.uniform(0, 6.28)) / h ** 1.15
            L += sig * (1 - pan)
            R += sig * pan
        _cache[key] = (filt(L, hi=1600), filt(R, hi=1600))
    return _cache[key]


def piano_note(m, vel, n):
    """Felt piano: inharmonic partials, two-stage decay, soft hammer, top end tied to velocity."""
    import numpy as np
    vq = round(vel * 20) / 20
    key = ("p", m, vq, n)
    if key not in _cache:
        rng = np.random.default_rng(m * 7 + int(vq * 100))
        t = np.arange(n) / SR
        f, B = hz(m), 0.00035
        sig = np.zeros(n)
        for k in range(1, 14):
            fk = f * k * np.sqrt(1 + B * k * k)
            if fk > 6000:
                break
            dec = 0.55 + 0.32 * k + f / 900
            sig += ((1.2 if k == 1 else 1.0) / k ** 1.6 * np.sin(2 * np.pi * fk * t + rng.uniform(0, 6.28))
                    * (0.75 * np.exp(-t * dec) + 0.25 * np.exp(-t * dec * 0.25)))
        sig *= np.minimum(1, t / 0.004) * np.clip((n / SR - t) / 0.4, 0, 1)
        _cache[key] = filt(sig, hi=1800 + 2500 * vq, order=1)
    return _cache[key]


# ----------------------------------------------------------------------------- palettes (1.9)
# The channel picks the palette (channel/style/style.json "music.palette"): "chamber" is the felt piano and strings
# every video had before; "bright" is a lighter, quicker score for lively channels: a marimba-like mallet arpeggio,
# a plucked bass on the beat, a thin pad and a soft shaker, on the same progressions; "ambient" is a slow, dark
# pad with no pulse and only a lone soft piano note now and then (mystery, science, sleep, modern documentaries).
PALETTES = ("chamber", "bright", "ambient")
BRIGHT_BEAT = {"hopeful": 0.5, "calm": 0.7, "tense": 0.42, "somber": 0.62}   # seconds per beat


def mallet_note(m, vel, n):
    """Marimba-like: a fundamental and its 4th partial, quick decay, soft attack. Cached."""
    import numpy as np
    vq = round(vel * 20) / 20
    key = ("m", m, vq, n)
    if key not in _cache:
        t = np.arange(n) / SR
        f = hz(m)
        sig = (np.sin(2 * np.pi * f * t) * np.exp(-t * 3.2) + 0.28 * np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-t * 11)
               + 0.05 * np.sin(2 * np.pi * f * 9.2 * t) * np.exp(-t * 24))
        sig *= np.minimum(1, t / 0.003) * vq
        _cache[key] = filt(sig, hi=4500, order=1)
    return _cache[key]


def pluck_note(m, n):
    """A soft plucked bass: decaying fundamental + octave."""
    import numpy as np
    key = ("b", m, n)
    if key not in _cache:
        t = np.arange(n) / SR
        f = hz(m)
        sig = (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) * np.exp(-t * 4)) * np.exp(-t * 2.2)
        _cache[key] = sig * np.minimum(1, t / 0.006) * 0.09
    return _cache[key]


def shaker(n, seed):
    import numpy as np
    key = ("sh", seed % 4, n)
    if key not in _cache:
        rng = np.random.default_rng(seed % 4)
        t = np.arange(n) / SR
        _cache[key] = filt(rng.normal(0, 1, n), hi=7000, lo=3500) * np.exp(-t * 45) * np.minimum(1, t / 0.01) * 0.012
    return _cache[key]


ARP = [0, 1, 2, 1, 3, 1, 2, 1]      # triad positions per eighth note; 3 = the root an octave up


def schedule_bright(mood, dur, chapters, accents, rng):
    """The "bright" palette: two bars per chord, a mallet arpeggio in eighths, bass on beats 1 and 3, shaker on the
    off-beats, a thin pad. Chapters restart the progression with a rising mallet motif."""
    m = MOODS[mood]
    beat = BRIGHT_BEAT[mood]
    L = beat * 8                                  # two bars of 4/4 per chord
    events = []
    ending_start = dur - len(m["ending"]) * L - 6
    marks = sorted(c for c in chapters if 0 < c < ending_start - L) if accents else []
    t, i = 0.0, 0
    while t < dur - 2:
        if marks and t >= marks[0] - L / 2:
            t, i = max(t, marks.pop(0)), 0
            for dt, note, v in m["motif"]:
                events.append((t + dt * 0.6, "mallet", {"m": note + 12, "v": v + 0.1, "pan": 0.6}))
            events.append((t, "swell", {}))
            while marks and marks[0] < t + L:
                marks.pop(0)
        if t >= ending_start:
            name, root = m["ending"][min(int((t - ending_start) // L), len(m["ending"]) - 1)]
        else:
            name, root = m["prog"][i % len(m["prog"])]
        notes = TRIADS[name]
        tones = [notes[0], notes[1], notes[2], notes[0] + 12]
        quiet = t >= ending_start
        events.append((t, "strings", {"notes": notes, "len": L, "g": m["strings"] * 0.45}))
        for b in range(8):                        # beats in two bars
            bt = t + b * beat
            if b % 2 == 0:
                events.append((bt, "pluck", {"m": max(40, root)}))
            if not quiet:
                events.append((bt + beat / 2, "shaker", {"seed": i * 8 + b}))
            for e in range(2):                    # eighths
                k = (b * 2 + e) % len(ARP)
                v = (0.16 if e == 0 else 0.11) + 0.03 * float(rng.random())
                events.append((bt + e * beat / 2, "mallet", {"m": tones[ARP[k]] + 12, "v": v * (0.6 if quiet else 1),
                                                             "pan": 0.35 + 0.3 * (k % 3) / 2}))
        t += L
        i += 1
    events.sort(key=lambda e: e[0])
    return events


def schedule_ambient(mood, dur, chapters, accents, rng):
    """The "ambient" palette: each chord held twice as long under a slow-swelling string pad (no piano chord, no
    pulse), a soft bass an octave down, and a lone piano note high above every other chord. Chapters restart the
    progression with the mood's motif played slowly and quietly."""
    m = MOODS[mood]
    L = m["chord_len"] * 2
    events = []
    ending_start = dur - len(m["ending"]) * L - 8
    marks = sorted(c for c in chapters if 0 < c < ending_start - L) if accents else []
    t, i = 0.0, 0
    while t < dur - 2:
        if marks and t >= marks[0] - L / 2:
            t, i = max(t, marks.pop(0)), 0
            for dt, note, v in m["motif"]:
                events.append((t + dt * 1.6, "piano", {"m": note, "v": v * 0.7, "pan": 0.5}))
            events.append((t, "swell", {}))
            while marks and marks[0] < t + L:
                marks.pop(0)
        if t >= ending_start:
            name, root = m["ending"][min(int((t - ending_start) // L), len(m["ending"]) - 1)]
        else:
            name, root = m["prog"][i % len(m["prog"])]
        notes = TRIADS[name]
        events.append((t, "pad", {"notes": [notes[0] - 12] + notes, "len": L, "g": m["strings"] * 1.1}))
        events.append((t, "bass", {"m": max(38, root), "len": L}))
        if i % 2 == 1 and t < ending_start:
            note = notes[int(rng.integers(0, 3))] + 12
            events.append((t + L * (0.3 + 0.3 * float(rng.random())), "piano",
                           {"m": note, "v": 0.08 + 0.03 * float(rng.random()), "pan": 0.3 + 0.4 * float(rng.random())}))
        t += L
        i += 1
    events.sort(key=lambda e: e[0])
    return events


def schedule(mood, dur, chapters, accents, rng, palette="chamber"):
    """Events: (start s, kind, params). Chapters restart the progression (with a motif)."""
    if palette == "bright":
        return schedule_bright(mood, dur, chapters, accents, rng)
    if palette == "ambient":
        return schedule_ambient(mood, dur, chapters, accents, rng)
    m = MOODS[mood]
    L = m["chord_len"]
    events = []
    ending_start = dur - len(m["ending"]) * L - 8
    marks = sorted(c for c in chapters if 0 < c < ending_start - L) if accents else []
    t, i, k = 0.0, 0, 0
    while t < dur - 2:
        if marks and t >= marks[0] - L / 2:      # snap the next chord to the chapter card
            t, i = max(t, marks.pop(0)), 0
            for dt, note, v in m["motif"]:
                events.append((t + dt, "piano", {"m": note, "v": v, "pan": 0.55}))
            events.append((t, "swell", {}))
            while marks and marks[0] < t + L:
                marks.pop(0)
        if t >= ending_start:
            name, root = m["ending"][min(int((t - ending_start) // L), len(m["ending"]) - 1)]
        else:
            name, root = m["prog"][i % len(m["prog"])]
        notes = TRIADS[name]
        louder = 1.25 if (i // 8) % 2 else 1.0                  # sections breathe a little
        events.append((t, "strings", {"notes": notes, "len": L, "g": m["strings"] * louder}))
        events.append((t, "bass", {"m": max(38, root), "len": L}))
        for j, note in enumerate([notes[0] - 12, notes[1], notes[2]]):
            events.append((t + 0.05 + j * 0.9, "piano",
                           {"m": note, "v": m["piano"] + 0.02 * float(rng.random()), "pan": 0.4 + 0.1 * j}))
        if i % m["phrase_every"] == m["phrase_every"] // 2 and t < ending_start:
            for dt, note, v in m["phrases"][k % len(m["phrases"])]:
                events.append((t + dt, "piano", {"m": note, "v": v, "pan": 0.55}))
            k += 1
        t += L
        i += 1
    events.sort(key=lambda e: e[0])
    return events


def render(kind, p):
    """Return (left, right) arrays for one event."""
    import numpy as np
    if kind == "strings":
        ln = p["len"] + 3.5
        n = int(ln * SR)
        t = np.arange(n) / SR
        env = np.clip(t / 2.5, 0, 1) ** 1.5 * np.clip((ln - t) / 3.5, 0, 1) * p["g"]
        L, R = np.zeros(n), np.zeros(n)
        for m in p["notes"]:
            sl, sr = string_voice(m, n)
            L += sl
            R += sr
        return L * env, R * env
    if kind == "pad":                                       # the ambient palette's strings: slower in and out
        ln = p["len"] + 6.0
        n = int(ln * SR)
        t = np.arange(n) / SR
        env = np.clip(t / 5.0, 0, 1) ** 2 * np.clip((ln - t) / 6.0, 0, 1) * p["g"]
        L, R = np.zeros(n), np.zeros(n)
        for m in p["notes"]:
            sl, sr = string_voice(m, n)
            L += sl
            R += sr
        return filt(L, hi=1100, order=1) * env, filt(R, hi=1100, order=1) * env
    if kind == "bass":
        ln = p["len"] + 2.0
        n = int(ln * SR)
        t = np.arange(n) / SR
        f = hz(p["m"])
        sig = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)) * np.clip(t / 1.5, 0, 1) \
            * np.clip((ln - t) / 2.0, 0, 1) * 0.05
        return sig, sig
    if kind == "piano":
        sig = piano_note(p["m"], p["v"], int(6.5 * SR)) * 0.9
        return sig * (1 - p["pan"]), sig * p["pan"]
    if kind == "mallet":
        sig = mallet_note(p["m"], p["v"], int(2.0 * SR))
        return sig * (1 - p["pan"]), sig * p["pan"]
    if kind == "pluck":
        sig = pluck_note(p["m"], int(1.6 * SR))
        return sig, sig
    if kind == "shaker":
        sig = shaker(int(0.15 * SR), p["seed"])
        return sig * 0.6, sig * 0.4
    raise ValueError(kind)


MUSIC_V = 2            # bump when the composition changes: older music.wav files become stale
DEFAULT_SEED = 1905


def wanted(p, mood: str | None = None, seed: int | None = None) -> dict:
    """The settings the music must be composed from now (current audio.json + plan)."""
    plan = read_json(p.work / "plan.json")
    if not plan:
        sys.exit("run plan.py first (music follows the chapter timing)")
    cfg = audio_config(p)
    mood = mood or cfg["mood"]
    if mood not in MOODS:
        sys.exit(f"unknown mood {mood}; choose from {', '.join(MOODS)}")
    palette = str((channel_style(p.root).get("music") or {}).get("palette") or "chamber")
    if palette not in PALETTES:
        sys.exit(f"unknown music palette {palette} in channel/style/style.json; one of {', '.join(PALETTES)}")
    extra = {} if palette == "chamber" else {"palette": palette}   # chamber: the music.json files from before stay fresh
    return {**extra, "v": MUSIC_V, "mood": mood,
            "seed": int(seed if seed is not None else (cfg.get("seed") if cfg.get("seed") is not None else DEFAULT_SEED)),
            "duration": round(float(plan["duration"]), 3),
            "chapters": [round(s["s"], 3) for s in plan["shots"] if s["kind"] == "chapter"],
            "accents": bool(cfg.get("chapter_accents", mood != "calm"))}


def status(p, want: dict) -> dict:
    """Does work/audio/music.wav match `want`? `changed` names what differs."""
    have = read_json(p.work / "audio" / "music.json", None) if (p.work / "audio" / "music.wav").exists() else None
    extra = {"library": len(musiclib.clips(p))} if "library" not in want else {}
    if want.get("source") == "library" and not want["library"]:   # nothing to build: no music, nothing stale
        return {"exists": False, "fresh": True, "changed": [], "have": None, "want": want, **extra}
    if not have:
        return {"exists": (p.work / "audio" / "music.wav").exists(), "fresh": False, "changed": ["missing"], "have": None, "want": want, **extra}
    keys = ("source", "v", "duration", "chapters", "cues", "stings", "clips", "settings") if want.get("source") == "library" \
        else ("source", "v", "palette", "mood", "seed", "accents", "duration", "chapters")
    changed = [k for k in keys if have.get(k) != want.get(k)]
    return {"exists": True, "fresh": not changed, "changed": changed, "have": have, "want": want, **extra}


def library_main(p, a, plan: dict) -> None:
    """source "library": the channel's clips, by chapter (musiclib.py)."""
    want = musiclib.wanted(p, plan)
    if a.status:
        print(json.dumps(status(p, want), ensure_ascii=False))
        return
    out_dir = p.work / "audio"
    if not want["library"]:
        (out_dir / "music.wav").unlink(missing_ok=True)
        print("the channel's music library is empty (channel/music/): no background music")
        return
    if a.if_stale and status(p, want)["fresh"]:
        print("work/audio/music.wav up to date (music library)")
        return
    in_assemble = "render:" in os.environ.get("VIDCC_HELD_LOCKS", "")
    stage = update_stage if in_assemble else (lambda *_a, **_k: None)
    hold_lock(p, "render", wait=0)
    out_dir.mkdir(parents=True, exist_ok=True)
    stage(p, "deliver", message="Mixing the music library")
    part = out_dir / "music.part.wav"
    musiclib.render(p, want, part, lambda f: stage(p, "deliver", progress=0.5 * f))
    replace_file(part, out_dir / "music.wav")
    write_json(out_dir / "music.json", {**want, "composedAt": time.time()})
    print(f"work/audio/music.wav  music library: " + ", ".join(f"{c['clip'] or '-'}" for c in want["cues"])
          + (f"; stings {len(want['stings'])}" if want["stings"] else ""))


def main():
    import numpy as np
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--mood")
    ap.add_argument("--seed", type=int)
    ap.add_argument("--if-stale", action="store_true", help="compose only if music.wav does not match the settings")
    ap.add_argument("--status", action="store_true", help="print whether music.wav matches the settings (JSON)")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if audio_config(p)["source"] == "library":
        plan = read_json(p.work / "plan.json")
        if not plan:
            sys.exit("run plan.py first (music follows the chapter timing)")
        return library_main(p, a, plan)
    want = wanted(p, a.mood, a.seed)
    if a.status:
        print(json.dumps(status(p, want), ensure_ascii=False))
        return
    if a.if_stale and status(p, want)["fresh"]:
        print(f"work/audio/music.wav up to date (mood={want['mood']}, seed={want['seed']})")
        return
    # Part of a delivery only when assemble.py runs us (it holds the render lock for us);
    # composing for a listening preview or a variation must not move the stage board.
    in_assemble = "render:" in os.environ.get("VIDCC_HELD_LOCKS", "")
    stage = update_stage if in_assemble else (lambda *_a, **_k: None)
    hold_lock(p, "render", wait=0)
    mood, dur, chapters, accents = want["mood"], want["duration"], want["chapters"], want["accents"]
    palette = want.get("palette", "chamber")
    events = schedule(mood, dur, chapters, accents, np.random.default_rng(want["seed"]), palette)
    swells = [t for t, k, _ in events if k == "swell"]
    events = [e for e in events if e[1] != "swell"]
    out_dir = p.work / "audio"
    out_dir.mkdir(parents=True, exist_ok=True)
    dry = out_dir / "music_dry.wav"
    stage(p, "deliver", message=f"Composing background music ({mood})")
    w = wave.open(str(dry), "wb")
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    n_total = int(dur * SR)
    win, tail = int(WINDOW * SR), int(TAIL * SR)
    buf = np.zeros((2, win + tail))
    ei = 0
    # fixed (chamber peaks reach ~2.0): same for every window, no clipping; the palettes' levels matched by RMS
    scale = 0.35 * {"bright": 4.0, "ambient": 2.5}.get(palette, 1.0)
    for w0 in range(0, n_total, win):
        w1 = min(n_total, w0 + win)
        while ei < len(events) and events[ei][0] * SR < w1:
            st, kind, prm = events[ei]
            ei += 1
            off = int(st * SR) - w0
            if off < 0 or off >= win + tail:
                continue
            l, r = render(kind, prm)
            n = min(len(l), buf.shape[1] - off)
            buf[0, off:off + n] += l[:n]
            buf[1, off:off + n] += r[:n]
        n = w1 - w0
        tt = np.arange(w0, w1) / SR
        gain = np.minimum(1, tt / 4.0) * np.clip((dur - tt) / 8.0, 0, 1)
        for c in swells:                                     # gentle lift at chapter cards
            if c - 6 < tt[-1] and c + 10 > tt[0]:
                gain *= 1 + 0.25 * np.exp(-((tt - (c + 2.5)) / 3.0) ** 2)
        out = buf[:, :n] * gain * scale
        w.writeframes((out.T * 32000).clip(-32767, 32767).astype("<i2").tobytes())
        buf = np.concatenate([buf[:, n:], np.zeros((2, n))], axis=1)
        stage(p, "deliver", progress=0.5 * w1 / n_total)
    w.close()

    # Reverb with a synthetic hall impulse response; keep the band clear of rumble and hiss.
    ir = out_dir / "ir2.wav"
    if not ir.exists():
        rng2 = np.random.default_rng(7)
        n = int(2.8 * SR)
        t = np.arange(n) / SR
        resp = np.stack([filt(rng2.normal(0, 1, n), hi=3500, order=1) * np.exp(-t * 2.6) for _ in range(2)], 1)
        resp[: int(0.015 * SR)] = 0
        wi = wave.open(str(ir), "wb")
        wi.setnchannels(2)
        wi.setsampwidth(2)
        wi.setframerate(SR)
        wi.writeframes((resp / np.abs(resp).max() * 32000).astype("<i2").tobytes())
        wi.close()
    out = out_dir / "music.wav"
    part = out_dir / "music.part.wav"   # replaced at once: a listening preview never reads half a file
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(dry), "-i", str(ir), "-filter_complex",
                    "[0:a][1:a]afir=dry=7:wet=3[r];[r]highpass=f=70:poles=2,lowpass=f=6000,"
                    "volume=9dB,alimiter=limit=0.9:level=false,aresample=48000",
                    "-c:a", "pcm_s16le", str(part)], check=True)
    replace_file(part, out)
    write_json(out_dir / "music.json", {**want, "composedAt": time.time()})
    dry.unlink(missing_ok=True)
    print(f"{p.rel(out)}  palette={palette} mood={mood} seed={want['seed']} duration={dur:.1f}s chapters={len(chapters)} accents={accents}")


if __name__ == "__main__":
    main()
