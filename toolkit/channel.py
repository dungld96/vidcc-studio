#!/usr/bin/env python3
"""The channel assistant's draft (3.5 step 5): read it, change it one field at a time, check it, preview it.

  python channel.py <assistant_dir> show
  python channel.py <assistant_dir> set <field> (--value '<json or text>' | --file <path>) --by <source> [--note "why"]
  python channel.py <assistant_dir> keep <field> --by <source> [--note "why"]     (the value stays, its source is recorded)
  python channel.py <assistant_dir> check
  python channel.py <assistant_dir> preview
  python channel.py <assistant_dir> templates                                    (the production-style templates, JSON)
  python channel.py <assistant_dir> template <id> --by <source> [--note "why"]   (start the production style again from one)

<assistant_dir> is <channel>/assistant/: the assistant works there, on a draft of the channel that the human
reviews and, when it is complete, activates (the app copies it into the channel). The draft:

  draft/channel.json           name, language, defaults {brief, notes, title, mode, light, render, audio}
  draft/thumbnail/style.json   the thumbnail profile (skills/yt-thumbnail), guide.md next to it
  draft/style/style.json       the production style (toolkit/styles: look, music, sfx), guide.md next to it
  draft/sources.json           where every field's value came from: user | research | assumption | human
  draft/proposals.json         changes the assistant proposes to fields the human set by hand
  draft/preview.json           the sample thumbnails made with the draft profile and check.py's verdicts
  human.json                   the fields the human set by hand (written by the app only)

Fields: name language brief notes title mode light render audio brand colors fonts text layouts preview guide
look music sfx production.
Sources: user (the human answered a question), research (found out, say what in --note), assumption (the
assistant decided without being told: the human checks these first). `human` is the app's alone.

A field the human set by hand is never changed: `set` writes the value as a proposal instead (exit 3), which the
human accepts or rejects in the app.
`set language` / `keep language` also bring the thumbnail profile to the language: when its template changes (ja for
ja/zh/ko, en otherwise: `templateFor` in src/main/thumbprofile.ts), the profile's language parts start again from the
new template (fonts text preview guide, as assumptions; the human's own become proposals) and the rest stays. Writes hold the draft's lock ("draft"), like every shared file.
`template <id>` starts the production style again from a template of toolkit/styles (the genre: look, music, sfx,
production, and the genre's part of the thumbnail profile: "ai" and the section of guide.md after the genre marker);
the human's own fields among them become proposals.
A draft file that is not valid JSON (a hand edit gone wrong) is reported with its line and column: `check` lists it
as a problem, the other commands stop with that message.
`check` exits 1 until the draft is complete: every field set and sourced, the profile valid, the fonts able to
draw the brand and sample words, and the sample thumbnails made (`preview`) and passing check.py.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import BASE_STYLE, STYLES, Project, die, emit, hold_lock, read_json, skill_scripts, write_json  # noqa: E402

FIELDS = {
    # field: (file, path in it, kind)
    "name": ("channel", ["name"], "text"),
    "language": ("channel", ["language"], "language"),
    "brief": ("channel", ["defaults", "brief"], "text"),
    "notes": ("channel", ["defaults", "notes"], "text"),
    "title": ("channel", ["defaults", "title"], "object"),
    "mode": ("channel", ["defaults", "mode"], "mode"),
    "light": ("channel", ["defaults", "light"], "bool"),
    "render": ("channel", ["defaults", "render"], "object"),
    "audio": ("channel", ["defaults", "audio"], "object"),
    "brand": ("style", ["channel"], "text"),
    "colors": ("style", ["colors"], "colors"),
    "fonts": ("style", ["font_files"], "object"),
    "text": ("style", ["text"], "object"),
    "layouts": ("style", ["layouts"], "layouts"),
    "preview": ("style", ["preview"], "object"),
    "guide": ("guide", [], "text"),
    "look": ("prod", ["look"], "object"),
    "music": ("prod", ["music"], "object"),
    "sfx": ("prod", ["sfx"], "object"),
    "production": ("pguide", [], "text"),
}
SOURCES = ("user", "research", "assumption", "human")
LABEL = {
    "name": "Tên kênh", "language": "Ngôn ngữ", "brief": "Mô tả yêu cầu mặc định", "notes": "Ghi chú cho agent", "title": "Tiêu đề video",
    "mode": "Cách làm", "light": "Bản nhẹ 720p", "render": "Thiết lập hình", "audio": "Thiết lập âm thanh",
    "brand": "Tên kênh trên thumbnail", "colors": "Màu thumbnail", "fonts": "Font", "text": "Cách đếm và giới hạn chữ",
    "layouts": "Bố cục thumbnail", "preview": "Chữ mẫu thumbnail", "guide": "Hướng dẫn viết thumbnail (guide.md)",
    "look": "Diện mạo video", "music": "Nhạc nền tự soạn", "sfx": "Sound effect", "production": "Hướng dẫn sản xuất (guide.md)",
}
LAYOUTS = ("left", "right", "split", "center")
RENDER_KEYS = {"subtitles", "sub_size", "grain", "crossfade"}
AUDIO_KEYS = {"music", "mood", "level_db", "duck_db", "chapter_accents"}
TITLE_KEYS = {"guide", "min", "max", "candidates"}
MOODS = ("somber", "tense", "hopeful", "calm")
HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
CJK_TEMPLATE = ("ja", "zh", "ko")      # the languages the ja template serves (templateFor in src/main/thumbprofile.ts)
LANG_KEYS = ("sizes", "headline", "ai", "rules")   # the template's language parts that are no draft field
LANG_FIELDS = ("fonts", "text", "preview", "guide")


def template_for(language: str | None) -> str:
    return "ja" if language in CJK_TEMPLATE else "en"


# ----------------------------------------------------------------------------- production-style templates
GENRE = "\n<!-- genre: from the production style template -->\n"   # as in src/main/style.ts


def style_templates() -> list[dict]:
    out = []
    for t in sorted(STYLES.iterdir()):
        st = read_json(t / "style.json", None) if (t / "style.json").is_file() else None
        if st:
            out.append({"id": t.name, "name": st.get("name") or t.name, "description": st.get("description") or ""})
    return out


def with_genre(guide: str, template: str | None) -> str:
    """The thumbnail guide with the template's genre section (thumbnail.md) after the language template's part
    (applyThumbGuide in src/main/style.ts): another template replaces it, one without removes it."""
    base = guide[:guide.index(GENRE)].rstrip() + "\n" if GENRE in guide else guide
    add = STYLES / str(template or BASE_STYLE) / "thumbnail.md"
    return base + GENRE + "\n" + add.read_text(encoding="utf-8") if add.is_file() else base


def genre_ai(st: dict, template: str) -> dict | None:
    """The thumbnail profile's "ai": the language template's, with the genre's picture style over it (applyThumbAi)."""
    lang = read_json(skill_scripts().parent / "profiles" / template_for(st.get("language") or "ja") / "style.json", {}) or {}
    own = {k: v for k, v in ((read_json(STYLES / template / "style.json", {}) or {}).get("thumbnail_ai") or {}).items()
           if not k.startswith("_")}
    if not lang.get("ai") and not own:
        return st.get("ai")
    return {**(lang.get("ai") or {}), **own}


