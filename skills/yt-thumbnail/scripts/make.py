#!/usr/bin/env python3
"""Render a channel-styled YouTube thumbnail from a small JSON spec.

  python make.py <spec.json> [--out output/thumbnail.jpg] [--style ../style.json]

spec.json (paths relative to the spec file):
  {
    "image": "../work/assets/commons/tsushima_x.png",  # hero image (person / dramatic scene)
    "focus": [0.75, 0.45],          # point of the image that must stay visible (0..1)
    "layout": "left",               # text side: left | right | center
    "hook": ["勝ったのに、", "なぜ国民は怒ったのか"],   # 1-2 short lines (question / tension)
    "hook_accent": 1,               # index of the hook line drawn in the accent colour (or null)
    "title": "日露戦争",             # the topic, huge (<= 6 chars)
    "title_accent": "の真実",        # optional accent part on its own line (<= 4 chars)
    "band": "大国ロシアに挑んだ明治日本 ― その勝利の代償"   # optional bottom band
  }

Writes the JPEG (1280x720, quality lowered until it is under the size limit) and
<out>.layout.json with every text box, which check.py uses.
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFont

HERE = Path(__file__).resolve().parent
FONT_CANDIDATES = {
    "serif": [os.environ.get("VIDCC_FONT_SERIF", ""), "{toolkit}/fonts/NotoSerifJP-Bold.otf",
              "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", "C:/Windows/Fonts/NotoSerifJP-Bold.otf",
              "C:/Windows/Fonts/yumindb.ttf", "C:/Windows/Fonts/YuMincho.ttc", "C:/Windows/Fonts/msmincho.ttc",
              "/System/Library/Fonts/ヒラギノ明朝 ProN.ttc"],
    "sans": [os.environ.get("VIDCC_FONT_SANS", ""), "{toolkit}/fonts/NotoSansJP-Bold.otf",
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


def cover(im: Image.Image, W: int, H: int, focus: tuple[float, float]) -> Image.Image:
    s = max(W / im.width, H / im.height)
    im = im.resize((int(im.width * s) + 1, int(im.height * s) + 1), Image.LANCZOS)
    fx, fy = focus
    x0 = int(min(max(fx * im.width - W / 2, 0), im.width - W))
    y0 = int(min(max(fy * im.height - H / 2, 0), im.height - H))
    return im.crop((x0, y0, x0 + W, y0 + H))


def fit(text: str, role: str, max_w: float, start: int, minimum: int, stroke_ratio: float) -> ImageFont.FreeTypeFont:
    size = start
    while size > minimum:
        f = font(role, size)
        if f.getlength(text) + 2 * size * stroke_ratio <= max_w:
            return f
        size -= 4
    return font(role, minimum)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("spec")
    ap.add_argument("--out")
    ap.add_argument("--style", default=str(HERE.parent / "style.json"))
    a = ap.parse_args()
    spec_path = Path(a.spec).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    st = json.loads(Path(a.style).read_text(encoding="utf-8"))
    C, S, I = st["colors"], st["sizes"], st["image"]
    W, H = st["canvas"]
    layout = spec.get("layout", "left")
    out = Path(a.out).resolve() if a.out else spec_path.with_suffix(".jpg")
    out.parent.mkdir(parents=True, exist_ok=True)

    # ---- hero image: cover-crop around the focus point, muted, shaded on the text side
    img_path = (spec_path.parent / spec["image"]).resolve()
    bg = cover(Image.open(img_path).convert("RGB"), W, H, tuple(spec.get("focus", [0.5, 0.5])))
    bg = ImageEnhance.Brightness(ImageEnhance.Color(bg).enhance(I["saturation"])).enhance(I["brightness"])
    a_arr = np.asarray(bg).astype(np.float32)
    x = np.linspace(0, 1, W)
    if layout == "left":
        shade = np.clip(I["text_side_shade"] + (1 - I["text_side_shade"]) * x / I["shade_end"], 0, 1.1)
    elif layout == "right":
        shade = np.clip(I["text_side_shade"] + (1 - I["text_side_shade"]) * (1 - x) / I["shade_end"], 0, 1.1)
    else:
        shade = np.full(W, 0.58)
    a_arr *= shade[None, :, None]
    canvas = Image.fromarray(np.clip(a_arr, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(canvas)
    boxes: list[dict] = []

    margin = int(W * 0.04)
    band_h = S["band_height"] if spec.get("band") else 0
    text_w = W * (0.58 if layout != "center" else 0.86)
    x_left = margin if layout != "right" else W - margin - text_w

    def ink(text, f, stroke_w):
        """(width, left offset) of the inked text including its outline."""
        bb = d.textbbox((0, 0), text, font=f, stroke_width=stroke_w)
        return bb[2] - bb[0], bb[0]

    def draw_line(text, f, y, fill, stroke_w, stroke_fill, kind):
        w, off = ink(text, f, stroke_w)
        return draw_text(text, f, (ax(w) - off, y), fill, stroke_w, stroke_fill, kind)

    def draw_text(text, f, xy, fill, stroke_w, stroke_fill, kind, anchor="la"):
        d.text(xy, text, font=f, fill=fill, stroke_width=stroke_w, stroke_fill=stroke_fill, anchor=anchor)
        bb = d.textbbox(xy, text, font=f, stroke_width=stroke_w, anchor=anchor)
        boxes.append({"kind": kind, "text": text, "box": [bb[0] / W, bb[1] / H, bb[2] / W, bb[3] / H],
                      "fill": "#%02x%02x%02x" % fill, "stroke": stroke_w > 0,
                      "stroke_color": "#%02x%02x%02x" % stroke_fill if stroke_w > 0 else None})
        return bb

    def ax(width):  # x for a line of given width
        if layout == "center":
            return (W - width) / 2
        return x_left if layout == "left" else W - margin - width

    # ---- hook (top)
    y = int(H * 0.06)
    hook = spec.get("hook") or []
    for i, line in enumerate(hook):
        f = fit(line, st["fonts"]["hook"], text_w, S["hook"], 44, 0.09)
        col = rgb(C["hook_accent"] if spec.get("hook_accent") == i else C["hook"])
        bb = draw_line(line, f, y, col, max(4, f.size // 11), (0, 0, 0), "hook")
        y = bb[3] + int(H * 0.012)
    hook_bottom = int(H * 0.05)
    if hook:  # gold "cut" line under the hook (channel motif)
        lw = int(W * 0.16)
        lx = ax(lw)
        d.rectangle([lx, y + 6, lx + lw, y + 10], fill=rgb(C["cut_line"]))
        hook_bottom = y + 10
        boxes.append({"kind": "cut_line", "text": "", "box": [lx / W, (y + 6) / H, (lx + lw) / W, (y + 10) / H],
                      "fill": C["cut_line"].lower(), "stroke": False, "stroke_color": None})

    # ---- title block (lower third, above the band and the duration badge)
    # Positions come from the real ink boxes (outline + descenders). If the block would touch
    # the hook, the title shrinks step by step (never below title_min).
    title, acc = spec["title"], spec.get("title_accent") or ""
    bottom = min(H - band_h - int(H * 0.05), int(H * (st["rules"]["timestamp_zone"][1] - 0.03)))
    size = fit(title, st["fonts"]["title"], text_w, S["title_max"], S["title_min"], 0.05).size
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

    # ---- brand mark (top corner opposite the text; never bottom-right)
    fb = font(st["fonts"]["brand"], S["brand"])
    bw = fb.getlength(st["channel"])
    bx = W - margin - bw if layout != "right" else margin
    if layout == "center":
        bx = W - margin - bw
    draw_text(st["channel"], fb, (bx, int(H * 0.055)), rgb(C["brand"]), 3, (0, 0, 0), "brand")
    d.rectangle([bx, int(H * 0.055) + S["brand"] + 10, bx + bw, int(H * 0.055) + S["brand"] + 12], fill=rgb(C["cut_line"]))

    # ---- bottom band (left part only: YouTube draws the duration bottom-right)
    if spec.get("band"):
        d.rectangle([0, H - band_h, W, H], fill=rgb(C["band_bg"]))
        fband = fit(spec["band"], st["fonts"]["band"], W * 0.74, S["band"], 26, 0)
        draw_text(spec["band"], fband, (margin, H - band_h / 2), rgb(C["band_text"]), 0, (0, 0, 0), "band", anchor="lm")

    # ---- save under the size limit
    q = 92
    while True:
        buf = io.BytesIO()
        canvas.save(buf, "JPEG", quality=q, optimize=True, progressive=True)
        if buf.tell() <= st["max_bytes"] or q <= 60:
            break
        q -= 4
    out.write_bytes(buf.getvalue())
    layout_info = {"spec": str(spec_path), "image": str(img_path), "layout": layout, "quality": q,
                   "canvas": [W, H], "band_height": band_h / H, "boxes": boxes}
    out.with_suffix(".layout.json").write_text(json.dumps(layout_info, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{out}  ({buf.tell() / 1e6:.2f} MB, quality {q})")


if __name__ == "__main__":
    main()
