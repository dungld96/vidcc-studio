#!/usr/bin/env python3
"""Make a 1280x720 YouTube thumbnail from a JSON spec.

  python thumbnail.py <project> [--spec work/thumbnail.json]

thumbnail.json:
  {"background": "work/assets/commons/tsushima_xxx.jpg", "align": "right",
   "lines": [
     {"text": "勝ったのに、", "size": 64, "color": "#ffffff", "font": "sans", "y": 40},
     {"text": "なぜ国民は怒ったのか", "size": 64, "color": "#ffd600", "font": "sans", "y": 120},
     {"text": "日露戦争", "size": 170, "color": "#ffffff", "stroke": "#780000", "font": "serif", "y": 300},
     {"text": "の真実", "size": 130, "color": "#e6281e", "stroke": "#ffffff", "font": "serif", "y": 500}],
   "footer": "大国ロシアに挑んだ明治日本 ― その勝利の代償"}
"align" is which side of the background image to keep visible.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import font, project_from_argv, read_json  # noqa: E402


def rgb(c, d=(255, 255, 255)):
    if not c:
        return d
    c = c.lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--spec", default="work/thumbnail.json")
    a = ap.parse_args()
    import numpy as np
    from PIL import Image, ImageDraw, ImageEnhance
    p = project_from_argv([sys.argv[0], a.project])
    spec = read_json(p.abs(a.spec))
    if not spec:
        sys.exit(f"no spec at {a.spec}")
    W, H = 1280, 720
    bg = Image.open(p.abs(spec["background"])).convert("RGB")
    s = max(W / bg.width, H / bg.height)
    bg = bg.resize((int(bg.width * s) + 1, int(bg.height * s) + 1), Image.LANCZOS)
    x0 = {"left": 0, "center": (bg.width - W) // 2}.get(spec.get("align", "right"), bg.width - W)
    bg = bg.crop((x0, (bg.height - H) // 2, x0 + W, (bg.height - H) // 2 + H))
    bg = ImageEnhance.Brightness(ImageEnhance.Color(bg).enhance(0.75)).enhance(0.8)
    arr = np.asarray(bg).astype(float) * np.clip(np.linspace(0.12, 1.1, W), 0, 1)[None, :, None]
    bg = Image.fromarray(arr.clip(0, 255).astype("uint8"))
    d = ImageDraw.Draw(bg)
    for ln in spec.get("lines", []):
        sz = int(ln.get("size", 64))
        d.text((ln.get("x", 50), ln.get("y", 40)), ln["text"], font=font(ln.get("font", "sans"), sz), fill=rgb(ln.get("color")),
               stroke_width=max(4, sz // 22), stroke_fill=rgb(ln.get("stroke"), (0, 0, 0)))
    if spec.get("footer"):
        d.rectangle([0, H - 62, W, H], fill=(0, 0, 0))
        d.text((40, H - 54), spec["footer"], font=font("serif", 40), fill=(220, 190, 120))
    out = p.output / "thumbnail.jpg"
    bg.save(out, quality=92)
    print(p.rel(out))


if __name__ == "__main__":
    main()