# ----------------------------------------------------------------------------- the draft on disk
DRAFT_JSON = (("draft/channel.json", dict), ("draft/thumbnail/style.json", dict), ("draft/style/style.json", dict),
              ("draft/sources.json", dict), ("draft/proposals.json", list), ("draft/preview.json", dict), ("human.json", dict))


def broken_files(root: Path) -> list[dict]:
    """The draft's JSON files that cannot be read, as check problems (field = the file): the human sees which file and
    where, instead of a crashed check."""
    out = []
    for rel, kind in DRAFT_JSON:
        try:
            v = read_json(root / rel, None)
        except json.JSONDecodeError as e:
            out.append({"field": rel, "text": f"không phải JSON hợp lệ (dòng {e.lineno}, cột {e.colno}: {e.msg}). "
                                              "Sửa lại đúng chỗ đó trong file (chỉ giữ phần JSON, bỏ chữ hay dấu ``` dán thừa) rồi kiểm tra lại"})
            continue
        except (ValueError, OSError) as e:   # not UTF-8, or not readable
            out.append({"field": rel, "text": f"không đọc được ({e})"})
            continue
        if v is not None and not isinstance(v, kind):
            out.append({"field": rel, "text": f"nội dung phải là {'một object {…}' if kind is dict else 'một danh sách […]'}"})
    return out


