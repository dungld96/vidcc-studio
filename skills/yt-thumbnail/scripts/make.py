#!/usr/bin/env python3
"""Render a channel-styled YouTube thumbnail from a small JSON spec.

  python make.py <spec.json> [--out thumbnail.jpg] [--style ../style.json]
  python make.py <spec.json> --background ai.png --out thumbnail_ai_1.jpg

Spec (paths relative to the spec file; boxes are fractions of the source image):
  {
    "layout": "left",                  # text side: left | right | split | center
    "image": "togo.jpg",
    "subject": [0.28, 0.02, 0.72, 0.55],   # box around the ONE thing the eye must land on
    "mood": "victory",                 # tragic | victory | mystery | fear | neutral
    "image2": "riot.jpg", "subject2": [0.1, 0.35, 0.9, 0.95], "mood2": "tragic",   # split: context panel
    "headline": ["東京が燃えた", "賠償金ゼロ"],   # 1-2 lines, the BIGGEST text; the last line is the punch
    "label": "日露戦争・1905",            # the topic, small, on a red band
    "facts": [{"text": "6000人", "cue": 42}]     # every number / name in the headline, as the subtitles say it
  }
Older specs with "hook" / "title" / "title_accent" (topic huge, hook small) still render the
old way, e.g. as the control variant of a Test & Compare.

The subject is zoomed to fill its zone, kept bright and warm, while the rest of the frame is
graded by the mood. Headline specs: the frame stays bright and only the area right behind the
text is shaded, more if the text would not stand out (style.json "headline"). Text is placed
from real ink boxes, shrinks instead of colliding, and never enters YouTube's duration corner.
Writes the JPEG (under the size limit) and <out>.layout.json for check.py.

--background (or "background" in the spec): the picture was made elsewhere (an image-generation
AI, from prompt.py's prompt, which asks for the subject inside AI_BOXES). It is cover-fitted as
is, and the same shade, text and brand mark are drawn on top, so the result is still in the
channel's style and goes through check.py like any other thumbnail. The AI does not always put
the subject where the sketch asked: "ai_subject": [x0, y0, x1, y1] (fractions of that picture;
or a list of such boxes) says where it really is, so check.py measures the right place.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
FONT_CANDIDATES = {
    "serif": [os.environ.get("VIDCC_FONT_SERIF", ""), "{toolkit}/fonts/NotoSerifJP-Bold.ttf", "{toolkit}/fonts/NotoSerifJP-Bold.otf",
              "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", "C:/Windows/Fonts/NotoSerifJP-Bold.otf",
              "C:/Windows/Fonts/yumindb.ttf", "C:/Windows/Fonts/YuMincho.ttc", "C:/Windows/Fonts/msmincho.ttc",
              "/System/Library/Fonts/ヒラギノ明朝 ProN.ttc"],
    "sans": [os.environ.get("VIDCC_FONT_SANS", ""), "{toolkit}/fonts/NotoSansJP-Bold.ttf", "{toolkit}/fonts/NotoSansJP-Bold.otf",
             "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "C:/Windows/Fonts/NotoSansJP-Bold.otf",
             "C:/Windows/Fonts/YuGothB.ttc", "C:/Windows/Fonts/meiryob.ttc", "C:/Windows/Fonts/msgothic.ttc",
             "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc"],
}


def font(role: str, size: int) -> ImageFont.FreeTypeFont:
    tk = os.environ.get("VIDCC_TOOLKIT", str(HERE.parent.parent.parent / "toolkit"))
    for cand in FONT_CANDIDATES[role]:
        path = cand.replace("{toolkit}", tk)
        if not path or not Path(path).exists():
            continue
        if path.endswith(".ttc"):  # pick the Japanese face of a collection
            for i in range(16):
                try:
                    f = ImageFont.truetype(path, size, index=i)
                except OSError:
                    break
                if "JP" in f.getname()[0]:
                    return f
        return ImageFont.truetype(path, size)
    sys.exit(f"no {role} font found; set VIDCC_FONT_{role.upper()} to a Japanese font file")


def rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


# Where prompt.py asks an image AI to put the subject (fractions of the frame); make.py
# --background reports these to check.py. Opposite the text, as in the photo layouts.
AI_BOXES = {
    "left": {"subject": [0.52, 0.05, 0.95, 0.95]},
    "right": {"subject": [0.05, 0.05, 0.48, 0.95]},
    "center": {"subject": [0.25, 0.04, 0.75, 0.60]},
    "split": {"subject": [0.05, 0.05, 0.44, 0.95], "context": [0.58, 0.20, 0.95, 0.95]},
}
SPLIT_CUT = (0.52, 0.44)  # x of the split diagonal at the top and at the bottom


def cover(img: Image.Image, W: int, H: int) -> np.ndarray:
    s = max(W / img.width, H / img.height)
    r = img.resize((int(img.width * s + 0.5), int(img.height * s + 0.5)), Image.LANCZOS)
    x, y = (r.width - W) // 2, (r.height - H) // 2
    return np.asarray(r.crop((x, y, x + W, y + H)).convert("RGB")).astype(np.float32)


# ----------------------------------------------------------------------------- image
def place_subject(src: Image.Image, subject, zone, W, H, max_zoom):
    """Scale and position `src` so its subject box fills `zone` (x0, y0, x1, y1 in px). The subject
    is placed exactly; where the scaled image does not cover the canvas (e.g. a portrait photo),
    the gap is filled with a blurred, enlarged copy of the same image, blended with soft edges.
    Returns (canvas-sized RGB float array, subject box in canvas px)."""
    sw, sh = src.size
    bx0, by0, bx1, by1 = subject[0] * sw, subject[1] * sh, subject[2] * sw, subject[3] * sh
    zx0, zy0, zx1, zy1 = zone
    cover = max(W / sw, H / sh)
    fit = min((zx1 - zx0) / max(1, bx1 - bx0), (zy1 - zy0) / max(1, by1 - by0))
    s = min(fit, cover * max_zoom)
    ox = (zx0 + zx1) / 2 - (bx0 + bx1) / 2 * s
    oy = (zy0 + zy1) / 2 - (by0 + by1) / 2 * s
    iw, ih = int(sw * s) + 1, int(sh * s) + 1
    fg = src.resize((iw, ih), Image.LANCZOS)
    # backdrop: same image, enlarged to cover, blurred (only visible where the foreground is missing)
    cb = max(cover, s) * 1.15
    back = src.resize((int(sw * cb) + 1, int(sh * cb) + 1), Image.BILINEAR)
    cx = min(max((bx0 + bx1) / 2 * cb - W / 2, 0), back.width - W)
    cy = min(max((by0 + by1) / 2 * cb - H / 2, 0), back.height - H)
    back = back.crop((int(cx), int(cy), int(cx) + W, int(cy) + H)).filter(ImageFilter.GaussianBlur(28))
    canvas = back.copy()
    canvas.paste(fg, (int(ox), int(oy)))
    if ox > 0 or oy > 0 or ox + iw < W or oy + ih < H:  # soften the seam
        m = Image.new("L", (W, H), 0)
        ImageDraw.Draw(m).rectangle([int(ox) + 24, int(oy) + 24, int(ox) + iw - 24, int(oy) + ih - 24], fill=255)
        m = m.filter(ImageFilter.GaussianBlur(18))
        canvas = Image.composite(canvas, back, m)
    box = (bx0 * s + ox, by0 * s + oy, bx1 * s + ox, by1 * s + oy)
    return np.asarray(canvas.convert("RGB")).astype(np.float32), box


def spotlight(box, W, H, feather):
    """Soft mask: 1 on the subject, falling to 0 around it."""
    m = Image.new("L", (W, H), 0)
    x0, y0, x1, y1 = box
    px, py = (x1 - x0) * 0.12, (y1 - y0) * 0.08
    ImageDraw.Draw(m).ellipse([x0 - px, y0 - py, x1 + px, y1 + py], fill=255)
    m = m.filter(ImageFilter.GaussianBlur(feather))
    return np.asarray(m).astype(np.float32)[..., None] / 255.0


def grade(a, mood, G):
    """Background treatment: desaturate, darken, split-tone with the mood's shadow/highlight tints."""
    tint = G["moods"][mood]
    lum = (a @ np.array([0.299, 0.587, 0.114], dtype=np.float32))[..., None] / 255.0
    grey = lum * 255.0
    a = a * G["bg_saturation"] + grey * (1 - G["bg_saturation"])
    sh, hi = np.array(rgb(tint["shadow"]), np.float32), np.array(rgb(tint["highlight"]), np.float32)
    toned = sh * (1 - lum) + hi * lum
    a = a * (1 - G["tint"]) + toned * lum * G["tint"] * 1.6 + toned * (1 - lum) * G["tint"] * 0.4
    return a * G["bg_brightness"]


