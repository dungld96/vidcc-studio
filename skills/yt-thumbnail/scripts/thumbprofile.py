"""The channel's thumbnail profile (3.5): where it is, its defaults, its fonts, how its words are counted.

A profile is a folder with style.json (look, limits, fonts, image-AI wording) and guide.md (how this
channel writes its headlines). The app keeps one per channel (<channel>/thumbnail/) and copies it into
each project (<project>/channel/thumbnail/), so a thumbnail is always made and checked against the
project's own copy. The scripts find it in this order:

  1. --style <style.json>
  2. channel/thumbnail/style.json in a folder above the spec / image (the project's copy)
  3. the skill's Japanese template (profiles/ja), with no brand mark

make.py records the profile it used in <thumbnail>.layout.json, so check.py measures against the same one.
"""
from __future__ import annotations

import json
import os
import re
import sys
import unicodedata
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent
TEMPLATES = SKILL / "profiles"

# Fonts the app ships (toolkit/fonts, scripts/fonts.mjs), each with the system fonts tried after it.
BUNDLED = {
    "noto-serif-jp": ["{toolkit}/fonts/NotoSerifJP-Bold.ttf", "{toolkit}/fonts/NotoSerifJP-Bold.otf",
                      "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", "C:/Windows/Fonts/NotoSerifJP-Bold.otf",
                      "C:/Windows/Fonts/yumindb.ttf", "C:/Windows/Fonts/YuMincho.ttc", "C:/Windows/Fonts/msmincho.ttc",
                      "/System/Library/Fonts/ヒラギノ明朝 ProN.ttc"],
    "noto-sans-jp": ["{toolkit}/fonts/NotoSansJP-Bold.ttf", "{toolkit}/fonts/NotoSansJP-Bold.otf",
                     "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "C:/Windows/Fonts/NotoSansJP-Bold.otf",
                     "C:/Windows/Fonts/YuGothB.ttc", "C:/Windows/Fonts/meiryob.ttc", "C:/Windows/Fonts/msgothic.ttc",
                     "/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc"],
    "be-vietnam-pro": ["{toolkit}/fonts/BeVietnamPro-ExtraBold.ttf"],
    "noto-serif": ["{toolkit}/fonts/NotoSerif-Bold.ttf"],
}
# Face of a font collection (.ttc) to use for a language
TTC_FACE = {"ja": "JP", "zh": "SC", "ko": "KR"}

# What a style.json from before profiles (the 時代の断面 one) means, key by key
LEGACY_TEXT = {"headline_max": "headline_max_chars", "line_max": "headline_line_max_chars", "label_max": "label_max_chars",
               "hook_max": "hook_max_chars", "title_max": "title_max_chars", "title_accent_max": "title_accent_max_chars",
               "readable_max": "readable_max_chars"}
JA_AI = {"channel": "a Japanese history documentary channel", "language": "Japanese",
         "headline_font": "very bold Japanese sans-serif (Gothic)", "title_font": "very large bold Japanese serif (Mincho)",
         "quotes": ["「", "」"]}
LAYOUTS = ["left", "right", "split", "center"]


def find(near: Path | None, explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit).resolve()
    if near is not None:
        for parent in Path(near).resolve().parents:
            cand = parent / "channel" / "thumbnail" / "style.json"
            if cand.is_file():
                return cand
    return TEMPLATES / "ja" / "style.json"


def digest(path: Path) -> str:
    """What the profile says, for telling whether a thumbnail was made with the profile as it is now."""
    import hashlib
    return hashlib.sha1(Path(path).read_bytes()).hexdigest()[:16]


def load(path: Path) -> dict:
    """style.json with every key a script reads (older files get the values they always meant)."""
    st = json.loads(Path(path).read_text(encoding="utf-8"))
    st["_path"] = str(Path(path).resolve())
    st["_dir"] = str(Path(path).resolve().parent)
    st["_digest"] = digest(path)
    st.setdefault("channel", "")
    st.setdefault("language", "ja")
    st.setdefault("font_files", {"sans": "noto-sans-jp", "serif": "noto-serif-jp"})
    st.setdefault("layouts", list(LAYOUTS))
    st["motif"] = {"underline": True, **(st.get("motif") or {})}
    R = st["rules"]
    text = {"count": "chars"}
    text.update({k: R[old] for k, old in LEGACY_TEXT.items() if old in R})
    text.update(st.get("text") or {})
    st["text"] = text
    st["ai"] = {**JA_AI, **(st.get("ai") or {})} if st["language"] == "ja" else {
        "channel": "a history documentary channel", "language": "", "headline_font": "very bold sans-serif",
        "title_font": "very large bold serif", "quotes": ["“", "”"], **(st.get("ai") or {})}
    return st