class Draft:
    def __init__(self, root: Path):
        self.root = root
        self.dir = root / "draft"
        self.channel_file = self.dir / "channel.json"
        self.style_file = self.dir / "thumbnail" / "style.json"
        self.guide_file = self.dir / "thumbnail" / "guide.md"
        self.prod_file = self.dir / "style" / "style.json"
        self.pguide_file = self.dir / "style" / "guide.md"
        if not self.channel_file.is_file() or not self.style_file.is_file():
            die(f"no draft in {self.dir} (the app creates it when the assistant starts)")
        if not self.prod_file.is_file():   # a draft from before production styles: the base template
            base = STYLES / BASE_STYLE
            self.prod_file.parent.mkdir(parents=True, exist_ok=True)
            write_json(self.prod_file, {**(read_json(base / "style.json", {}) or {}), "template": BASE_STYLE})
            self.pguide_file.write_text((base / "guide.md").read_text(encoding="utf-8"), encoding="utf-8")

    def load(self):
        return (read_json(self.channel_file, {}) or {}, read_json(self.style_file, {}) or {},
                self.guide_file.read_text(encoding="utf-8") if self.guide_file.is_file() else "")

    def get(self, field: str):
        ch, st, guide = self.load()
        f, path, _ = FIELDS[field]
        if f == "guide":
            return guide
        if f == "pguide":
            return self.pguide_file.read_text(encoding="utf-8") if self.pguide_file.is_file() else ""
        if f == "prod":
            st = read_json(self.prod_file, {}) or {}
        node = ch if f == "channel" else st
        for k in path:
            node = (node or {}).get(k) if isinstance(node, dict) else None
        return node

    def put(self, field: str, value) -> None:
        f, path, _ = FIELDS[field]
        if f in ("guide", "pguide"):
            target = self.guide_file if f == "guide" else self.pguide_file
            tmp = target.with_suffix(".md.tmp")
            tmp.write_text(value, encoding="utf-8")
            tmp.replace(target)
            return
        file = self.channel_file if f == "channel" else self.prod_file if f == "prod" else self.style_file
        data = read_json(file, {}) or {}
        node = data
        for k in path[:-1]:
            node = node.setdefault(k, {})
        node[path[-1]] = value
        write_json(file, data)

    sources = property(lambda self: read_json(self.dir / "sources.json", {}) or {})
    proposals = property(lambda self: read_json(self.dir / "proposals.json", []) or [])
    human = property(lambda self: read_json(self.root / "human.json", {}) or {})