def lift_subject(a, G):
    """Subject treatment: keep colour, raise contrast and brightness, warm it slightly."""
    a = (a - 128) * G["subject_contrast"] + 128
    a = a * G["subject_brightness"] * np.array(rgb(G["subject_warmth"]), np.float32) / 255.0
    return a


def render_panel(path, subject, mood, zone, W, H, G):
    src = Image.open(path).convert("RGB")
    a, box = place_subject(src, subject, zone, W, H, G["max_zoom"])
    m = spotlight(box, W, H, G["feather"])
    out = grade(a.copy(), mood, G) * (1 - m) + lift_subject(a, G) * m
    return out, box


# ----------------------------------------------------------------------------- headline style
def headline_lines(spec: dict) -> list[str]:
    """The headline as 1-2 lines ([] for an older hook/title spec)."""
    h = spec.get("headline")
    if not h:
        return []
    lines = [h] if isinstance(h, str) else list(h)
    lines = [str(x).strip() for x in lines if str(x).strip()]
    if not 1 <= len(lines) <= 2:
        sys.exit("headline: one or two lines")
    return lines


def rel_lum(a: np.ndarray) -> float:
    """Mean WCAG relative luminance of an RGB array (0-255)."""
    c = a.reshape(-1, 3) / 255.0
    c = np.where(c <= 0.03928, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return float((0.2126 * c[:, 0] + 0.7152 * c[:, 1] + 0.0722 * c[:, 2]).mean())


def contrast(l1: float, l2: float) -> float:
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)


