#!/usr/bin/env python3
"""Compose an original background score for the project (procedural, no samples,
so there is nothing to license and nothing for Content ID to match).

  python music.py <project> [--mood somber|tense|hopeful|calm] [--seed N]

Reads   work/plan.json (duration, chapter times), work/audio.json (mood, accents)
Writes  work/audio/music.wav (48 kHz stereo, reverb applied)

The score follows the video: a soft low hit and a swell at every chapter card,
a slow fade-in, and for "somber" a closing major chord under the last chapter.
Memory use is constant: the score is rendered in 30-second windows.
"""
from __future__ import annotations

import argparse
import math
import subprocess
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import audio_config, ffmpeg_bin, project_from_argv, read_json, update_stage  # noqa: E402

SR = 32000
WINDOW = 30.0

# Chord voicings as MIDI notes; root first (also used for the sub drone).
MOODS = {
    "somber": {   # D minor, slow, sparse pentatonic bells
        "prog": [[50, 57, 62, 65], [46, 53, 58, 62], [41, 53, 57, 60], [48, 55, 60, 64],
                 [43, 55, 58, 62], [46, 53, 58, 65], [50, 57, 62, 65], [45, 52, 57, 61]],
        "ending": [[43, 55, 58, 62], [46, 53, 58, 62], [45, 52, 57, 61], [50, 57, 62, 66]],
        "bells": [62, 65, 67, 69, 72, 74, 77, 79, 81], "bell_gaps": [3, 4, 4, 6, 8], "bell_gain": 0.022,
        "chord_len": 8.0, "pulse": 0.0, "brightness": 1.6,
    },
    "tense": {    # C minor, darker, low pulse, few bells
        "prog": [[48, 55, 60, 63], [44, 51, 56, 60], [46, 53, 58, 62], [43, 50, 55, 59],
                 [48, 55, 60, 63], [41, 48, 56, 60], [43, 50, 55, 62], [43, 50, 55, 59]],
        "ending": [[44, 51, 56, 60], [43, 50, 55, 59], [48, 55, 60, 63]],
        "bells": [60, 63, 65, 67, 70, 72], "bell_gaps": [6, 8, 10, 12], "bell_gain": 0.014,
        "chord_len": 6.0, "pulse": 0.06, "brightness": 1.9,
    },
    "hopeful": {  # F major / D minor, brighter bells
        "prog": [[41, 53, 57, 60], [48, 55, 60, 64], [50, 57, 62, 65], [46, 53, 58, 62],
                 [41, 53, 57, 60], [48, 55, 60, 67], [46, 53, 58, 65], [48, 55, 60, 64]],
        "ending": [[46, 53, 58, 62], [48, 55, 60, 64], [41, 53, 57, 60]],
        "bells": [65, 67, 69, 72, 74, 77, 79, 81, 84], "bell_gaps": [2, 3, 3, 4, 6], "bell_gain": 0.02,
        "chord_len": 8.0, "pulse": 0.0, "brightness": 1.4,
    },
    "calm": {     # A minor add9, very soft, no accents by default
        "prog": [[45, 52, 59, 60], [41, 52, 57, 60], [48, 55, 59, 64], [43, 55, 59, 62]],
        "ending": [[41, 52, 57, 60], [45, 52, 59, 60]],
        "bells": [64, 67, 69, 71, 72, 76], "bell_gaps": [5, 7, 9, 12], "bell_gain": 0.012,
        "chord_len": 10.0, "pulse": 0.0, "brightness": 1.8,
    },
}
XF = 3.0


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def schedule(mood, dur, chapters, rng):
    """Return lists of events: (start, length, kind, params)."""
    import numpy as np
    m = MOODS[mood]
    L = m["chord_len"]
    events = []
    ending_start = dur - len(m["ending"]) * L - 20
    t, i = 0.0, 0
    while t < dur:
        if t >= ending_start and (not chapters or t >= chapters[-1]):
            k = min(int((t - ending_start) // L), len(m["ending"]) - 1)
            notes = m["ending"][k]
        else:
            notes = m["prog"][i % len(m["prog"])]
        events.append((t, L + XF, "chord", {"notes": notes, "seed": int(rng.integers(1 << 30))}))
        if m["pulse"]:
            for b in np.arange(0, L, 1.5):
                events.append((t + b, 1.2, "pulse", {"f": hz(notes[0] - 12)}))
        t += L
        i += 1
    pos, t = len(m["bells"]) // 2, 6.0
    while t < dur - 6:
        pos = int(np.clip(pos + rng.choice([-2, -1, -1, 0, 1, 1, 2]), 0, len(m["bells"]) - 1))
        events.append((t, 4.5, "bell", {"f": hz(m["bells"][pos]), "pan": float(rng.uniform(0.25, 0.75)),
                                         "g": m["bell_gain"] * float(rng.uniform(0.7, 1.0))}))
        t += float(rng.choice(m["bell_gaps"]))
    return events


def render_event(kind, p, tt, brightness):
    """tt: time since event start (numpy array). Returns (left, right)."""
    import numpy as np
    if kind == "chord":
        rng = np.random.default_rng(p["seed"])
        length = tt[-1] if len(tt) else 0
        env_lin = np.minimum(1, tt / XF)
        env = 0.5 - 0.5 * np.cos(np.pi * np.clip(env_lin, 0, 1))
        left = np.zeros_like(tt)
        right = np.zeros_like(tt)
        notes = p["notes"]
        for vi, mnote in enumerate(notes):
            pan = 0.3 + 0.4 * vi / max(1, len(notes) - 1)
            f = hz(mnote)
            sig = np.zeros_like(tt)
            for det in (-0.004, 0.0035):
                for h in range(1, 7):
                    ph = rng.uniform(0, 6.28)
                    lfo = 1 + 0.15 * np.sin(2 * np.pi * (0.05 + 0.013 * h) * tt + h)
                    sig += (1.0 / h ** brightness) * lfo * np.sin(2 * np.pi * f * (1 + det) * h * tt + ph)
            g = 0.05 if vi == 0 else 0.032
            left += sig * g * (1 - pan)
            right += sig * g * pan
        sub = 0.05 * np.sin(2 * np.pi * hz(notes[0] - 12) * tt)
        return (left + sub) * env, (right + sub) * env
    if kind == "bell":
        f = p["f"]
        b = (np.sin(2 * np.pi * f * tt) * np.exp(-tt * 1.2)
             + 0.35 * np.sin(2 * np.pi * f * 2.76 * tt) * np.exp(-tt * 2.6)
             + 0.15 * np.sin(2 * np.pi * f * 5.4 * tt) * np.exp(-tt * 4.5)) * np.minimum(1, tt / 0.01) * p["g"]
        return b * (1 - p["pan"]), b * p["pan"]
    if kind == "pulse":
        b = p.get("g", 0.08) * np.sin(2 * np.pi * p["f"] * tt) * np.exp(-tt * 3.5) * np.minimum(1, tt / 0.02)
        return b, b
    if kind == "hit":
        rng = np.random.default_rng(int(p["t"] * 1000))
        boom = 0.22 * np.sin(2 * np.pi * 49 * tt * (1 - 0.08 * tt)) * np.exp(-tt * 1.6)
        noise = rng.normal(0, 1, len(tt)) * np.exp(-tt * 9) * 0.015
        h = (boom + noise) * np.minimum(1, tt / 0.005)
        return h, h
    raise ValueError(kind)


def chord_release(tt, length):
    import numpy as np
    x = np.clip((length - tt) / XF, 0, 1)
    return 0.5 - 0.5 * np.cos(np.pi * x)


def main():
    import numpy as np
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--mood")
    ap.add_argument("--seed", type=int, default=1905)
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    plan = read_json(p.work / "plan.json")
    if not plan:
        sys.exit("run plan.py first (music follows the chapter timing)")
    cfg = audio_config(p)
    mood = a.mood or cfg["mood"]
    if mood not in MOODS:
        sys.exit(f"unknown mood {mood}; choose from {', '.join(MOODS)}")
    dur = float(plan["duration"])
    chapters = [s["s"] for s in plan["shots"] if s["kind"] == "chapter"]
    accents = cfg.get("chapter_accents", mood != "calm")
    rng = np.random.default_rng(a.seed)
    events = schedule(mood, dur, chapters, rng)
    if accents:
        events += [(c, 5.0, "hit", {"t": c}) for c in chapters]
    events.sort(key=lambda e: e[0])
    brightness = MOODS[mood]["brightness"]
    out_dir = p.work / "audio"
    out_dir.mkdir(parents=True, exist_ok=True)
    dry = out_dir / "music_dry.wav"
    update_stage(p, "deliver", message=f"Composing background music ({mood})")
    w = wave.open(str(dry), "wb")
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    n_total = int(dur * SR)
    win = int(WINDOW * SR)
    ei = 0
    active: list = []
    for w0 in range(0, n_total, win):
        w1 = min(n_total, w0 + win)
        t0, t1 = w0 / SR, w1 / SR
        while ei < len(events) and events[ei][0] < t1:
            active.append(events[ei])
            ei += 1
        active = [e for e in active if e[0] + e[1] > t0]
        L = np.zeros(w1 - w0)
        R = np.zeros(w1 - w0)
        for st, ln, kind, prm in active:
            a0 = max(w0, int(st * SR))
            a1 = min(w1, int((st + ln) * SR))
            if a1 <= a0:
                continue
            tt = (np.arange(a0, a1) / SR) - st
            l, r = render_event(kind, prm, tt, brightness)
            if kind == "chord":
                rel = chord_release(tt, ln)
                l, r = l * rel, r * rel
            L[a0 - w0:a1 - w0] += l
            R[a0 - w0:a1 - w0] += r
        tt = np.arange(w0, w1) / SR
        gain = np.ones_like(tt)
        if accents:
            for c in chapters:
                if c - 10 < t1 and c + 12 > t0:
                    gain += 1.6 * np.exp(-((tt - (c + 2.0)) / 3.0) ** 2)
        gain *= np.minimum(1, tt / 4.0) * np.clip((dur - tt) / 12.0, 0, 1)
        L, R = np.tanh(L * gain * 3.0) / 3.0 * 2.6, np.tanh(R * gain * 3.0) / 3.0 * 2.6
        w.writeframes((np.stack([L, R], 1) * 32000).clip(-32767, 32767).astype("<i2").tobytes())
        update_stage(p, "deliver", progress=0.5 * w1 / n_total)
    w.close()

    # Reverb with a synthetic hall impulse response, then band-limit.
    ir = out_dir / "ir.wav"
    if not ir.exists():
        rng2 = np.random.default_rng(7)
        n = int(3.2 * SR)
        t = np.arange(n) / SR
        resp = np.stack([rng2.normal(0, 1, n) * np.exp(-t * 2.2) for _ in range(2)], 1)
        resp[: int(0.02 * SR)] = 0
        wi = wave.open(str(ir), "wb")
        wi.setnchannels(2)
        wi.setsampwidth(2)
        wi.setframerate(SR)
        wi.writeframes((resp / np.abs(resp).max() * 32000).astype("<i2").tobytes())
        wi.close()
    out = out_dir / "music.wav"
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(dry), "-i", str(ir), "-filter_complex",
                    "[0:a][1:a]afir=dry=6:wet=4[r];[r]lowpass=f=7000,highpass=f=35,aresample=48000",
                    "-c:a", "pcm_s16le", str(out)], check=True)
    dry.unlink(missing_ok=True)
    print(f"{p.rel(out)}  mood={mood} duration={dur:.1f}s chapters={len(chapters)} accents={accents}")


if __name__ == "__main__":
    main()