def parse_value(field: str, raw: str | None, file: str | None, current):
    kind = FIELDS[field][2]
    if file:
        text = Path(file).read_text(encoding="utf-8")
        if kind != "text":
            raw = text
        else:
            return text.strip() + "\n" if field in ("guide", "production") else text.strip()
    if raw is None:
        die("give --value or --file")
    try:
        v = json.loads(raw)
    except ValueError:
        v = raw
    if kind == "text":
        if not isinstance(v, str):
            v = raw
        v = v.strip()
        if not v and field != "brand":
            die(f"{field}: empty")
        return v + "\n" if field in ("guide", "production") else v
    if kind == "language":
        if not (isinstance(v, str) and re.fullmatch(r"[a-z]{2}", v)):
            die("language: a two-letter ISO 639-1 code (ja, en, vi, …)")
        return v
    if kind == "mode":
        if v not in ("guided", "auto"):
            die("mode: guided or auto")
        return v
    if kind == "bool":
        if not isinstance(v, bool):
            die(f"{field}: true or false")
        return v
    if kind == "layouts":
        if not (isinstance(v, list) and v and all(x in LAYOUTS for x in v)):
            die(f"layouts: a non-empty list of {', '.join(LAYOUTS)}")
        return list(dict.fromkeys(v))
    if not isinstance(v, dict):
        die(f"{field}: a JSON object")
    def merge(base: dict, over: dict, deep: bool) -> dict:   # objects are merged; null removes a key
        out = dict(base or {})
        for k, x in over.items():
            if x is None:
                out.pop(k, None)
            elif deep and isinstance(x, dict) and isinstance(out.get(k), dict):
                out[k] = merge(out[k], x, deep)
            else:
                out[k] = x
        return out
    merged = merge(current or {}, v, field in ("look", "music", "sfx"))   # the production style nests: merged all the way
    if kind == "colors":
        bad = [k for k, x in merged.items() if not k.startswith("_") and not (isinstance(x, str) and HEX.match(x))]
        if bad:
            die(f"colors: #RRGGBB values ({', '.join(bad)})")
    if field == "render" and set(merged) - RENDER_KEYS:
        die(f"render: only {', '.join(sorted(RENDER_KEYS))}")
    if field == "audio":
        if set(merged) - AUDIO_KEYS:
            die(f"audio: only {', '.join(sorted(AUDIO_KEYS))}")
        if "mood" in merged and merged["mood"] not in MOODS:
            die(f"audio.mood: one of {', '.join(MOODS)}")
    if field == "text":
        if merged.get("count") not in ("chars", "words"):
            die("text.count: chars or words")
    if field == "title":
        # the channel's YouTube title rules (3.7): its prompt, the length in characters, how many candidates
        if set(merged) - TITLE_KEYS:
            die(f"title: only {', '.join(sorted(TITLE_KEYS))}")
        if not (isinstance(merged.get("guide"), str) and merged["guide"].strip()):
            die("title.guide: how the channel writes and picks its titles (text)")
        mn, mx, nc = merged.get("min"), merged.get("max"), merged.get("candidates")
        if not all(isinstance(x, int) and not isinstance(x, bool) for x in (mn, mx, nc)) or not (1 <= mn <= mx <= 100) or not 1 <= nc <= 10:
            die("title: min ≤ max, both 1–100 characters; candidates 1–10")
        merged["guide"] = merged["guide"].strip()
    return merged


def cmd_set(d: Draft, a, keep: bool = False) -> None:
    if a.field not in FIELDS:
        die(f"unknown field {a.field}; one of: {' '.join(FIELDS)}")
    if a.by == "human" and os.environ.get("VIDCC_OWNER") != "app":
        die("--by human is the app's: the human's edits come from the app")
    p = Project(d.root)
    hold_lock(p, "draft", wait=30)
    if keep:
        value = d.get(a.field)
        if value is None:
            die(f"{a.field} has no value to keep: set it")
    else:
        value = parse_value(a.field, a.value, a.file, d.get(a.field))
    human = d.human
    if a.by != "human" and a.field in human:
        props = [x for x in d.proposals if x.get("field") != a.field]
        props.append({"field": a.field, "value": value, "by": a.by, "note": a.note or ""})
        write_json(d.dir / "proposals.json", props)
        emit("channel_proposal", field=a.field)
        print(f"{a.field} was set by the human: not changed. Your value is saved as a proposal for them to accept or reject.")
        sys.exit(3)
    d.put(a.field, value)
    src = d.sources
    src[a.field] = {"by": a.by, "note": a.note or ""}
    write_json(d.dir / "sources.json", src)
    if a.by == "human":
        human[a.field] = value
        write_json(d.root / "human.json", human)
        write_json(d.dir / "proposals.json", [x for x in d.proposals if x.get("field") != a.field])
    emit("channel_set", field=a.field, by=a.by)
    print(f"{a.field} set ({a.by})")
    if a.field == "language":
        follow_language(d, value)


