#!/usr/bin/env python3
"""Render the shot list into video segments (Ken Burns, crossfades, title cards,
name labels, burned-in subtitles). Only segments whose content changed are
re-rendered, so editing a few shots costs seconds, not the whole video.

  python render.py <project> [--jobs 4] [--force] [--only 3,4] [--still 12.5 300] [--check]

Reads   work/plan.json, input/*.srt, work/assets/manifest.json (an asset's "enhanced" file,
        written by enhance.py, replaces its "file"), optional work/render.json:
        {"fps": 25, "crf": 23, "subtitles": true, "sub_size": 54, "grain": 2.5,
         "crossfade": 0.7, "preset": "faster"}, and the channel's look (channel/style/style.json "look": grade,
        vignette, Ken Burns zoom, card dimming, fonts and colours of cards, name tags and subtitles; 1.9)
Writes  work/segments/seg_<hash>.mp4 (+ .json), named by content (M2): a segment whose content is
        unchanged is reused wherever it now sits; work/segments/list.txt in plan order
        --still writes work/review/still_<t>.jpg for quick visual checks.
        work/segments/status.json: every segment of the current plan with its state
        (fresh | stale | missing), rewritten after each render and by --check, which only
        computes it (a few seconds, nothing rendered). assemble.py uses the same check.
"""
from __future__ import annotations

import argparse
import bisect
import hashlib
import json
import math
import os
import random
import subprocess
import sys
import time
import multiprocessing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (BASE_STYLE, STYLES, Project, channel_style, emit, ffmpeg_bin, font, font_signature, use_project_fonts,  # noqa: E402
                          fsync_file, hold_lock, is_cjk, parse_srt, project_from_argv, read_json, update_stage, write_json)

W, H = 1920, 1080
CW, CH = 2304, 1296          # working canvas (1.2x) so Ken Burns never upsamples past it
SUB_TAIL = 0.15              # a subtitle stays this long after its cue ends
SEG_TARGET = 75.0            # seconds per segment (parallelism + cheap partial re-render)

G: dict = {}                 # per-process globals set by init()


# --------------------------------------------------------------------------- setup
DEFAULT_CFG = {"fps": 25, "crf": 23, "subtitles": True, "sub_size": 54, "grain": 2.5, "crossfade": 0.7, "preset": "faster"}


def _plain(d):
    """A style block without its "_comment" keys."""
    return {k: _plain(v) if isinstance(v, dict) else v for k, v in d.items() if not k.startswith("_")} if isinstance(d, dict) else d


def look_of(p) -> dict:
    """The channel's look (channel/style/style.json "look", 1.9): grade, vignette, Ken Burns zoom, cards, name
    tags and subtitles. The base template's look is what every video had before channels had styles."""
    return _plain(channel_style(p.root).get("look") or {})


BASE_LOOK = _plain((read_json(STYLES / BASE_STYLE / "style.json", {}) or {}).get("look") or {})


