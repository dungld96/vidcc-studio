#!/usr/bin/env python3
"""Render a channel-styled YouTube thumbnail from a small JSON spec.

  python make.py <spec.json> [--out thumbnail.jpg] [--style ../style.json]
  python make.py <spec.json> --background ai.png --out thumbnail_ai_1.jpg

Spec (paths relative to the spec file; boxes are fractions of the source image):
  {
    "layout": "left",                  # text side: left | right | split | center (title only)
    "image": "togo.jpg",
    "subject": [0.28, 0.02, 0.72, 0.55],   # box around the ONE thing the eye must land on
    "mood": "victory",                 # tragic | victory | mystery | fear | neutral
    "image2": "riot.jpg", "subject2": [0.1, 0.35, 0.9, 0.95], "mood2": "tragic",   # split: context panel
    "hook": "勝ったのに、なぜ？",           # ONE short line: the question the picture raises
    "title": "日露戦争",                 # the topic, huge
    "title_accent": "の真実"             # optional angle, 2-4 chars
  }

The subject is zoomed to fill its zone, kept bright and warm, while the rest of the frame is
darkened, desaturated and tinted by the mood (warm/cool and light/dark contrast). Text is
placed from real ink boxes, shrinks instead of colliding, and never enters YouTube's duration
corner. Writes the JPEG (under the size limit) and <out>.layout.json for check.py.

--background: the picture was made elsewhere (an image-generation AI, from prompt.py's
prompt, which asks for the subject inside AI_BOXES). It is cover-fitted as is, and the same
legibility shade, cut line, text and brand mark are drawn on top, so the result is still
in the channel's style and goes through check.py like any other thumbnail.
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
    for k in (("title",) if background else ("image", "subject", "title")):
        if k not in spec:
            sys.exit(f"spec needs '{k}'")
    if layout == "split" and not background and not ("image2" in spec and "subject2" in spec):
        sys.exit("split layout needs image2 and subject2")
    if layout == "center" and spec.get("hook"):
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
    subjects = []
    context = []
    cut = SPLIT_CUT
    if background:
        bg = Path(background)
        bg = bg if bg.is_absolute() or bg.exists() else (spec_path.parent / bg)
        pic = cover(Image.open(bg.resolve()).convert("RGB"), W, H)
        px = lambda b: (b[0] * W, b[1] * H, b[2] * W, b[3] * H)  # noqa: E731
        subjects = [px(AI_BOXES[layout]["subject"])]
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
        zone = {"left": (W * 0.42, H * 0.04, W * 0.98, H * 0.96),
                "right": (W * 0.02, H * 0.04, W * 0.58, H * 0.96),
                "center": (W * 0.12, H * 0.03, W * 0.88, H * 0.60)}[layout]
        pic, b1 = render_panel(img1, spec["subject"], mood, zone, W, H, G)
        subjects = [b1]
    # legibility shade where the text sits (never over the subject's centre)
    xs = np.linspace(0, 1, W, dtype=np.float32)
    ys = np.linspace(0, 1, H, dtype=np.float32)
    if layout == "left":
        shade = np.clip(0.30 + 0.70 * xs / 0.55, 0, 1)[None, :, None]
    elif layout in ("right", "split"):
        shade = np.clip(0.30 + 0.70 * (1 - xs) / 0.55, 0, 1)[None, :, None]
    else:  # centre: title at the bottom
        shade = np.clip(0.30 + 0.70 * (1 - ys) / 0.50, 0, 1)[:, None, None]
    pic = pic * shade
    canvas = Image.fromarray(np.clip(pic, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(canvas)
    if layout == "split":
        d.line([(W * cut[0], 0), (W * cut[1], H)], fill=rgb(C["cut_line"]), width=8)

    boxes: list[dict] = []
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

    # ---- save under the size limit
    q = 92
    while True:
        buf = io.BytesIO()
        canvas.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
        if buf.tell() <= st["max_bytes"] or q <= 60:
            break
        q -= 4
    out.write_bytes(buf.getvalue())
    info = {"spec": str(spec_path), "background": str(background) if background else None, "layout": layout, "mood": mood, "quality": q, "canvas": [W, H],
            "subjects": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in subjects],
            "context": [[b[0] / W, b[1] / H, b[2] / W, b[3] / H] for b in context], "boxes": boxes}
    out.with_suffix(".layout.json").write_text(json.dumps(info, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{out}  ({buf.tell() / 1e6:.2f} MB, quality {q})")


if __name__ == "__main__":
    main()