def follow_language(d: Draft, language: str) -> None:
    """The thumbnail profile follows the channel's language. Another template (ja <-> en): its language parts start
    again from that template; the fields among them are assumptions to refine, or proposals when the human set
    them. The brand, colours, layouts and the rest stay."""
    st = read_json(d.style_file, {}) or {}
    old = st.get("language") or "ja"          # thumbprofile.load's default
    if old == language:
        return
    st["language"] = language
    if template_for(old) == template_for(language):
        write_json(d.style_file, st)
        emit("channel_profile_language", language=language, template=template_for(language), rebased=[])
        print(f"thumbnail profile: language {language} (same template)")
        return
    t = skill_scripts().parent / "profiles" / template_for(language)
    tpl = read_json(t / "style.json", {}) or {}
    for k in LANG_KEYS:
        if k in tpl:
            st[k] = tpl[k]
        else:
            st.pop(k, None)
    genre = (read_json(d.prod_file, {}) or {}).get("template")
    ai = genre_ai(st, str(genre or BASE_STYLE))   # the new language's wording, the channel's genre over it
    if ai is not None:
        st["ai"] = ai
    new = {"fonts": tpl.get("font_files"), "text": tpl.get("text"), "preview": tpl.get("preview"),
           "guide": with_genre((t / "guide.md").read_text(encoding="utf-8"), genre)}
    human, src, props = d.human, d.sources, d.proposals
    note = f"Mẫu thumbnail {template_for(language)} theo ngôn ngữ kênh ({language}): xem lại cho kênh"
    rebased, proposed = [], []
    for f in LANG_FIELDS:
        if f in human:
            props = [x for x in props if x.get("field") != f] + [{"field": f, "value": new[f], "by": "assumption", "note": note}]
            proposed.append(f)
            continue
        if f != "guide":
            st[FIELDS[f][1][0]] = new[f]
        rebased.append(f)
        src[f] = {"by": "assumption", "note": note}
    write_json(d.style_file, st)
    if "guide" in rebased:
        d.put("guide", new["guide"])
    write_json(d.dir / "sources.json", src)
    write_json(d.dir / "proposals.json", props)
    emit("channel_profile_language", language=language, template=template_for(language), rebased=rebased, proposed=proposed)
    print(f"thumbnail profile: template {template_for(language)} for {language}; from the template: {' '.join(rebased) or '-'}"
          + (f"; proposed (the human's): {' '.join(proposed)}" if proposed else "") + ". Refine them, then preview.")