def rgba(hex_: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = hex_.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha


def load_inputs(p):
    """Everything a segment's pixels depend on: plan, render settings, subtitle cues and
    the sharpened copies that replace asset files."""
    cfg = dict(DEFAULT_CFG)
    cfg.update(read_json(p.work / "render.json", {}) or {})
    plan = read_json(p.work / "plan.json")
    srt = p.find_input(".srt")
    return plan, cfg, (parse_srt(srt) if srt else []), enhanced_files(p)


def init(project_root: str):
    import numpy as np
    p = Project(Path(project_root))
    use_project_fonts(p.root)   # a worker draws with the project's fonts, as the parent hashed them
    plan, cfg, cues, swap = load_inputs(p)
    G.update(p=p, cfg=cfg, plan=plan, shots=plan["shots"], cues=cues, duration=float(plan["duration"]), look=look_of(p))
    G["swap"] = swap
    G["starts"] = [s["s"] for s in G["shots"]]
    G["cstarts"] = [c["s"] for c in G["cues"]]
    yy, xx = np.mgrid[0:CH, 0:CW].astype(np.float32)
    r = ((xx - CW / 2) / (CW / 2)) ** 2 + ((yy - CH / 2) / (CH / 2)) ** 2
    G["vig"] = np.clip(1 - float(G["look"]["vignette"]) * r / 2, 0.3, 1)[..., None]
    G["grain"] = np.random.default_rng(3).normal(0, cfg["grain"], (CH, CW, 1)).astype(np.float32)
    G["canvas"], G["readers"], G["cache"] = {}, {}, {}
    G["open_bg"] = default_card_bg(plan)


def default_card_bg(plan):
    """Background of opening/chapter cards that have no picture of their own: the plan's first picture."""
    return next((s.get("file") for s in plan["shots"] if s["kind"] in ("image", "chapter") and s.get("file")
                 and not str(s.get("file")).endswith(".mp4")), None)


def uses_default_bg(sh) -> bool:
    return sh["kind"] in ("chapter", "opening") and (not sh.get("file") or str(sh["file"]).endswith(".mp4"))


def enhanced_files(p) -> dict:
    """asset file -> sharpened copy from enhance.py (originals are never modified)."""
    man = read_json(p.assets / "manifest.json", {}) or {}
    return {a["file"]: a["enhanced"] for a in man.get("assets", [])
            if a.get("file") and a.get("enhanced") and p.abs(a["enhanced"]).exists()}


def ease(x):
    x = min(max(x, 0.0), 1.0)
    return 0.5 - 0.5 * math.cos(math.pi * x)


# --------------------------------------------------------------------------- image canvas
def grade(im):
    import numpy as np
    gr = G["look"]["grade"]
    sat = float(gr["saturation"])
    a = np.asarray(im.convert("RGB")).astype(np.float32)
    g = a.mean(axis=2, keepdims=True)
    a = a * sat + g * (1 - sat)
    a = (a - 128) * float(gr["contrast"]) + 128
    return a * np.array(gr["tint"], np.float32)


def prep_canvas(rel: str):
    import cv2
    import numpy as np
    from PIL import Image, ImageFilter
    p = G["p"]
    im = Image.open(p.abs(G["swap"].get(rel, rel))).convert("RGB")
    w, h = im.size
    ar = w / h
    if rel.startswith("work/gen/"):
        a = np.asarray(im.resize((CW, CH), Image.LANCZOS)).astype(np.float32)
        return np.clip(a, 0, 255).astype(np.uint8), "cover"
    if 1.45 <= ar <= 2.1:
        s = max(CW / w, CH / h)
        nw, nh = int(w * s + 1), int(h * s + 1)
        r = im.resize((nw, nh), Image.LANCZOS)
        l, t = (nw - CW) // 2, (nh - CH) // 2
        a = grade(r.crop((l, t, l + CW, t + CH)))
        mode = "cover"
    else:
        s = max(CW / w, CH / h)
        bg = im.resize((int(w * s + 1), int(h * s + 1)), Image.BILINEAR)
        l, t = (bg.width - CW) // 2, (bg.height - CH) // 2
        bg = bg.crop((l, t, l + CW, t + CH)).resize((CW // 8, CH // 8)).filter(ImageFilter.GaussianBlur(6)).resize((CW, CH), Image.BILINEAR)
        a = grade(bg) * 0.38
        s2 = min(CW * 0.9 / w, CH * 0.9 / h)
        fw, fh = int(w * s2), int(h * s2)
        fg = grade(im.resize((fw, fh), Image.LANCZOS))
        x0, y0 = (CW - fw) // 2, (CH - fh) // 2
        sh = np.zeros((CH, CW), np.float32)
        sh[y0 + 14:y0 + fh + 14, x0 + 14:x0 + fw + 14] = 1
        sh = cv2.GaussianBlur(sh, (0, 0), 18)[..., None]
        a = a * (1 - 0.6 * sh)
        a[y0:y0 + fh, x0:x0 + fw] = fg
        mode = "contain"
    a = a * G["vig"] + G["grain"]
    return np.clip(a, 0, 255).astype(np.uint8), mode


def motion_for(seed: str, mode: str):
    r = random.Random(seed)
    m = r.choice(["in", "out"] if mode == "contain" else ["in", "out", "left", "right", "in", "up"])
    z0, z1 = G["look"]["zoom"]
    return m, 1.0 + r.uniform(z0, z1), r.uniform(-0.3, 0.3)


def kb_frame(canvas, motion, t, dur):
    import cv2
    import numpy as np
    m, zmax, j = motion
    q = t / max(dur, 0.1)
    pr = min(max(ease(q) * 0.85 + q * 0.15, 0), 1.15)
    if m == "in":
        z, fx, fy = 1.0 + (zmax - 1) * pr, 0.5 + j * 0.1 * pr, 0.5
    elif m == "out":
        z, fx, fy = zmax - (zmax - 1) * pr, 0.5 + j * 0.1 * (1 - pr), 0.5
    elif m == "left":
        z, fx, fy = zmax, 0.5 + 0.45 * (1 - 2 * pr), 0.5 + j * 0.3
    elif m == "right":
        z, fx, fy = zmax, 0.5 - 0.45 * (1 - 2 * pr), 0.5 + j * 0.3
    else:
        z, fx, fy = zmax, 0.5 + j * 0.3, 0.5 + 0.45 * (1 - 2 * pr)
    z = max(z, 1.0)
    hw, hh = CW / (2 * z), CH / (2 * z)
    cx = hw + (CW - 2 * hw) * min(max(fx, 0), 1)
    cy = hh + (CH - 2 * hh) * min(max(fy, 0), 1)
    k = (W / CW) * z
    M = np.array([[k, 0, W / 2 - k * cx], [0, k, H / 2 - k * cy]], np.float32)
    return cv2.warpAffine(canvas, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def get_canvas(i):
    import cv2
    import numpy as np
    cache = G["canvas"]
    if i in cache:
        return cache[i]
    sh = G["shots"][i]
    f = sh.get("file")
    if sh["kind"] == "image" and f:
        c, mode = prep_canvas(f)
    elif sh["kind"] in ("chapter", "opening"):
        bgp = f if (f and not f.endswith(".mp4")) else G["open_bg"]
        if bgp:
            c, mode = prep_canvas(bgp)
            c = (cv2.GaussianBlur(c, (0, 0), 3).astype(np.float32) * float(G["look"]["card_dim"])).astype(np.uint8)
        else:
            c, mode = np.zeros((CH, CW, 3), np.uint8), "cover"
    else:
        c, mode = np.zeros((CH, CW, 3), np.uint8), "cover"
    for k in [k for k in cache if k < i - 1]:
        del cache[k]
    cache[i] = (c, mode, motion_for(sh["id"] + str(f), mode))
    return cache[i]


def fit_frame(fr):
    """A clip frame on the 1920x1080 canvas without distorting it (M4): 16:9 is scaled, anything
    else sits on a blurred, darkened copy of itself, like the clips cut by clips.py."""
    import cv2
    import numpy as np
    h, w = fr.shape[:2]
    if abs(w / h - W / H) < 0.01:
        return cv2.resize(fr, (W, H), interpolation=cv2.INTER_AREA) if (w, h) != (W, H) else fr
    k = max(W / w, H / h)                       # background: cover, blurred at 1/10 size (cheap)
    small = cv2.resize(fr, (max(1, round(w * k / 10)), max(1, round(h * k / 10))), interpolation=cv2.INTER_AREA)
    sy, sx = (small.shape[0] - H // 10) // 2, (small.shape[1] - W // 10) // 2
    small = cv2.GaussianBlur(small[sy:sy + H // 10, sx:sx + W // 10], (0, 0), 3)
    out = (cv2.resize(small, (W, H), interpolation=cv2.INTER_LINEAR).astype(np.float32) * 0.75).astype(np.uint8)
    k = min(W / w, H / h)                       # foreground: contain
    fw, fh = round(w * k), round(h * k)
    x, y = (W - fw) // 2, (H - fh) // 2
    out[y:y + fh, x:x + fw] = cv2.resize(fr, (fw, fh), interpolation=cv2.INTER_AREA)
    return out


def clip_frame(i, t):
    """The clip frame showing at time t of the shot, by the clip's own timestamps (M4): a 30 fps
    phone video or a 16 fps film plays at its real speed whatever the render fps. Past its end
    the last frame is held (main() warns about clips shorter than their shot)."""
    import cv2
    import numpy as np
    rd = G["readers"]
    st = rd.get(i)
    want_ms = t * 1000 + 0.5                    # a frame stamped exactly at t belongs to t
    if st is None or want_ms < st["shown_ms"]:
        if st:
            st["cap"].release()
        st = {"cap": cv2.VideoCapture(str(G["p"].abs(G["shots"][i]["file"]))), "shown_ms": -1.0,
              "next": None, "next_ms": None, "done": False, "last": np.zeros((H, W, 3), np.uint8)}
        rd[i] = st
        for k in [k for k in rd if k < i - 1]:
            rd[k]["cap"].release()
            del rd[k]
    while not st["done"]:
        if st["next"] is None:                  # look one frame ahead
            ok, fr = st["cap"].read()
            if not ok:
                st["done"] = True
                break
            st["next"], st["next_ms"] = fr, st["cap"].get(cv2.CAP_PROP_POS_MSEC)
        if st["next_ms"] > want_ms:
            break
        st["last"] = cv2.cvtColor(fit_frame(st["next"]), cv2.COLOR_BGR2RGB)
        st["shown_ms"] = st["next_ms"]
        st["next"] = None
    return st["last"].copy()


def clip_seconds(path) -> float:
    import cv2
    cap = cv2.VideoCapture(str(path))
    n, fps = cap.get(cv2.CAP_PROP_FRAME_COUNT), cap.get(cv2.CAP_PROP_FPS)
    cap.release()
    return n / fps if fps > 0 else 0.0


# --------------------------------------------------------------------------- text layers
def wrap_text(text, fnt, max_w, max_lines=2):
    """Break by measured width. CJK breaks between characters (preferring
    punctuation), other scripts break at spaces."""
    if fnt.getlength(text) <= max_w:
        return [text]
    cjk = is_cjk(text)
    units = list(text) if cjk else text.split(" ")
    joiner = "" if cjk else " "
    total = fnt.getlength(text)
    n = min(max_lines, max(2, math.ceil(total / max_w)))
    target = total / n
    lines, cur = [], []
    for i, u in enumerate(units):
        cur.append(u)
        width = fnt.getlength(joiner.join(cur))
        nxt = units[i + 1] if i + 1 < len(units) else ""
        punct = cjk and u in "、。，,!?！？」）"
        if len(lines) < n - 1 and (width >= target or (punct and width >= target * 0.7)):
            if cjk and nxt and nxt in "、。」）ぁぃぅぇぉっゃゅょァィゥェォッャュョー":
                continue
            lines.append(joiner.join(cur))
            cur = []
    if cur:
        lines.append(joiner.join(cur))
    return lines


def text_rgba(lines, fnt, fill, stroke, stroke_fill, spacing=12, width=W):
    import numpy as np
    from PIL import Image, ImageDraw
    d0 = ImageDraw.Draw(Image.new("RGBA", (8, 8)))
    boxes = [d0.textbbox((0, 0), l, font=fnt, stroke_width=stroke) for l in lines]
    lh = max(b[3] - b[1] for b in boxes)
    th = lh * len(lines) + spacing * (len(lines) - 1)
    img = Image.new("RGBA", (width, th + 40), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    y = 20
    for l, b in zip(lines, boxes):
        d.text(((width - (b[2] - b[0])) / 2 - b[0], y - b[1]), l, font=fnt, fill=fill, stroke_width=stroke, stroke_fill=stroke_fill)
        y += lh + spacing
    return np.asarray(img).astype(np.float32)


def blend(frame, rgba, x, y, alpha=1.0):
    import numpy as np
    h, w = rgba.shape[:2]
    y0, y1, x0, x1 = max(0, y), min(H, y + h), max(0, x), min(W, x + w)
    if y1 <= y0 or x1 <= x0:
        return
    src = rgba[y0 - y:y1 - y, x0 - x:x1 - x]
    a = src[..., 3:4] / 255.0 * alpha
    frame[y0:y1, x0:x1] = (frame[y0:y1, x0:x1].astype(np.float32) * (1 - a) + src[..., :3] * a).astype(np.uint8)


def sub_layer(ci):
    key = ("sub", ci)
    if key not in G["cache"]:
        G["cache"] = {k: v for k, v in G["cache"].items() if k[0] != "sub"}
        lk = G["look"]
        f = font(lk["fonts"]["subtitle"], int(G["cfg"]["sub_size"]))
        G["cache"][key] = text_rgba(wrap_text(G["cues"][ci]["t"], f, W * 0.78), f, rgba(lk["colors"]["sub_text"]), 6,
                                    rgba(lk["colors"]["sub_stroke"]), 10)
    return G["cache"][key]


def label_layer(txt):
    import numpy as np
    from PIL import Image, ImageDraw
    key = ("label", txt)
    if key not in G["cache"]:
        lk = G["look"]
        col = lk["colors"]
        f = font(lk["fonts"]["label"], 40)
        b = ImageDraw.Draw(Image.new("RGBA", (8, 8))).textbbox((0, 0), txt, font=f)
        img = Image.new("RGBA", (b[2] - b[0] + 70, b[3] - b[1] + 44), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, img.width, img.height], fill=rgba(col["label_bg"], round(float(lk["label_opacity"]) * 255)))
        d.rectangle([0, 0, 8, img.height], fill=rgba(col["label_bar"]))
        d.text((36 - b[0], 22 - b[1]), txt, font=f, fill=rgba(col["label_text"]))
        G["cache"][key] = np.asarray(img).astype(np.float32)
    return G["cache"][key]


def card_layers(sh):
    import numpy as np
    key = ("card", sh["id"])
    if key in G["cache"]:
        return G["cache"][key]
    lk = G["look"]
    col, cf = lk["colors"], lk["fonts"]["card"]
    black = (0, 0, 0, 255)
    if sh["kind"] == "opening":
        title, sub = sh.get("title") or G["plan"].get("title", ""), sh.get("subtitle") or G["plan"].get("subtitle", "")
        f1 = font(cf, 150 if len(title) <= 10 else 110)
        layers = [(text_rgba(wrap_text(title, f1, W * 0.86), f1, rgba(col["title"]), 4, black), H // 2 - 200)]
        if sub:
            f2 = font(cf, 52)
            layers.append((text_rgba(wrap_text(f"― {sub} ―", f2, W * 0.86), f2, rgba(col["subtitle"]), 3, black), H // 2 + 70))
    else:
        f1, f2 = font(cf, 62), font(cf, 100)
        l1 = text_rgba([sh.get("num", "")], f1, rgba(col["chapter_number"]), 3, black) if sh.get("num") else None
        l2 = text_rgba(wrap_text(sh.get("title", ""), f2, W * 0.8), f2, rgba(col["chapter_title"]), 4, black, 20)
        line = np.zeros((6, W, 4), np.float32)
        line[:, W // 2 - 220:W // 2 + 220] = rgba(col["chapter_rule"], 220)
        layers = ([(l1, H // 2 - 150 - l1.shape[0] // 2)] if l1 is not None else []) + [(line, H // 2 - 70), (l2, H // 2 - 40)]
    G["cache"][key] = layers
    return layers


# --------------------------------------------------------------------------- frames
def shot_frame(i, t):
    import numpy as np
    sh = G["shots"][i]
    dur = sh["e"] - sh["s"]
    xf = G["cfg"]["crossfade"]
    if sh["kind"] == "clip" and sh.get("file"):
        f = clip_frame(i, max(t, 0))
    elif sh["kind"] in ("chapter", "opening"):
        c, _, _ = get_canvas(i)
        f = kb_frame(c, ("in", 1.08, 0), t, dur)
        a_txt = min(1, max(0, (t - 0.3) / 0.6))
        for arr, y in card_layers(sh):
            blend(f, arr, 0, y, a_txt)
        fade = min(1, max(0, t / 0.5), max(0, (dur - t) / 0.5))
        return (f.astype(np.float32) * fade).astype(np.uint8)
    elif sh.get("file"):
        c, _, mot = get_canvas(i)
        f = kb_frame(c, mot, t, dur + xf)
    else:
        return np.zeros((H, W, 3), np.uint8)
    if sh.get("label") and 0.4 < t < min(dur, 6.0):
        blend(f, label_layer(sh["label"]), 60, 60, min(1, (t - 0.4) / 0.5, (min(dur, 6.0) - t) / 0.5))
    return f


def frame_at(T):
    import cv2
    import numpy as np
    shots = G["shots"]
    i = max(0, min(bisect.bisect_right(G["starts"], T) - 1, len(shots) - 1))
    sh = shots[i]
    t = T - sh["s"]
    xf = G["cfg"]["crossfade"]
    f = shot_frame(i, t)
    if i > 0 and t < xf and sh["kind"] in ("image", "clip"):
        prev = shot_frame(i - 1, T - shots[i - 1]["s"])
        a = ease(t / xf)
        f = cv2.addWeighted(f, a, prev, 1 - a, 0)
    if G["cfg"]["subtitles"] and sh["kind"] in ("image", "clip"):
        ci = bisect.bisect_right(G["cstarts"], T) - 1
        if ci >= 0 and G["cues"][ci]["s"] <= T < G["cues"][ci]["e"] + SUB_TAIL and not G["cues"][ci]["t"].startswith("――"):
            arr = sub_layer(ci)
            blend(f, arr, 0, H - arr.shape[0] - 48)
    end = G["duration"]
    if T > end - 2.0:
        f = (f.astype(np.float32) * max(0, (end - T) / 2.0)).astype(np.uint8)
    return f


# --------------------------------------------------------------------------- segments
def segments(plan, duration):
    bounds = [0.0] + [s["s"] for s in plan["shots"] if s["kind"] == "chapter"][1:] + [duration]
    bounds = sorted(set(round(b, 3) for b in bounds))
    segs = []
    for a, b in zip(bounds[:-1], bounds[1:]):
        k = max(1, int((b - a) // SEG_TARGET))
        cuts = [a + (b - a) * j / k for j in range(k + 1)]
        segs += list(zip(cuts[:-1], cuts[1:]))
    return segs


_fp_cache: dict = {}


def file_fingerprint(path: Path) -> str:
    """Content-based (size + head/tail sha1) so copying or moving a project
    does not invalidate rendered segments, while any edit to a file does."""
    key = str(path)
    if key in _fp_cache:
        return _fp_cache[key]
    size = path.stat().st_size
    h = hashlib.sha1(str(size).encode())
    with open(path, "rb") as f:
        h.update(f.read(65536))
        if size > 131072:
            f.seek(-65536, os.SEEK_END)
            h.update(f.read(65536))
    _fp_cache[key] = h.hexdigest()
    return _fp_cache[key]


def _canon(x):
    """Numbers as floats: the app rewrites plan.json from JavaScript, where 28.0 comes back
    as 28. Without this every app save would make all segments look changed. Floats
    written by the toolkit are unchanged, so existing hashes stay valid."""
    if isinstance(x, bool) or x is None or isinstance(x, str):
        return x
    if isinstance(x, (int, float)):
        return float(x)
    if isinstance(x, dict):
        return {k: _canon(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_canon(v) for v in x]
    return x


_font_sig: dict = {}


def _fonts() -> dict:
    if not _font_sig:
        _font_sig.update(font_signature())
    return _font_sig


# What a shot's pixels depend on (M2: not its text, asset id or lock flag); "id" seeds Ken Burns.
PIXEL_KEYS = ("id", "kind", "s", "e", "file", "label", "num", "title", "subtitle")


def seg_hash(p, plan, cues, cfg, a, b, swap):
    xf = cfg["crossfade"]
    used = [{k: s[k] for k in PIXEL_KEYS if k in s}
            for s in plan["shots"] if s["e"] > a - xf - 0.01 and s["s"] < b + 0.01]
    files = []
    for s in used:
        f = swap.get(s.get("file"), s.get("file"))
        if f and p.abs(f).exists():
            files.append((f, file_fingerprint(p.abs(f))))
    sub = [{"s": c["s"], "e": c["e"], "t": c["t"]}   # not the cue number (M2); M3: a cue lingers SUB_TAIL
           for c in cues if c["e"] + SUB_TAIL > a and c["s"] < b]
    extra = {"clips": 2} if any(s["kind"] == "clip" for s in used) else {}   # M4: clips read by timestamp
    if any(uses_default_bg(s) for s in used):   # M3: a card without its own picture shows the plan's first one
        bg = default_card_bg(plan)
        bgf = swap.get(bg, bg) if bg else None
        extra["card_bg"] = [bg, file_fingerprint(p.abs(bgf)) if bgf and p.abs(bgf).exists() else None]
    extra["fonts"] = _fonts()                    # M3: the typeface text is drawn with
    look = look_of(p)
    if look != BASE_LOOK:                        # 1.9: the channel's look (the base template's adds nothing: same hashes as before)
        extra["look"] = look
    blob = json.dumps({**extra, "v": 5, "a": a, "b": b, "shots": _canon(used), "files": files, "cues": sub, "cfg": cfg,
                       "title": [plan.get("title"), plan.get("subtitle")], "dur": plan["duration"]},
                      sort_keys=True, ensure_ascii=False)
    return hashlib.sha1(blob.encode()).hexdigest()


def seg_file(h: str) -> str:
    return f"seg_{h[:16]}.mp4"


def rendered_segments(p) -> list[dict]:
    """What work/segments holds: {"file", "a", "b", "hash"} per rendered segment."""
    out = []
    for j in p.segments.glob("seg_*.json"):
        m = read_json(j, {}) or {}
        mp4 = j.with_suffix(".mp4")
        if mp4.exists() and "a" in m:
            out.append({"file": mp4.name, "a": float(m["a"]), "b": float(m["b"]), "hash": m.get("hash"),
                        "at": m.get("renderedAt", 0)})
    return out


def segment_status(p) -> dict:
    """The segments the current plan needs, each "fresh" (a file rendered from exactly this
    content exists, wherever it sat before), "stale" (only an older render of this stretch
    exists: "file" is that one, for previewing) or "missing". Files are named by content (M2)."""
    plan, cfg, cues, swap = load_inputs(p)
    fps, out = cfg["fps"], []
    have = rendered_segments(p)
    for n, (a, b) in enumerate(segments(plan, float(plan["duration"]))):
        h = seg_hash(p, plan, cues, cfg, a, b, swap)
        name = seg_file(h)
        if (p.segments / name).exists():
            state, file = "fresh", name
        else:
            older = [x for x in have if x["a"] < b - 0.01 and x["b"] > a + 0.01]
            older.sort(key=lambda x: (abs(x["a"] - a) + abs(x["b"] - b), -x["at"]))
            state, file = ("stale", older[0]["file"]) if older else ("missing", None)
        out.append({"n": n, "a": round(a, 3), "b": round(b, 3), "hash": h, "state": state, "file": file,
                    "frames": round(b * fps) - round(a * fps)})
    return {"checkedAt": time.time(), "duration": float(plan["duration"]), "fps": fps, "segments": out}


def write_list(p, st: dict) -> None:
    with open(p.segments / "list.txt", "w", encoding="utf-8") as f:
        for x in st["segments"]:
            f.write(f"file '{seg_file(x['hash'])}'\n")


def drop_unfinished(p) -> int:
    """A segment's .json is written after its .mp4 is in place: an .mp4 without one (or an empty
    one) is what a run cut short at that moment leaves. Remove it so it is rendered again."""
    gone = 0
    for mp4 in p.segments.glob("seg_*.mp4"):
        if mp4.name.endswith(".part.mp4"):
            continue
        if not mp4.with_suffix(".json").exists() or mp4.stat().st_size == 0:
            mp4.unlink(missing_ok=True)
            gone += 1
    return gone


def prune_segments(p, st: dict) -> int:
    """Once every segment is fresh: drop rendered files the plan no longer uses."""
    keep = {seg_file(x["hash"]) for x in st["segments"]}
    gone = 0
    for mp4 in p.segments.glob("seg_*.mp4"):
        if mp4.name not in keep and not mp4.name.endswith(".part.mp4"):
            mp4.unlink(missing_ok=True)
            mp4.with_suffix(".json").unlink(missing_ok=True)
            gone += 1
    return gone


def write_status(p, st: dict | None = None) -> dict:
    st = st or segment_status(p)
    write_json(p.segments / "status.json", st)
    return st


def render_segment(job):
    n, a, b, h = job
    p, cfg = G["p"], G["cfg"]
    out = p.segments / seg_file(h)
    tmp = out.with_name(out.stem + ".part.mp4")
    fps = cfg["fps"]
    f0, f1 = round(a * fps), round(b * fps)
    proc = subprocess.Popen([ffmpeg_bin(), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                             "-s", f"{W}x{H}", "-r", str(fps), "-i", "-", "-c:v", "libx264", "-preset", cfg["preset"],
                             "-crf", str(cfg["crf"]), "-pix_fmt", "yuv420p", "-g", str(fps * 2), "-threads", "2", str(tmp)],
                            stdin=subprocess.PIPE)
    parent = multiprocessing.parent_process()
    for fr in range(f0, f1):
        # A worker whose render.py died (app crash, killed command) stops instead of finishing its
        # segment: the next run clears .part files and could be writing this very one.
        if parent is not None and (fr - f0) % fps == 0 and not parent.is_alive():
            proc.kill()
            proc.wait()
            tmp.unlink(missing_ok=True)
            os._exit(3)
        proc.stdin.write(frame_at(fr / fps).tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed on segment {n}")
    fsync_file(tmp)
    os.replace(tmp, out)
    write_json(out.with_suffix(".json"), {"hash": h, "a": a, "b": b, "frames": f1 - f0, "renderedAt": time.time()})
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--jobs", type=int, default=max(1, min(6, (os.cpu_count() or 2) - 1)))
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--still", nargs="*", type=float)
    ap.add_argument("--check", action="store_true", help="only write work/segments/status.json")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if not (p.work / "plan.json").exists():
        if a.check:
            print("no plan yet")
            return
        sys.exit("run plan.py first")
    if a.check:
        st = write_status(p)
        count = {k: sum(1 for x in st["segments"] if x["state"] == k) for k in ("fresh", "stale", "missing")}
        emit("segments_status", **count)
        print(f"{len(st['segments'])} segments: {count['fresh']} up to date, {count['stale']} stale, {count['missing']} missing")
        return
    init(str(p.root))
    if a.still:
        from PIL import Image
        (p.work / "review").mkdir(exist_ok=True)
        for T in a.still:
            out = p.work / "review" / f"still_{T:.1f}.jpg"
            Image.fromarray(frame_at(T)).save(out, quality=88)
            print(p.rel(out))
        return
    # One render/assemble at a time per project (app or agent); --check and --still only read.
    hold_lock(p, "render", wait=0)
    if drop_unfinished(p):
        print("removed segment file(s) left unfinished by an interrupted run; they render again", flush=True)
    plan, cfg = G["plan"], G["cfg"]
    for sh in plan["shots"]:   # M4: a clip shorter than its shot holds its last frame; say so
        if sh["kind"] == "clip" and sh.get("file") and p.abs(sh["file"]).exists():
            have, need = clip_seconds(p.abs(sh["file"])), sh["e"] - sh["s"]
            if have + 0.05 < need:
                print(f"WARNING: shot {sh['id']} at {sh['s']:.1f} s: {sh['file']} has {have:.1f} s for a {need:.1f} s shot; "
                      f"its last frame is held for {need - have:.1f} s (split the shot or use a longer clip)", flush=True)
    segs = segments(plan, G["duration"])
    jobs, keep = [], 0
    only = {int(x) for x in a.only.split(",") if x.strip()}
    status = segment_status(p)
    for (sa, sb), x in zip(segs, status["segments"]):
        n, fresh = x["n"], x["state"] == "fresh"
        if (fresh and not a.force and n not in only) or (only and n not in only):
            keep += 1
            continue
        jobs.append((n, sa, sb, x["hash"]))
    write_list(p, status)
    emit("render_plan", total=len(segs), todo=[j[0] for j in jobs], reused=keep)
    print(f"{len(segs)} segments: {len(jobs)} to render, {keep} unchanged", flush=True)
    if not jobs:
        write_status(p, status)
        if all(x["state"] == "fresh" for x in status["segments"]):
            prune_segments(p, status)
        update_stage(p, "render", "done", 1.0, f"All {len(segs)} segments up to date")
        return
    update_stage(p, "render", "running", 0.0, f"Rendering {len(jobs)} of {len(segs)} segments")
    done = 0
    t0 = time.time()
    # "spawn" everywhere: it is the only start method on Windows, so Linux runs test the same path,
    # and workers never inherit OpenCV/ffmpeg threads or this process's lock from a fork. Each worker
    # loads the project itself in init(); nothing in G is shared with this process.
    ctx = multiprocessing.get_context("spawn")
    with ctx.Pool(min(a.jobs, len(jobs)), initializer=init, initargs=(str(p.root),)) as pool:
        for n in pool.imap_unordered(render_segment, jobs):
            done += 1
            eta = (time.time() - t0) / done * (len(jobs) - done)
            emit("segment_done", n=n, done=done, total=len(jobs), eta=round(eta))
            update_stage(p, "render", progress=done / len(jobs), message=f"{done}/{len(jobs)} segments, ~{int(eta // 60)} min left")
            print(f"segment {n} done ({done}/{len(jobs)})", flush=True)
    st = write_status(p)
    if all(x["state"] == "fresh" for x in st["segments"]):
        gone = prune_segments(p, st)
        if gone:
            print(f"removed {gone} segment file(s) the plan no longer uses")
    update_stage(p, "render", "done", 1.0, f"Rendered {len(jobs)} segment(s) in {int(time.time() - t0)} s")


if __name__ == "__main__":
    main()
