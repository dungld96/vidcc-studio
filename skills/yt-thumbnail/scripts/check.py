#!/usr/bin/env python3
"""Check a thumbnail against YouTube's requirements and the channel's legibility rules.

  python check.py <thumbnail.jpg> [--style ../style.json]

Hard requirements (YouTube Help: "Add video thumbnails"): 1280x720 (16:9, at least
640 px wide), JPG/PNG/GIF/BMP, at most 2 MB.
Channel rules (style.json "rules"): text inside the safe margin, nothing in the
bottom-right corner where YouTube overlays the duration, title/hook large enough to
read at phone size, text contrast, character budget.

Writes <thumbnail>.preview.png: the thumbnail at the sizes YouTube really shows it
(home 360x202, sidebar 168x94, search 246x138) on light and dark backgrounds — look
at it with the Read tool before choosing. Exit code 1 if a hard check fails.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent


def _ui_font(size):
    from PIL import ImageFont
    for p in ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "C:/Windows/Fonts/segoeui.ttf",
              "C:/Windows/Fonts/arial.ttf", "/System/Library/Fonts/Helvetica.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default(size=size)


def lum(rgb):
    c = np.asarray(rgb, dtype=np.float64) / 255.0
    c = np.where(c <= 0.03928, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def contrast(l1, l2):
    a, b = max(l1, l2), min(l1, l2)
    return (a + 0.05) / (b + 0.05)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--style", default=str(HERE.parent / "style.json"))
    a = ap.parse_args()
    path = Path(a.image).resolve()
    st = json.loads(Path(a.style).read_text(encoding="utf-8"))
    R = st["rules"]
    results: list[tuple[str, bool, str, bool]] = []  # name, ok, detail, hard

    def check(name, ok, detail, hard=False):
        results.append((name, bool(ok), detail, hard))

    im = Image.open(path)
    W, H = im.size
    size = path.stat().st_size
    check("Định dạng", im.format in ("JPEG", "PNG", "GIF", "BMP"), im.format, True)
    check("Kích thước 1280×720 (16:9)", (W, H) == tuple(st["canvas"]) and abs(W / H - 16 / 9) < 0.01, f"{W}×{H}", True)
    check("Dung lượng ≤ 2 MB", size <= st["max_bytes"], f"{size / 1e6:.2f} MB", True)

    lay_path = path.with_suffix(".layout.json")
    boxes = json.loads(lay_path.read_text(encoding="utf-8"))["boxes"] if lay_path.exists() else []
    if not boxes:
        check("Bố cục chữ", False, "không có .layout.json (chỉ kiểm tra được kỹ thuật)")
    arr = np.asarray(im.convert("RGB")).astype(np.float64)
    m = R["safe_margin_ratio"]
    tz = R["timestamp_zone"]
    chars = 0
    for b in [b for b in boxes if b["kind"] != "cut_line"]:
        x0, y0, x1, y1 = b["box"]
        label = f"{b['kind']} “{b['text']}”"
        if b["kind"] != "band":
            check(f"Lề an toàn: {label}", x0 >= m - 0.005 and y0 >= m - 0.005 and x1 <= 1 - m + 0.005 and y1 <= 1 - m + 0.005,
                  f"[{x0:.2f},{y0:.2f}–{x1:.2f},{y1:.2f}]")
        overlap = not (x1 <= tz[0] or x0 >= tz[2] or y1 <= tz[1] or y0 >= tz[3])
        check(f"Không đè góc thời lượng: {label}", not overlap, "góc phải dưới trống" if not overlap else "bị nhãn thời lượng che")
        if b["kind"] in ("title", "title_accent", "hook"):  # the band is texture, not meant to be read small
            chars += len(b["text"].replace(" ", ""))
        hr = y1 - y0
        if b["kind"] == "title":
            check(f"Tiêu đề đủ to trên điện thoại: {label}", hr >= R["min_title_height_ratio"], f"cao {hr:.0%} khung (≥ {R['min_title_height_ratio']:.0%})")
            check("Tiêu đề ngắn", len(b["text"]) <= R["title_max_chars"], f"{len(b['text'])} ký tự (≤ {R['title_max_chars']})")
        if b["kind"] == "hook":
            check(f"Hook đọc được: {label}", hr >= R["min_hook_height_ratio"], f"cao {hr:.0%} khung (≥ {R['min_hook_height_ratio']:.0%})")
            check(f"Hook ngắn: {label}", len(b["text"]) <= R["hook_max_chars_per_line"], f"{len(b['text'])} ký tự/dòng (≤ {R['hook_max_chars_per_line']})")
        # contrast: text colour vs the brightest 80th percentile of the background around the glyphs
        px0, py0, px1, py1 = int(x0 * W), int(y0 * H), int(x1 * W), int(y1 * H)
        region = arr[max(0, py0):py1, max(0, px0):px1]
        if region.size and b["kind"] != "band":
            fill = np.array([int(b["fill"][i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)
            dist = np.abs(region - fill).sum(axis=2)
            bgpx = region[dist > 120]  # pixels that are not the text fill
            if b.get("stroke_color"):
                # outlined text: the eye reads the fill against its own outline
                sc = np.array([int(b["stroke_color"][i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)
                c = contrast(float(lum(fill)), float(lum(sc)))
                check(f"Tương phản: {label}", c >= R["min_contrast"], f"{c:.1f}:1 so với viền chữ")
            elif len(bgpx):
                l_bg = float(np.percentile(lum(bgpx), 80))
                c = contrast(float(lum(fill)), l_bg)
                check(f"Tương phản: {label}", c >= R["min_contrast"], f"{c:.1f}:1 so với nền")
    # nothing may overlap anything else (text, the gold cut line, the brand mark)
    def inter(p, q):
        return not (p[2] <= q[0] or q[2] <= p[0] or p[3] <= q[1] or q[3] <= p[1])
    clash = [f"{b1['kind']}×{b2['kind']}" for i, b1 in enumerate(boxes) for b2 in boxes[i + 1:]
             if b1["kind"] != "band" and b2["kind"] != "band" and inter(b1["box"], b2["box"])
             and not (b1["kind"] == "title" and b2["kind"] == "title_accent")]
    check("Không có chữ chồng lên nhau", not clash, ", ".join(clash) or "các khối tách biệt")
    hooks = [b for b in boxes if b["kind"] == "hook"]
    check("Hook tối đa 2 dòng", len(hooks) <= R["hook_max_lines"], f"{len(hooks)} dòng")
    check("Tổng số chữ vừa phải", chars <= R["total_max_chars"], f"{chars} ký tự (≤ {R['total_max_chars']})")
    mean_l = float(lum(arr).mean())
    check("Không quá tối khi thu nhỏ", mean_l >= 0.05, f"độ sáng trung bình {mean_l:.2f}")

    # ---- preview sheet at real YouTube display sizes, light + dark UI
    sizes = [(360, 202, "Trang chủ"), (246, 138, "Tìm kiếm"), (168, 94, "Gợi ý bên cạnh")]
    COLW = 900
    sheet = Image.new("RGB", (2 * COLW, 300), (255, 255, 255))
    sheet.paste(Image.new("RGB", (COLW, 300), (15, 15, 15)), (COLW, 0))
    dr = ImageDraw.Draw(sheet)
    label_font = _ui_font(16)
    for col, (bgc, fg) in enumerate((((255, 255, 255), (30, 30, 30)), ((15, 15, 15), (230, 230, 230)))):
        x = col * COLW + 20
        for w, h, label in sizes:
            t = im.convert("RGB").resize((w, h), Image.LANCZOS)
            tz_draw = ImageDraw.Draw(t)
            tz_draw.rounded_rectangle([w - 44, h - 22, w - 5, h - 6], 3, fill=(0, 0, 0))  # fake duration badge
            tz_draw.text((w - 40, h - 21), "45:21", fill=(255, 255, 255))
            sheet.paste(t, (x, 40))
            dr.text((x, 40 + h + 8), f"{label} {w}×{h}", fill=fg, font=label_font)
            x += w + 24
    prev = path.with_suffix(".preview.png")
    sheet.save(prev)

    hard_fail = any(not ok and hard for _, ok, _, hard in results)
    for name, ok, detail, hard in results:
        print(f"{'✓' if ok else ('✗' if hard else '!')} {name}: {detail}")
    print(f"\nXem trước: {prev}")
    print("KẾT QUẢ: " + ("KHÔNG ĐẠT (lỗi bắt buộc)" if hard_fail else
                         "ĐẠT" if all(ok for _, ok, _, _ in results) else "ĐẠT, có cảnh báo (!)"))
    sys.exit(1 if hard_fail else 0)


if __name__ == "__main__":
    main()