def cmd_template(d: Draft, a) -> None:
    """The production style starts again from another template: its look, music, sfx and production guide, and the
    genre's part of the thumbnail profile. The human's own fields among them become proposals."""
    ids = {t["id"]: t for t in style_templates()}
    if a.id not in ids:
        die(f"unknown template {a.id}; one of: {' '.join(ids)}")
    p = Project(d.root)
    hold_lock(p, "draft", wait=30)
    tdir = STYLES / a.id
    tpl = read_json(tdir / "style.json", {}) or {}
    prod = read_json(d.prod_file, {}) or {}
    prod.update(template=a.id, name=tpl.get("name") or a.id, description=tpl.get("description") or "")
    if tpl.get("thumbnail_ai"):
        prod["thumbnail_ai"] = tpl["thumbnail_ai"]
    else:
        prod.pop("thumbnail_ai", None)
    write_json(d.prod_file, prod)
    note = a.note or f"Mẫu phong cách “{ids[a.id]['name']}”"
    human, src, props = d.human, d.sources, d.proposals
    done, proposed = [], []
    values = {"look": tpl.get("look") or {}, "music": tpl.get("music") or {}, "sfx": tpl.get("sfx") or {},
              "production": (tdir / "guide.md").read_text(encoding="utf-8")}
    for f, v in values.items():
        if f in human:
            props = [x for x in props if x.get("field") != f] + [{"field": f, "value": v, "by": a.by, "note": note}]
            proposed.append(f)
            continue
        d.put(f, v)
        src[f] = {"by": a.by, "note": note}
        done.append(f)
    st = read_json(d.style_file, {}) or {}
    ai = genre_ai(st, a.id)
    if ai is not None:
        st["ai"] = ai
    write_json(d.style_file, st)
    guide = d.get("guide") or ""
    g = with_genre(guide, a.id)
    if g != guide:
        if "guide" in human:
            props = [x for x in props if x.get("field") != "guide"] + [{"field": "guide", "value": g, "by": a.by, "note": note}]
            proposed.append("guide")
        else:
            d.put("guide", g)
            done.append("guide")
    write_json(d.dir / "sources.json", src)
    write_json(d.dir / "proposals.json", props)
    emit("channel_template", template=a.id, set=done, proposed=proposed)
    print(f"production style: template {a.id} ({ids[a.id]['name']}); from it: {' '.join(done) or '-'}"
          + (f"; proposed (the human's): {' '.join(proposed)}" if proposed else "")
          + ". Adapt look, music, sfx and production to the channel, then preview.")


# ----------------------------------------------------------------------------- check
def production_problems(d: Draft) -> list[dict]:
    """The production style's numbers: what render.py, music.py and sfx.py can use."""
    import sfx as SFX   # noqa: E402
    out = []
    look, music, fx = d.get("look") or {}, d.get("music") or {}, d.get("sfx") or {}
    for k, c in (look.get("colors") or {}).items():
        if not k.startswith("_") and not (isinstance(c, str) and HEX.match(c)):
            out.append({"field": "look", "text": f"Màu {k} phải dạng #RRGGBB"})
    for k in ("card", "label", "subtitle"):
        if (look.get("fonts") or {}).get(k) not in (None, "serif", "sans"):
            out.append({"field": "look", "text": f"Font {k}: serif hoặc sans"})
    import music as MUSIC   # noqa: E402
    if music.get("palette") not in (None, *MUSIC.PALETTES):
        out.append({"field": "music", "text": "Bảng âm nhạc: " + " hoặc ".join(MUSIC.PALETTES)})
    bad = [m for m in music.get("moods") or [] if m not in MOODS]
    if bad or not music.get("moods"):
        out.append({"field": "music", "text": "Tâm trạng nhạc: một hoặc nhiều trong " + ", ".join(MOODS)})
    unknown = [s for s in fx.get("sounds") or [] if s not in SFX.SOUNDS]
    if unknown:
        out.append({"field": "sfx", "text": "Âm không có: " + ", ".join(unknown)})
    for k, s in (fx.get("accents") or {}).items():
        if s and (s not in SFX.SOUNDS or SFX.SOUNDS[s][0]):
            out.append({"field": "sfx", "text": f"Âm nhấn {k}: {s} không phải âm nhấn"})
    return out


def style_digest(d: Draft) -> str:
    return hashlib.sha1(d.style_file.read_bytes() + (d.guide_file.read_bytes() if d.guide_file.is_file() else b"")).hexdigest()[:16]


