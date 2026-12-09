#!/usr/bin/env python3
"""Check a thumbnail against YouTube's requirements and the rules of the channel's profile.

  python check.py <thumbnail.jpg> [--style <channel profile>/style.json]

The profile is the one make.py drew the thumbnail with (named in <thumbnail>.layout.json), unless
--style names another; text is counted in the channel's unit (characters or words, thumbprofile.py).

✗ = YouTube hard requirement (1280x720 16:9, JPG/PNG/GIF/BMP, ≤ 2 MB) — exit code 1.
! = channel rule: text (headline: 1-2 lines, the biggest text, few characters, standing out
    from the picture behind it; label short; or the older hook + title; safe margin, nothing
    in the bottom-right duration corner, no overlaps), facts (every number in the headline is
    listed in the spec's "facts", and each fact is found in the project's subtitles/script), words
    (when output/title.txt exists: the hook says nothing the YouTube title says, the topic aside) and
    picture (one large subject, brighter than its surroundings, frame not too dark).

Writes <thumbnail>.preview.png: the image at YouTube's display sizes (360x202 home,
246x138 search, 168x94 sidebar) on light and dark UI with a duration badge, plus a
"squint" version (blurred, tiny) that shows what dominates at a glance.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import thumbprofile as P  # noqa: E402


def lum(rgb):
    c = np.asarray(rgb, dtype=np.float64) / 255.0
    c = np.where(c <= 0.03928, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def ratio(l1, l2):
    return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)


def hexrgb(h):
    return np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)


def project_text(st: dict, spec: Path) -> tuple[str, list[str]]:
    """Subtitles and script of the project the spec belongs to (input/*.srt|txt|md)."""
    for parent in spec.parents:
        inp = parent / "input"
        if inp.is_dir():
            files = [f for ext in ("*.srt", "*.vtt", "*.txt", "*.md") for f in sorted(inp.rglob(ext))]
            text = ""
            for f in files:
                try:
                    text += f.read_text(encoding="utf-8-sig", errors="ignore") + "\n"
                except OSError:
                    pass
            return P.norm(st, text), [f.name for f in files]
    return "", []


def ui_font(size):
    for p in ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "C:/Windows/Fonts/segoeui.ttf",
              "C:/Windows/Fonts/arial.ttf", "/System/Library/Fonts/Helvetica.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default(size=size)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--style", help="the channel's profile (default: the one make.py used)")
    a = ap.parse_args()
    path = Path(a.image).resolve()
    lay_path = path.with_suffix(".layout.json")
    lay = json.loads(lay_path.read_text(encoding="utf-8")) if lay_path.exists() else {}
    used = lay.get("profile") if lay.get("profile") and Path(lay["profile"]).is_file() else None
    st = P.load(P.find(path, a.style or used))
    R, T = st["rules"], st["text"]
    norm = lambda t: P.norm(st, t)  # noqa: E731
    unit = P.unit(st)
    # older hook/title thumbnails: Japanese counts every character, punctuation included (as it always did)
    n_classic = (lambda t: len(t)) if T["count"] == "chars" else (lambda t: P.count(st, t))  # noqa: E731
    results: list[tuple[str, bool, str, bool]] = []

    def check(name, ok, detail, hard=False):
        results.append((name, bool(ok), detail, hard))

    # ---- YouTube hard requirements
    im = Image.open(path)
    W, H = im.size
    size = path.stat().st_size
    check("Định dạng", im.format in ("JPEG", "PNG", "GIF", "BMP"), str(im.format), True)
    check("Kích thước 1280×720 (16:9)", (W, H) == tuple(st["canvas"]), f"{W}×{H}", True)
    check("Dung lượng ≤ 2 MB", size <= st["max_bytes"], f"{size / 1e6:.2f} MB", True)

    boxes = lay.get("boxes", [])
    if not lay:
        check("Bố cục", False, "không có .layout.json (ảnh không dựng bằng make.py)")
    elif lay.get("profile_digest") and not a.style and lay["profile_digest"] != st["_digest"]:
        check("Dựng theo hồ sơ thumbnail hiện tại", False, "hồ sơ của kênh đã đổi sau khi dựng ảnh này: chạy lại make.py với spec của nó")
    arr = np.asarray(im.convert("RGB")).astype(np.float64)
    L = lum(arr)
    m, tz = R["safe_margin_ratio"], R["timestamp_zone"]

    def inter(p, q):
        return not (p[2] <= q[0] or q[2] <= p[0] or p[3] <= q[1] or q[3] <= p[1])

    # ---- text
    texts = [b for b in boxes if b["kind"] != "cut_line"]
    for b in texts:
        x0, y0, x1, y1 = b["box"]
        label = f"{b['kind']} “{b['text']}”"
        check(f"Lề an toàn: {label}", x0 >= m - 0.005 and y0 >= m - 0.005 and x1 <= 1 - m + 0.005 and y1 <= 1 - m + 0.005,
              f"[{x0:.2f},{y0:.2f}–{x1:.2f},{y1:.2f}]")
        check(f"Góc thời lượng trống: {label}", not inter(b["box"], tz), "không bị che" if not inter(b["box"], tz) else "bị nhãn thời lượng che")
        if b.get("stroke_color"):
            c = ratio(float(lum(hexrgb(b["fill"]))), float(lum(hexrgb(b["stroke_color"]))))
            check(f"Tương phản: {label}", c >= R["min_contrast"], f"{c:.1f}:1 so với viền")
        if b.get("band"):
            c = ratio(float(lum(hexrgb(b["fill"]))), float(lum(hexrgb(b["band"]))))
            check(f"Tương phản: {label}", c >= R["min_contrast"], f"{c:.1f}:1 so với dải nền")
        if "bg_lum" in b:
            c = ratio(float(lum(hexrgb(b["fill"]))), b["bg_lum"])
            check(f"Chữ nổi trên ảnh: {label}", c >= R["min_text_bg_contrast"],
                  f"{c:.1f}:1 so với ảnh phía sau (≥ {R['min_text_bg_contrast']}; vùng tối sau chữ {b.get('shade', 0):.0%})")
    clash = [f"{p['kind']}×{q['kind']}" for i, p in enumerate(boxes) for q in boxes[i + 1:]
             if inter(p["box"], q["box"]) and {p["kind"], q["kind"]} != {"title", "title_accent"}]
    check("Không có chữ chồng nhau", not clash, ", ".join(clash) or "các khối tách biệt")
    if texts:   # 3.5: a font without a glyph draws a box (or drops a Vietnamese tone mark)
        lost: dict[str, str] = {}
        for b in texts:
            role = st["fonts"].get(b["kind"])
            for ch in (P.missing_glyphs(st, role, b["text"]) if role else []):
                lost.setdefault(ch, b["kind"])
        check("Font có đủ ký tự", not lost, "mọi ký tự đều có trong font" if not lost else
              "font thiếu: " + " ".join(f"“{c}” ({k})" for c, k in lost.items()) + " — đổi font trong hồ sơ thumbnail của kênh")
    headline_style = lay.get("style") == "headline"
    if headline_style:
        hl = [b for b in texts if b["kind"] == "headline"]
        labels = [b for b in texts if b["kind"] == "label"]
        check("Headline 1–2 dòng", 1 <= len(hl) <= R["headline_max_lines"], f"{len(hl)} dòng")
        for b in hl:
            n = P.count(st, b["text"])
            check(f"Dòng {b.get('line', '?')} ngắn", n <= T["line_max"], f"{n} {unit} (≤ {T['line_max']})")
        total = sum(P.count(st, b["text"]) for b in hl)
        check("Ít chữ (một thông điệp)", total <= T["headline_max"], f"headline {total} {unit} (≤ {T['headline_max']})")
        punch = [b for b in hl if b.get("punch")]
        for b in punch:
            h = b["box"][3] - b["box"][1]
            check("Dòng chốt là chữ lớn nhất, đọc được ở 168 px", h >= R["min_headline_height_ratio"]
                  and all(h >= (o["box"][3] - o["box"][1]) - 1e-6 for o in texts), f"cao {h:.0%} khung")
        for b in labels:
            n = P.count(st, b["text"])
            check("Nhãn chủ đề ngắn", n <= T["label_max"], f"{n} {unit} (≤ {T['label_max']})")
        # facts: numbers in the headline must come from the video, not from memory
        spec_path = Path(lay.get("spec") or "")
        spec = {}
        if spec_path.is_file():
            try:
                spec = json.loads(spec_path.read_text(encoding="utf-8"))
            except ValueError:
                spec = {}
        facts = [f.get("text", "") if isinstance(f, dict) else str(f) for f in spec.get("facts") or []]
        nums = re.findall(r"\d+(?:\.\d+)?", norm("".join(b["text"] for b in hl)))
        missing = [n for n in nums if not any(n in norm(f) for f in facts)]
        check("Con số trong headline có nguồn (facts)", not missing,
              "mọi con số có trong facts" if not missing else "thiếu nguồn cho " + "、".join(missing))
        if facts:
            corpus, files = project_text(st, spec_path) if spec_path.is_file() else ("", [])
            if not files:
                check("Facts có trong phụ đề/kịch bản", False, "không tìm thấy input/ của dự án để đối chiếu")
            else:
                absent = [f for f in facts if norm(f) not in corpus]
                check("Facts có trong phụ đề/kịch bản", not absent,
                      f"đối chiếu {len(files)} file" if not absent else "không thấy: " + "、".join(absent))
    by = {k: [b for b in texts if b["kind"] == k] for k in ("hook", "title", "title_accent")}
    if not headline_style:
        check("Một dòng hook", len(by["hook"]) <= 1, f"{len(by['hook'])} dòng")
    for b in by["hook"]:
        n = n_classic(b["text"])
        check("Hook ngắn", n <= T["hook_max"], f"{n} {unit} (≤ {T['hook_max']})")
        h = b["box"][3] - b["box"][1]
        check("Hook đọc được trên điện thoại", h >= R["min_hook_height_ratio"], f"cao {h:.0%} khung")
    for b in by["title"]:
        n = n_classic(b["text"])
        check("Tiêu đề ngắn", n <= T["title_max"], f"{n} {unit} (≤ {T['title_max']})")
        h = b["box"][3] - b["box"][1]
        check("Tiêu đề là chữ lớn nhất, đọc được ở 168 px", h >= R["min_title_height_ratio"], f"cao {h:.0%} khung")
    for b in by["title_accent"]:
        n = n_classic(b["text"])
        check("Phần nhấn ngắn", n <= T["title_accent_max"], f"{n} {unit}")
    # words: the hook and the YouTube title must not spend their room on the same words (title.py checks
    # the same from the title's side); the topic (label, the spec's "topic") is excused: search keywords
    title_txt = path.parent / "title.txt"
    words = P.thumb_words(lay_path) if title_txt.is_file() and lay_path.is_file() else None
    if words and words[0]:
        try:
            title = title_txt.read_text(encoding="utf-8").strip()
        except OSError:
            title = ""
        if title:
            same = P.shared_words(st["language"], words[0], title, words[1])
            check("Không trùng chữ với tiêu đề YouTube", not same,
                  "headline và tiêu đề nói hai điều khác nhau" if not same else
                  "cả hai đều nói: " + "、".join(f"“{w}”" for w in same) + " — đổi một bên (từ khoá chủ đề thì ghi vào \"topic\" của spec)")
    if not headline_style:
        readable = sum(P.count(st, b["text"]) for k in by for b in by[k])
        check("Ít chữ (một thông điệp)", readable <= T["readable_max"], f"{readable} {unit} cần đọc (≤ {T['readable_max']})")

    # ---- picture: one large subject that stands out
    subs = lay.get("subjects", [])
    if lay.get("subject_source") == "sketch":
        check("Vị trí chủ thể trên ảnh AI", False,
              "đang giả định theo bản phác; khoanh \"ai_subject\" trong spec để đo đúng chỗ (nút \"Nhờ agent khoanh nhân vật\")")
    if subs:
        k = len(subs)
        mask_s = np.zeros((H, W), bool)
        for i, sb in enumerate(subs):
            sx0, sy0, sx1, sy1 = (max(0, sb[0]), max(0, sb[1]), min(1, sb[2]), min(1, sb[3]))
            area, hgt = (sx1 - sx0) * (sy1 - sy0), sy1 - sy0
            tag = f" {i + 1}" if k > 1 else ""
            check(f"Chủ thể{tag} đủ lớn", area >= R["min_subject_area_ratio"] / k and hgt >= R["min_subject_height_ratio"],
                  f"{area:.0%} diện tích, cao {hgt:.0%} khung")
            mask_s[int(sy0 * H):int(sy1 * H), int(sx0 * W):int(sx1 * W)] = True
        mask_t = np.zeros((H, W), bool)
        for b in boxes:
            x0, y0, x1, y1 = b["box"]
            mask_t[int(y0 * H):int(y1 * H), int(x0 * W):int(x1 * W)] = True
        # the subject's core (inner 60 %) must stay visible: text may overlap its edges, not its centre
        for i, sb in enumerate(subs):
            cw, ch = (sb[2] - sb[0]) * 0.2, (sb[3] - sb[1]) * 0.2
            core = [sb[0] + cw, sb[1] + ch, sb[2] - cw, sb[3] - ch]
            hit = [b["text"] for b in texts if b["kind"] != "brand" and inter(b["box"], core)]
            check(f"Chữ không che chủ thể{' ' + str(i + 1) if k > 1 else ''}", not hit, "lõi chủ thể trống" if not hit else "bị che bởi " + "、".join(hit))
        l_sub = float(L[mask_s & ~mask_t].mean()) if (mask_s & ~mask_t).any() else 0.0
        rest = ~mask_s & ~mask_t
        l_bg = float(L[rest].mean()) if rest.any() else 0.0
        c = (l_sub + 0.05) / (l_bg + 0.05)
        need = R["min_subject_contrast_headline"] if headline_style else R["min_subject_contrast"]
        check("Chủ thể nổi bật so với nền", c >= need, f"sáng gấp {c:.1f} lần nền (≥ {need})")
    else:
        check("Chủ thể", False, "layout.json không có subjects")
    mean_l, hi_l = float(L.mean()), float(np.percentile(L, 98))
    check("Không quá tối trên giao diện tối", mean_l >= R["min_mean_luminance"], f"độ sáng trung bình {mean_l:.2f}")
    check("Có điểm sáng thu hút mắt", hi_l >= R["min_highlight_luminance"], f"vùng sáng nhất {hi_l:.2f}")

    # ---- preview sheet: real display sizes on light and dark UI + squint test
    COLW, sizes = 1080, [(360, 202, "Trang chủ"), (246, 138, "Tìm kiếm"), (168, 94, "Gợi ý"), (168, 94, "Nheo mắt")]
    sheet = Image.new("RGB", (2 * COLW, 290), (255, 255, 255))
    sheet.paste(Image.new("RGB", (COLW, 290), (15, 15, 15)), (COLW, 0))
    dr, uf = ImageDraw.Draw(sheet), ui_font(16)
    rgb_im = im.convert("RGB")
    for col, fg in enumerate(((30, 30, 30), (230, 230, 230))):
        x = col * COLW + 20
        for w, h, label in sizes:
            t = rgb_im.resize((w, h), Image.LANCZOS)
            if label == "Nheo mắt":
                t = t.filter(ImageFilter.GaussianBlur(3))
            else:
                td = ImageDraw.Draw(t)
                td.rounded_rectangle([w - 44, h - 22, w - 5, h - 6], 3, fill=(0, 0, 0))
                td.text((w - 40, h - 21), "45:21", fill=(255, 255, 255))
            sheet.paste(t, (x, 40))
            dr.text((x, 40 + h + 8), f"{label} {w}×{h}", fill=fg, font=uf)
            x += w + 24
    prev = path.with_suffix(".preview.png")
    sheet.save(prev)

    hard_fail = any(not ok and hard for _, ok, _, hard in results)
    for name, ok, detail, hard in results:
        print(f"{'✓' if ok else ('✗' if hard else '!')} {name}: {detail}")
    print(f"\nXem trước: {prev}")
    print("KẾT QUẢ: " + ("KHÔNG ĐẠT (lỗi bắt buộc)" if hard_fail else
                         "ĐẠT" if all(ok for _, ok, _, _ in results) else "CHƯA ĐẠT quy tắc kênh (!) — sửa spec rồi chạy lại"))
    sys.exit(1 if hard_fail else 0)


if __name__ == "__main__":
    main()