def draw_headline_text(canvas: Image.Image, spec: dict, lines: list[str], layout: str, st: dict,
                       margin: int, boxes: list) -> Image.Image:
    """Label (topic, small, red band) at the top of the text side, then the headline: the biggest
    text, the last line in the punch colour. Only the area right behind the headline is shaded,
    as much as it takes for the text to stand out from the picture (up to shade_max)."""
    C, S, R, HL = st["colors"], st["sizes"], st["rules"], st["headline"]
    W, H = canvas.size
    tz = R["timestamp_zone"]
    text_w = W * {"left": HL["text_width"], "right": HL["text_width"], "split": 0.43, "center": 0.84}[layout]

    def ax(width):
        if layout == "center":
            return (W - width) / 2
        return margin if layout == "left" else W - margin - width

    probe = ImageDraw.Draw(canvas)

    def fit(text, start):
        size = start
        while size > S["headline_min"]:
            f = font(st["fonts"]["headline"], size)
            bb = probe.textbbox((0, 0), text, font=f, stroke_width=max(6, size // 12))
            if bb[2] - bb[0] <= text_w:
                return size
            size -= 4
        return S["headline_min"]

    label = (spec.get("label") or "").strip()
    fl = font(st["fonts"]["label"], S["label"])
    pad_x, pad_y = int(S["label"] * 0.45), int(S["label"] * 0.28)
    lb = probe.textbbox((0, 0), label, font=fl) if label else (0, 0, 0, 0)
    band_w, band_h = lb[2] - lb[0] + 2 * pad_x, lb[3] - lb[1] + 2 * pad_y
    label_top = int(H * 0.055)
    label_bottom = label_top + band_h if label else label_top

    sizes = [fit(t, S["headline_punch_max"] if i == len(lines) - 1 else S["headline_max"]) for i, t in enumerate(lines)]
    # the punch (last line) stays the biggest: a longer punch pulls the first line down with it
    sizes = [min(z, int(sizes[-1] * 0.8)) if i < len(lines) - 1 else z for i, z in enumerate(sizes)]
    sizes = [max(S["headline_min"], z) for z in sizes]
    gap = int(H * 0.02)
    # bottom limit: the duration corner sits under right-side and centred text
    limit = int(H * (tz[1] - 0.03)) if layout in ("right", "center") else int(H * 0.93) - S["brand"] - 10
    while True:
        fonts = [font(st["fonts"]["headline"], z) for z in sizes]
        strokes = [max(6, z // 12) for z in sizes]
        bbs = [probe.textbbox((0, 0), t, font=f, stroke_width=sw) for t, f, sw in zip(lines, fonts, strokes)]
        block_h = sum(b[3] - b[1] for b in bbs) + gap * (len(lines) - 1)
        if layout == "center":
            top = limit - block_h
        else:
            top = int(H * 0.56 - block_h / 2)
            top = min(top, limit - block_h)
        room_top = (label_bottom + int(H * 0.04)) if label and layout != "center" else int(H * 0.04)
        if top >= room_top or min(sizes) <= S["headline_min"]:
            top = max(top, room_top)
            break
        sizes = [max(S["headline_min"], z - 6) for z in sizes]

    placed = []
    y = top
    for t, f, sw, bb in zip(lines, fonts, strokes, bbs):
        x = ax(bb[2] - bb[0]) - bb[0]
        placed.append((t, f, sw, (x, y - bb[1]), (x + bb[0], y, x + bb[2], y + bb[3] - bb[1])))
        y += bb[3] - bb[1] + gap

    # local shade: a soft dark patch behind the headline, stronger until the text stands out
    x0 = min(p[4][0] for p in placed) - 40
    x1 = max(p[4][2] for p in placed) + 40
    y0, y1 = top - 40, y - gap + 45
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rounded_rectangle([x0, y0, x1, y1], radius=60, fill=255)
    mask = np.asarray(mask.filter(ImageFilter.GaussianBlur(45))).astype(np.float32)[..., None] / 255.0
    base = np.asarray(canvas.convert("RGB")).astype(np.float32)
    fills = [rgb(C["headline_punch"]) if i == len(lines) - 1 else rgb(C["headline"]) for i in range(len(lines))]
    alpha = HL["shade"]
    while True:
        shaded = base * (1 - mask * alpha)
        worst = 99.0
        bgs = []
        for (t, f, sw, xy, box), fc in zip(placed, fills):
            bx0, by0, bx1, by1 = (int(max(0, v)) for v in box)
            bgl = rel_lum(shaded[by0:by1, bx0:bx1])
            bgs.append(bgl)
            worst = min(worst, contrast(rel_lum(np.array([[fc]], np.float32)), bgl))
        if worst >= R["min_text_bg_contrast"] or alpha >= HL["shade_max"]:
            break
        alpha = min(HL["shade_max"], alpha + 0.1)
    canvas = Image.fromarray(np.clip(shaded, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(canvas)

    if label:
        lx = margin if layout == "center" else ax(band_w)  # centre: top-left, above the subject's face
        d.rectangle([lx, label_top, lx + band_w, label_top + band_h], fill=rgb(C["label_band"]))
        d.text((lx + pad_x - lb[0], label_top + pad_y - lb[1]), label, font=fl, fill=rgb(C["label_text"]))
        boxes.append({"kind": "label", "text": label,
                      "box": [lx / W, label_top / H, (lx + band_w) / W, (label_top + band_h) / H],
                      "fill": C["label_text"].lower(), "stroke": False, "stroke_color": None,
                      "band": C["label_band"].lower()})
    for i, ((t, f, sw, xy, box), fc, bgl) in enumerate(zip(placed, fills, bgs)):
        off = max(3, sw // 2)
        d.text((xy[0] + off, xy[1] + off), t, font=f, fill=(0, 0, 0), stroke_width=sw, stroke_fill=(0, 0, 0))
        d.text(xy, t, font=f, fill=fc, stroke_width=sw, stroke_fill=rgb(C["headline_stroke"]))
        boxes.append({"kind": "headline", "text": t, "line": i + 1, "punch": i == len(lines) - 1,
                      "box": [box[0] / W, box[1] / H, box[2] / W, box[3] / H],
                      "fill": "#%02x%02x%02x" % fc, "stroke": True, "stroke_color": C["headline_stroke"].lower(),
                      "bg_lum": round(bgl, 4), "shade": round(alpha, 2)})
    return canvas


# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("spec")
    ap.add_argument("--out")
    ap.add_argument("--style", default=str(HERE.parent / "style.json"))
    ap.add_argument("--background", help="full-frame picture made elsewhere (AI); text and brand go on top")
    a = ap.parse_args()
    spec_path = Path(a.spec).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    st = json.loads(Path(a.style).read_text(encoding="utf-8"))
    C, S, G, R = st["colors"], st["sizes"], st["image"], st["rules"]
    W, H = st["canvas"]
    layout = spec.get("layout", "left")
    if layout not in ("left", "right", "center", "split"):
        sys.exit(f"unknown layout {layout}")
    background = a.background or spec.get("background")
    headline = headline_lines(spec)
    text_key = "headline" if headline else "title"
    for k in ((text_key,) if background else ("image", "subject", text_key)):
        if k not in spec:
            sys.exit(f"spec needs '{k}' (or 'headline')" if k == "title" else f"spec needs '{k}'")
    if headline:  # brighter frame: the text gets its own local shade instead
        G = {**G, **st["headline"]["image"]}
    if layout == "split" and not background and not ("image2" in spec and "subject2" in spec):
        sys.exit("split layout needs image2 and subject2")
    if layout == "center" and spec.get("hook") and not headline:
        sys.exit("the centre layout is title-only (the picture is the hook); use left/right/split for a hook line")
    mood = spec.get("mood", "neutral")
    for m in (mood, spec.get("mood2", mood)):
        if m not in G["moods"]:
            sys.exit(f"unknown mood {m}; choose from {', '.join(G['moods'])}")
    out = Path(a.out).resolve() if a.out else spec_path.with_suffix(".jpg")
    out.parent.mkdir(parents=True, exist_ok=True)
    img1 = (spec_path.parent / spec["image"]).resolve() if spec.get("image") else None

    # ---- picture: subject zone opposite the text, spotlight + mood grade
    margin = int(W * R["safe_margin_ratio"] * 1.15)
    subject_source = "photo"
    subjects = []
    context = []
    cut = SPLIT_CUT
    if background:
        bg = Path(background)
        bg = bg if bg.is_absolute() or bg.exists() else (spec_path.parent / bg)
        pic = cover(Image.open(bg.resolve()).convert("RGB"), W, H)
        px = lambda b: (b[0] * W, b[1] * H, b[2] * W, b[3] * H)  # noqa: E731
        marked = spec.get("ai_subject")
        if marked:
            boxes_ai = marked if isinstance(marked[0], (list, tuple)) else [marked]
            if not all(len(b) == 4 and 0 <= b[0] < b[2] <= 1 and 0 <= b[1] < b[3] <= 1 for b in boxes_ai):
                sys.exit("ai_subject: [x0, y0, x1, y1] as fractions of the picture (0-1), or a list of such boxes")
            subjects = [px(b) for b in boxes_ai]
            subject_source = "ai_subject"
        else:
            subjects = [px(AI_BOXES[layout]["subject"])]
            subject_source = "sketch"
        context = [px(AI_BOXES[layout]["context"])] if "context" in AI_BOXES[layout] else []
    elif layout == "split":
        # Story by juxtaposition: the subject panel (left) against a context panel (right) that
        # carries the text. A gold diagonal — the channel's "cut" — separates them.
        left, b1 = render_panel(img1, spec["subject"], mood, (W * 0.02, H * 0.04, W * 0.46, H * 0.96), W, H, G)
        right, b2 = render_panel((spec_path.parent / spec["image2"]).resolve(), spec["subject2"],
                                 spec.get("mood2", mood), (W * 0.50, H * 0.04, W * 0.98, H * 0.96), W, H, G)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        xline = W * (cut[0] + (cut[1] - cut[0]) * yy / H)
        mask = np.clip((xx - xline) / 2 + 0.5, 0, 1)[..., None]
        pic = left * (1 - mask) + right * mask
        subjects, context = [b1], [b2]
    else:
        z = st["headline"]["subject_zone"] if headline else 0.42
        zone = {"left": (W * z, H * 0.04, W * 0.98, H * 0.96),
                "right": (W * 0.02, H * 0.04, W * (1 - z), H * 0.96),
                "center": (W * 0.12, H * 0.03, W * 0.88, H * 0.60)}[layout]
        pic, b1 = render_panel(img1, spec["subject"], mood, zone, W, H, G)
        subjects = [b1]
    # legibility shade where the text sits (never over the subject's centre)
    xs = np.linspace(0, 1, W, dtype=np.float32)
    ys = np.linspace(0, 1, H, dtype=np.float32)
    if headline:
        shade = np.ones((1, 1, 1), np.float32)  # local shade behind the text, added below
    elif layout == "left":
        shade = np.clip(0.30 + 0.70 * xs / 0.55, 0, 1)[None, :, None]
    elif layout in ("right", "split"):
        shade = np.clip(0.30 + 0.70 * (1 - xs) / 0.55, 0, 1)[None, :, None]
    else:  # centre: title at the bottom
        shade = np.clip(0.30 + 0.70 * (1 - ys) / 0.50, 0, 1)[:, None, None]
    pic = pic * shade
    canvas = Image.fromarray(np.clip(pic, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(canvas)
    if headline:
        boxes: list[dict] = []
        canvas = draw_headline_text(canvas, spec, headline, layout, st, margin, boxes)
        d = ImageDraw.Draw(canvas)
        if layout == "split":
            d.line([(W * cut[0], 0), (W * cut[1], H)], fill=rgb(C["cut_line"]), width=8)
        fb = font(st["fonts"]["brand"], S["brand"])
        bw = fb.getlength(st["channel"])
        # bottom of the text side, never the bottom-right duration corner
        bx, by = (margin, H - margin - S["brand"] - 8)
        if layout == "right":
            bx, by = W - margin - bw, int(H * 0.055) + S["label"] + 40
        d.text((bx, by), st["channel"], font=fb, fill=rgb(C["brand"]), stroke_width=3, stroke_fill=(0, 0, 0))
        bb = d.textbbox((bx, by), st["channel"], font=fb, stroke_width=3)
        boxes.append({"kind": "brand", "text": st["channel"], "box": [bb[0] / W, bb[1] / H, bb[2] / W, bb[3] / H],
                      "fill": C["brand"].lower(), "stroke": True, "stroke_color": "#000000"})
        save(canvas, out, st, {"spec": str(spec_path), "background": str(background) if background else None,
                               "layout": layout, "mood": mood, "style": "headline", "canvas": [W, H],
                               "subject_source": subject_source,
                               "subjects": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in subjects],
                               "context": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in context], "boxes": boxes})
        return
    if layout == "split":
        d.line([(W * cut[0], 0), (W * cut[1], H)], fill=rgb(C["cut_line"]), width=8)

    boxes = []
    text_w = W * {"left": 0.56, "right": 0.56, "split": 0.44, "center": 0.84}[layout]

    def ax(width):
        if layout == "center":
            return (W - width) / 2
        return margin if layout == "left" else W - margin - width

    def draw_text(text, f, xy, fill, stroke_w, stroke_fill, kind):
        d.text(xy, text, font=f, fill=fill, stroke_width=stroke_w, stroke_fill=stroke_fill)
        bb = d.textbbox(xy, text, font=f, stroke_width=stroke_w)
        boxes.append({"kind": kind, "text": text, "box": [bb[0] / W, bb[1] / H, bb[2] / W, bb[3] / H],
                      "fill": "#%02x%02x%02x" % fill, "stroke": stroke_w > 0,
                      "stroke_color": "#%02x%02x%02x" % stroke_fill if stroke_w > 0 else None})
        return bb

    def draw_line(text, f, y, fill, stroke_w, stroke_fill, kind):
        bb = d.textbbox((0, 0), text, font=f, stroke_width=stroke_w)
        return draw_text(text, f, (ax(bb[2] - bb[0]) - bb[0], y), fill, stroke_w, stroke_fill, kind)

    def fit(text, role, max_w, start, minimum, stroke_ratio):
        size = start
        while size > minimum:
            f = font(role, size)
            if f.getlength(text) + 2 * size * stroke_ratio <= max_w:
                return size
            size -= 4
        return minimum

    # ---- hook: one line, accent colour, gold cut line under it
    hook = spec.get("hook") or ""
    if isinstance(hook, list):
        hook = "".join(hook)
    hook_bottom = int(H * 0.05)
    if hook:
        fh = font(st["fonts"]["hook"], fit(hook, st["fonts"]["hook"], text_w, S["hook"], 40, 0.09))
        bb = draw_line(hook, fh, int(H * 0.06), rgb(C["hook_accent"]), max(4, fh.size // 11), (0, 0, 0), "hook")
        lw = int(W * 0.14)
        lx = ax(lw)
        ly = bb[3] + int(H * 0.018)
        d.rectangle([lx, ly, lx + lw, ly + 4], fill=rgb(C["cut_line"]))
        boxes.append({"kind": "cut_line", "text": "", "box": [lx / W, ly / H, (lx + lw) / W, (ly + 4) / H],
                      "fill": C["cut_line"].lower(), "stroke": False, "stroke_color": None})
        hook_bottom = ly + 4

    # ---- title block: biggest element, ends above the duration corner, shrinks before colliding
    title, acc = spec["title"], spec.get("title_accent") or ""
    bottom = int(H * (R["timestamp_zone"][1] - 0.03))
    size = fit(title, st["fonts"]["title"], text_w, S["title_max"], S["title_min"], 0.05)
    while True:
        ft = font(st["fonts"]["title"], size)
        fa = font(st["fonts"]["title"], int(size * S["title_accent_ratio"])) if acc else None
        sw_t, sw_a = max(6, ft.size // 22), (max(5, fa.size // 22) if fa else 0)
        tb = d.textbbox((0, 0), title, font=ft, stroke_width=sw_t)
        if fa:
            ab = d.textbbox((0, 0), acc, font=fa, stroke_width=sw_a)
            y_acc = bottom - ab[3]
            y_title = y_acc + ab[1] - int(H * 0.006) - tb[3]
        else:
            y_title = bottom - tb[3]
        if y_title + tb[1] >= hook_bottom + int(H * 0.03) or size <= S["title_min"]:
            break
        size -= 6
    draw_line(title, ft, y_title, rgb(C["title"]), sw_t, rgb(C["title_stroke"]), "title")
    if fa:
        draw_line(acc, fa, y_acc, rgb(C["title_accent"]), sw_a, rgb(C["title_accent_stroke"]), "title_accent")

    # ---- brand mark: top corner away from the hook (never bottom-right)
    fb = font(st["fonts"]["brand"], S["brand"])
    bw = fb.getlength(st["channel"])
    bx = margin if layout == "right" else W - margin - bw
    by = int(H * 0.055)
    if layout in ("center", "split"):  # top is taken by the hook / subject: mark goes bottom-left
        bx, by = margin, H - margin - S["brand"] - 8
    draw_text(st["channel"], fb, (bx, by), rgb(C["brand"]), 3, (0, 0, 0), "brand")

    save(canvas, out, st, {"spec": str(spec_path), "background": str(background) if background else None,
                           "layout": layout, "mood": mood, "style": "classic", "canvas": [W, H],
                           "subject_source": subject_source,
                           "subjects": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in subjects],
                           "context": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in context], "boxes": boxes})


def save(canvas: Image.Image, out: Path, st: dict, info: dict) -> None:
    """JPEG under YouTube's size limit, plus <out>.layout.json for check.py."""
    q = 92
    while True:
        buf = io.BytesIO()
        canvas.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
        if buf.tell() <= st["max_bytes"] or q <= 60:
            break
        q -= 4
    out.write_bytes(buf.getvalue())
    info["quality"] = q
    out.with_suffix(".layout.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{out}  ({buf.tell() / 1e6:.2f} MB, quality {q})")


if __name__ == "__main__":
    main()