def check(d: Draft) -> dict:
    ch, st, guide = d.load()
    src = d.sources
    missing, problems = [], []
    for f in FIELDS:
        v = d.get(f)
        empty = v is None or (isinstance(v, str) and not v.strip() and f != "brand") or (isinstance(v, (list, dict)) and not v and f not in ("render", "audio"))
        if empty:
            missing.append(f)
        elif f not in src:
            problems.append({"field": f, "text": f"{LABEL[f]}: chưa ghi nguồn (user / research / assumption)"})
    sys.path.insert(0, str(skill_scripts()))
    import thumbprofile as TP   # noqa: E402
    try:
        prof = TP.load(d.style_file)
    except Exception as e:  # noqa: BLE001
        problems.append({"field": "text", "text": f"style.json không đọc được: {e}"})
        prof = None
    if prof is not None:
        t = prof["text"]
        for k in ("headline_max", "line_max", "label_max"):
            if not (isinstance(t.get(k), (int, float)) and t[k] > 0):
                problems.append({"field": "text", "text": f"Giới hạn chữ {k} phải là số dương"})
        if prof["language"] != ch.get("language"):
            problems.append({"field": "language", "text": f"Hồ sơ thumbnail theo ngôn ngữ {prof['language']}, kênh là {ch.get('language')}: "
                                                         "đặt lại ngôn ngữ (set language, hoặc “Giữ nguyên” ở mục Ngôn ngữ) để hồ sơ theo"})
        words = " ".join([str(prof.get("channel") or "")] + [str(x) for x in (prof.get("preview") or {}).get("headline") or []]
                         + [str((prof.get("preview") or {}).get("label") or "")])
        for role in ("sans", "serif"):
            try:
                lost = TP.missing_glyphs(prof, role, words)
            except SystemExit as e:
                problems.append({"field": "fonts", "text": f"Font {role}: {e}"})
                continue
            if lost:
                problems.append({"field": "fonts", "text": f"Font {role} không có ký tự: {' '.join(lost)}"})
    problems += production_problems(d)
    pv = read_json(d.dir / "preview.json", None)
    if not pv:
        problems.append({"field": "preview", "text": "Chưa dựng thumbnail mẫu (channel.py preview)"})
    elif pv.get("digest") != style_digest(d):
        problems.append({"field": "preview", "text": "Thumbnail mẫu dựng từ hồ sơ cũ: dựng lại (channel.py preview)"})
    else:
        for im in pv.get("images", []):
            for ln in im.get("check", []):
                if not ln["ok"]:
                    problems.append({"field": "preview", "text": f"Thumbnail mẫu ({im['layout']}): {ln['text']}"})
    assumed = [f for f, s in src.items() if s.get("by") == "assumption"]
    return {"ok": not missing and not problems, "missing": [{"field": f, "text": f"{LABEL[f]}: còn trống"} for f in missing],
            "problems": problems, "assumed": assumed, "proposals": len(d.proposals)}