# ----------------------------------------------------------------------------- fonts
def font_path(st: dict, role: str) -> tuple[str, str | None]:
    """(file, face tag for a .ttc) for 'sans' / 'serif'. VIDCC_FONT_SANS / VIDCC_FONT_SERIF win."""
    env = os.environ.get(f"VIDCC_FONT_{role.upper()}", "")
    if env and Path(env).exists():
        return env, TTC_FACE.get(st["language"])
    want = st["font_files"].get(role, "")
    tk = os.environ.get("VIDCC_TOOLKIT", str(SKILL.parent.parent / "toolkit"))
    cands = [c.replace("{toolkit}", tk) for c in BUNDLED[want]] if want in BUNDLED else [str(Path(st["_dir"]) / want)] if want else []
    for path in cands:
        if Path(path).exists():
            return path, TTC_FACE.get(st["language"])
    sys.exit(f"no {role} font found ({want or 'none set'}); set font_files.{role} in the channel's style.json "
             f"(one of {', '.join(BUNDLED)} or a font file next to it), or VIDCC_FONT_{role.upper()}")


_cache: dict = {}


def font(st: dict, role: str, size: int):
    from PIL import ImageFont
    path, face = font_path(st, role)
    key = (path, face, size)
    if key in _cache:
        return _cache[key]
    f = None
    if path.endswith(".ttc") and face:  # the face of the collection for the channel's language
        for i in range(16):
            try:
                g = ImageFont.truetype(path, size, index=i)
            except OSError:
                break
            if face in g.getname()[0]:
                f = g
                break
    f = f or ImageFont.truetype(path, size)
    _cache[key] = f
    return f


def missing_glyphs(st: dict, role: str, text: str) -> list[str]:
    """Characters of `text` the role's font has no glyph for (drawn as the font's 'missing' box)."""
    from PIL import Image, ImageDraw
    f = font(st, role, 48)

    def ink(ch: str) -> bytes:
        im = Image.new("L", (120, 90), 0)
        ImageDraw.Draw(im).text((10, 10), ch, font=f, fill=255)
        return im.tobytes()

    nothing = ink("\U0010FFFD")   # private use: no font has it
    out = []
    for ch in dict.fromkeys(unicodedata.normalize("NFC", text)):
        if ch.isspace() or unicodedata.category(ch).startswith("C"):
            continue
        if ink(ch) == nothing:
            out.append(ch)
    return out


# ----------------------------------------------------------------------------- words
JA_PUNCT = set(" 　、。，．,.!?！？…・「」『』（）()―ー-")
# a word: letters joined by ' or -, or a number with its separators (6,000 and 6.000 are one word)
WORD = re.compile(r"\d+(?:[.,]\d+)*[^\W\d_]*|[^\W_]+(?:['’\-][^\W_]+)*")


def count(st: dict, text: str) -> int:
    """How much there is to read: characters (ja, zh: punctuation not counted) or words (the rest)."""
    if st["text"]["count"] == "words":
        return len(WORD.findall(unicodedata.normalize("NFC", text)))
    return sum(ch not in JA_PUNCT for ch in text)


def unit(st: dict) -> str:
    return "từ" if st["text"]["count"] == "words" else "ký tự"


# ----------------------------------------------------------------------------- numbers in facts
KANJI_DIGIT = {"〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
KANJI_UNIT = {"十": 10, "百": 100, "千": 1000}


def kanji_number(run: str) -> str:
    """六 → 6, 六千 → 6000, 二十六 → 26, 一万二千 → 12000 (numbers written in kanji)."""
    total, block, digit = 0, 0, None
    for ch in run:
        if ch in KANJI_DIGIT:
            digit = KANJI_DIGIT[ch] if digit is None else digit * 10 + KANJI_DIGIT[ch]
        elif ch in KANJI_UNIT:
            block += (1 if digit is None else digit) * KANJI_UNIT[ch]
            digit = None
        elif ch == "万":
            total += (block + (digit or 0) or 1) * 10000
            block, digit = 0, None
    return str(total + block + (digit or 0))


def norm(st: dict, t: str) -> str:
    """For comparing facts with the subtitles: one spelling for every way a number is written.
    ja: full-width to ASCII, kanji numbers to digits (「六千人」, 「6,000人」, 「６０００人」 → 6000人).
    vi: 6.000 = 6000 and 6,5 = 6.5.  en and the rest: 6,000 = 6000. No spaces; Latin text in lower case."""
    t = unicodedata.normalize("NFC", t).translate({c: c - 0xFEE0 for c in range(0xFF01, 0xFF5F)})
    lang = st["language"]
    if lang in ("ja", "zh"):
        t = re.sub(r"[\s,，、]", "", t)
        return re.sub(r"[〇零一二三四五六七八九十百千万]+", lambda m: kanji_number(m.group()), t)
    if lang in ("vi", "de", "es", "fr", "it", "pt", "id"):   # 6.000 thousands, 6,5 decimals
        t = re.sub(r"(?<=\d)\.(?=\d{3}\b)", "", t)
        t = re.sub(r"(?<=\d),(?=\d)", ".", t)
    else:
        t = re.sub(r"(?<=\d),(?=\d{3}\b)", "", t)
    return re.sub(r"\s+", "", t).lower()