# ----------------------------------------------------------------------------- preview
def cmd_preview(d: Draft) -> dict:
    scripts = skill_scripts()
    p = Project(d.root)
    hold_lock(p, "draft", wait=30)
    st = read_json(d.style_file, {}) or {}
    out = d.dir / "thumbnail" / "preview"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*"):
        old.unlink()
    src = scripts.parent / "profiles" / "ja" / "examples" / "src"
    pv = st.get("preview") or {}
    words = {"headline": pv.get("headline") or ["Headline", "Punch"], "label": pv.get("label") or ""}
    layouts = st.get("layouts") or ["left"]
    specs = [{"layout": "left" if "left" in layouts else layouts[0], "image": str(src / "matsuyama_painting.jpg"),
              "subject": [0.05, 0.0, 0.95, 0.75], "mood": "neutral", **words}]
    if "split" in layouts:
        specs.append({"layout": "split", "image": str(src / "togo_painting.jpg"), "subject": [0.12, 0.02, 0.92, 0.62],
                      "mood": "victory", "image2": str(src / "matsuyama_painting.jpg"), "subject2": [0.05, 0.0, 0.95, 0.75],
                      "mood2": "tragic", **words})
    res = {"digest": style_digest(d), "images": []}
    for spec in specs:
        name = spec["layout"]
        sf = out / f"{name}.json"
        write_json(sf, spec)
        img = out / f"{name}.jpg"
        r = subprocess.run([sys.executable, str(scripts / "make.py"), str(sf), "--out", str(img), "--style", str(d.style_file)],
                           capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            res["images"].append({"layout": name, "file": None, "check": [{"ok": False, "hard": True,
                                  "text": "make.py: " + ((r.stderr or r.stdout).strip().splitlines() or ["?"])[-1]}]})
            continue
        c = subprocess.run([sys.executable, str(scripts / "check.py"), str(img), "--style", str(d.style_file)],
                           capture_output=True, text=True, encoding="utf-8")
        lines = [{"ok": ln[0] == "✓", "hard": ln[0] == "✗", "text": ln[2:]} for ln in c.stdout.splitlines()
                 if ln[:2] in ("✓ ", "✗ ", "! ") and not re.match(r"^. (Con số trong headline|Facts có trong)", ln)]
        res["images"].append({"layout": name, "file": f"draft/thumbnail/preview/{name}.jpg", "check": lines})
    write_json(d.dir / "preview.json", res)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("show")
    s = sub.add_parser("set")
    s.add_argument("field")
    s.add_argument("--value")
    s.add_argument("--file")
    s.add_argument("--by", required=True, choices=SOURCES)
    s.add_argument("--note", default="")
    k = sub.add_parser("keep")
    k.add_argument("field")
    k.add_argument("--by", required=True, choices=SOURCES)
    k.add_argument("--note", default="")
    sub.add_parser("check")
    sub.add_parser("preview")
    sub.add_parser("templates")
    t = sub.add_parser("template")
    t.add_argument("id")
    t.add_argument("--by", required=True, choices=SOURCES)
    t.add_argument("--note", default="")
    a = ap.parse_args()
    d = Draft(Path(a.dir).resolve())
    bad = broken_files(d.root)
    if bad:
        if a.cmd == "check":
            emit("channel_check", ok=False, missing=[], problems=bad, assumed=[], proposals=0)
            for m in bad:
                print(f"✗ {m['field']}: {m['text']}")
            print("CHECK: not complete")
            sys.exit(1)
        die("; ".join(f"{m['field']}: {m['text']}" for m in bad))
    if a.cmd in ("set", "keep"):
        cmd_set(d, a, keep=a.cmd == "keep")
    elif a.cmd == "templates":
        cur = (read_json(d.prod_file, {}) or {}).get("template")
        print(json.dumps([{**t, "current": t["id"] == cur} for t in style_templates()], ensure_ascii=False, indent=1))
    elif a.cmd == "template":
        if a.by == "human" and os.environ.get("VIDCC_OWNER") != "app":
            die("--by human is the app's: the human's edits come from the app")
        cmd_template(d, a)
    elif a.cmd == "preview":
        res = cmd_preview(d)
        bad = sum(1 for im in res["images"] for ln in im["check"] if not ln["ok"])
        emit("channel_preview", images=len(res["images"]), problems=bad)
        for im in res["images"]:
            print(f"{im['layout']}: {im['file'] or 'not made'}")
            for ln in im["check"]:
                if not ln["ok"]:
                    print(f"  {'✗' if ln['hard'] else '!'} {ln['text']}")
        print("Sample thumbnails pass check.py" if not bad else f"{bad} problems: change the profile fields and run preview again")
    else:
        r = check(d)
        if a.cmd == "show":
            ch, st, guide = d.load()
            print(json.dumps({"channel": ch, "style_template": (read_json(d.prod_file, {}) or {}).get("template"), "thumbnail": {k: st.get(k) for k in ("channel", "language", "font_files", "layouts", "text", "colors", "preview")},
                              "guide_chars": len(guide), "sources": d.sources, "human": sorted(d.human), "proposals": d.proposals, "check": r},
                             ensure_ascii=False, indent=1))
            return
        emit("channel_check", **r)
        for m in r["missing"] + r["problems"]:
            print(f"✗ {m['text']}")
        if r["assumed"]:
            print("assumed (the human checks these first): " + ", ".join(r["assumed"]))
        print("CHECK: complete" if r["ok"] else "CHECK: not complete")
        sys.exit(0 if r["ok"] else 1)


if __name__ == "__main__":
    main()
