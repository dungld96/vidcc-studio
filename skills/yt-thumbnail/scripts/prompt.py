#!/usr/bin/env python3
"""Write a ready-to-paste prompt (+ reference images) for re-making a thumbnail's picture
with an image-generation AI. Optional: the thumbnail from make.py stays the default.

  python prompt.py <spec.json> [--thumb output/thumbnail.jpg] [--out output/thumbnail_prompt]

Writes into --out:
  prompt.txt            picture only, NO text: paste it, generate, then bring the image back
                        and let make.py add text + brand (make.py <spec> --background <img>)
  prompt_with_text.txt  the same, asking the AI to write the text itself, in the channel's language
                        (for use without the app; check every character)
  1_subject.jpg, 2_context.jpg (split), N_layout.jpg   images to attach, in this order
  prompt.json           what was used (spec, references), read by the app

N_layout.jpg is a plain sketch of where the subject and the text go. The current thumbnail is
not attached any more (--thumb is accepted and ignored): it pulled every re-make back to the
old picture instead of the layout in the spec.

Optional spec block, written by whoever makes the thumbnail (English):
  "ai": {"subject": "Admiral Tōgō Heihachirō, 1905 portrait in naval uniform",
         "context": "angry crowd at Hibiya Park, Tokyo, September 1905",
         "scene": "the victorious admiral against the riot his victory caused"}
"context" is the right-hand panel of a split layout and, in every other layout, the setting
painted behind the subject and under the text. Without it the image AI is left to fill the
text side on its own and paints a blank wall.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from make import AI_BOXES, SPLIT_CUT, headline_lines  # noqa: E402
import thumbprofile as P  # noqa: E402

# Where the text goes in a headline thumbnail (fractions of the frame), for the sketch and prompt
TEXT_ZONES = {
    "left": [0.035, 0.12, 0.53, 0.85],
    "right": [0.47, 0.12, 0.965, 0.82],
    "split": [0.53, 0.12, 0.965, 0.82],
    "center": [0.08, 0.55, 0.92, 0.82],
}

LAYOUT_TEXT = {
    "left": "the LEFT 48% of the frame",
    "right": "the RIGHT 48% of the frame",
    "split": "the right-hand panel (right of the diagonal edge)",
    "center": "the bottom 35% of the frame",
}


def pct(v: float) -> str:
    return f"{round(v * 100)}%"


def box_text(b) -> str:
    return f"from {pct(b[0])} to {pct(b[2])} of the width and {pct(b[1])} to {pct(b[3])} of the height"


def enhanced_copy(img: Path) -> Path:
    """The sharpened copy of a project asset (toolkit/enhance.py), if there is one."""
    for parent in img.parents:
        man = parent / "work" / "assets" / "manifest.json"
        if man.exists():
            try:
                assets = json.loads(man.read_text(encoding="utf-8")).get("assets", [])
            except ValueError:
                return img
            for a in assets:
                if a.get("file") and (parent / a["file"]).resolve() == img and a.get("enhanced"):
                    e = parent / a["enhanced"]
                    return e if e.exists() else img
            return img
    return img


def sketch(layout: str, st: dict, headline: bool):
    """A plain picture of the layout: where the subject goes and where the text goes."""
    from PIL import Image, ImageDraw, ImageFont
    W, H = st["canvas"]
    im = Image.new("RGB", (W, H), (150, 150, 150))
    d = ImageDraw.Draw(im)
    try:
        f = ImageFont.load_default(size=34)
    except TypeError:  # Pillow < 10.1
        f = ImageFont.load_default()
    boxes = AI_BOXES[layout]
    s = boxes["subject"]
    d.rectangle([s[0] * W, s[1] * H, s[2] * W, s[3] * H], fill=(205, 190, 165), outline=(60, 60, 60), width=4)
    d.text((s[0] * W + 20, s[1] * H + 20), "SUBJECT\n(face: large, bright)", font=f, fill=(30, 30, 30))
    if "context" in boxes:
        c = boxes["context"]
        d.rectangle([c[0] * W, c[1] * H, c[2] * W, c[3] * H], outline=(60, 60, 60), width=3)
        d.text((c[0] * W + 20, c[3] * H - 60), "CONTEXT", font=f, fill=(30, 30, 30))
    if layout == "split":
        x0, x1 = SPLIT_CUT
        d.line([(x0 * W, 0), (x1 * W, H)], fill=(60, 60, 60), width=6)
    t = TEXT_ZONES[layout] if headline else {"left": [0.035, 0.05, 0.56, 0.84], "right": [0.44, 0.05, 0.965, 0.84],
                                            "split": [0.53, 0.05, 0.965, 0.84], "center": [0.08, 0.62, 0.92, 0.84]}[layout]
    d.rectangle([t[0] * W, t[1] * H, t[2] * W, t[3] * H], outline=(230, 230, 230), width=4)
    d.text((t[0] * W + 20, t[1] * H + 20), "TEXT AREA\n(the scene goes on here,\nsoft focus, no faces)", font=f, fill=(245, 245, 245))
    tz = st["rules"]["timestamp_zone"]
    d.rectangle([tz[0] * W, tz[1] * H, W - 1, H - 1], fill=(110, 110, 110))
    d.text((tz[0] * W + 10, tz[1] * H + 20), "keep empty", font=f, fill=(230, 230, 230))
    return im


def build(spec: dict, st: dict, refs: list[tuple[str, str]], with_text: bool) -> str:
    layout = spec.get("layout", "left")
    ai, G = spec.get("ai") or {}, st["image"]
    moods = G["moods"]
    mood, mood2 = spec.get("mood", "neutral"), spec.get("mood2", spec.get("mood", "neutral"))
    W, H = st["canvas"]
    att = "; ".join(f"image {i + 1} = {what}" for i, (_, what) in enumerate(refs))
    boxes = AI_BOXES[layout]
    subject = ai.get("subject") or "the main subject of image 1"
    # What fills the text side: a real place with depth, never a backdrop. A bare "keep it simple"
    # makes image AIs paint a flat wall there.
    setting = ai.get("context") or ("the real place and period of this story" + (" (see the idea above)" if ai.get("scene") else ""))
    A = st["ai"]
    q0, q1 = A["quotes"]
    lang = f"{A['language']} " if A["language"] else ""
    L = [
        f"Create a YouTube thumbnail picture, exactly {W}×{H} px (16:9), for {A['channel']}. Style: {A['style']}.",
        "",
        f"Attached: {att}.",
        "Use the attached photographs as the factual reference: paint the same people, faces, "
        "uniforms, ships and places, recognisably. Keep each real person's facial features, age, "
        "hairstyle, moustache and uniform exactly as in the reference; do not beautify or invent. "
        "Do not add people, flags, explosions or events that are not in the references.",
    ]
    if ai.get("scene"):
        L += ["", f"Idea of the picture: {ai['scene']}."]
    L += ["", "Composition:"]
    if layout == "split":
        x_top, x_bot = SPLIT_CUT
        L += [
            f"- Two panels divided by a straight diagonal from {pct(x_top)} of the width at the top "
            f"to {pct(x_bot)} at the bottom: the two panels simply meet along it, with no line, border or frame.",
            f"- Left panel: {subject}, large, {box_text(boxes['subject'])}, head and shoulders, the face "
            f"in the upper third, looking into the frame. Mood \"{mood}\" ({moods[mood]['use']}): "
            f"shadows {moods[mood]['shadow']}, highlights {moods[mood]['highlight']}. Brightest, sharpest, "
            "highest-contrast element of the picture.",
            f"- Right panel: {ai.get('context') or 'the scene of image 2'}, mood \"{mood2}\" "
            f"({moods[mood2]['use']}): shadows {moods[mood2]['shadow']}, highlights {moods[mood2]['highlight']}; "
            "darker and calmer than the left panel.",
        ]
    else:
        L += [
            f"- {subject}, large, {box_text(boxes['subject'])}; for a person: head and shoulders, the "
            "face in the upper third, looking toward the empty side. Brightest, sharpest, "
            "highest-contrast element of the picture.",
            f"- Mood \"{mood}\" ({moods[mood]['use']}): shadows {moods[mood]['shadow']}, highlights "
            f"{moods[mood]['highlight']}"
            + ("." if headline_lines(spec) else "; the surroundings darker and desaturated, soft vignette."),
            f"- Setting: {setting}. The subject stands inside it, and it fills the whole frame behind "
            "and beside the subject with real depth: a foreground, a middle distance and a far view or "
            "an opening (a window, a doorway, a street, the sky), lit by a clear source of light.",
        ]
    if headline_lines(spec):
        L += [
            f"- {LAYOUT_TEXT[layout][0].upper() + LAYOUT_TEXT[layout][1:]} carries two lines of very large text, "
            "so the setting continues there seen further away, in soft focus (shallow depth of field, a "
            "little atmospheric haze): large soft shapes, light and colour that still say where we are, "
            "with no faces and no sharp small detail. Never an empty backdrop there: no blank wall, plain "
            "studio background or flat colour. It does NOT need to be dark: the text gets its own shading.",
            "- Natural, bright colours and warm daylight or firelight on faces; no heavy vignette, no "
            "black areas, no overall dark grading.",
        ]
    else:
        L += [
            f"- Keep {LAYOUT_TEXT[layout]} dark, calm and soft (the setting in shadow and soft focus, "
            "not an empty backdrop or blank wall): big text goes there"
            + (" (a short line at the top, a huge title at the bottom)." if layout != "center" else "."),
        ]
    L += [
        "- Keep the bottom-right corner (rightmost 20%, bottom 16%) free of anything important: "
        "YouTube shows the video length there.",
        "- Keep faces at least 5% away from every edge.",
        "- It must read instantly at phone size: one clear subject, strong light-dark contrast, crisp edges.",
        "",
    ]
    avoid = list(st["ai"]["avoid"])
    if with_text and headline_lines(spec):
        avoid = [a for a in avoid if not a.startswith("any text")]
        C = st["colors"]
        lines, label = headline_lines(spec), (spec.get("label") or "").strip()
        side = {"left": "left", "right": "right", "split": "right", "center": "centre"}[layout]
        L += ["Text (spell every character exactly as written; no other text anywhere):"]
        n = 1
        if label:
            L += [f"{n}. Small label at the top {side}: {q0}{label}{q1} in white bold sans-serif on a solid red "
                  f"({C['label_band']}) band, about 5% of the image height."]
            n += 1
        for i, t in enumerate(lines):
            last = i == len(lines) - 1
            L += [f"{n}. {'Last' if last else 'First'} headline line, {side}, the {'BIGGEST' if last else 'second biggest'} "
                  f"text, {A['headline_font']}, about {24 if last else 18}% of the image height: "
                  f"{q0}{t}{q1} in {'yellow ' + C['headline_punch'] if last else 'white ' + C['headline']} with a thick black outline and a soft shadow."]
            n += 1
        where = "at the top right, just under the label" if layout == "right" else "at the bottom left"  # as make.py
        if st["channel"]:
            L += [f"{n}. Small channel name {q0}{st['channel']}{q1} in gold {C['brand']} serif {where} (never bottom-right)."]
        L += ["Text never covers a face. A soft dark shade right behind the headline is fine; no big black box.",
              f"Before finishing, compare every {lang}character with: " + " / ".join([label] * bool(label) + lines),
              ""]
    elif with_text:
        avoid = [a for a in avoid if not a.startswith("any text")]
        C, S = st["colors"], st["sizes"]
        hook, title, acc = spec.get("hook") or "", spec["title"], spec.get("title_accent") or ""
        side = {"left": "left", "right": "right", "split": "right", "center": "centre"}[layout]
        L += ["Text (spell every character exactly as written; no other text anywhere):"]
        if hook:
            under = f", with a short gold ({C['cut_line']}) underline" if st["motif"]["underline"] else ""
            L += [f"1. Short line at the top {side}, bold sans-serif, yellow {C['hook_accent']} with a thin "
                  f"black outline{under}: {hook}"]
        L += [f"{2 if hook else 1}. Title at the bottom {side}, {A['title_font']}, "
              f"about 20% of the image height: {q0}{title}{q1} in white {C['title']} with a thick "
              f"{C['title_stroke']} outline"
              + (f", followed directly by {q0}{acc}{q1} at {round(S['title_accent_ratio'] * 100)}% of that size "
                 f"in red {C['title_accent']} with a white outline." if acc else ".")]
        if st["channel"]:
            L += [f"Small channel name {q0}{st['channel']}{q1} in gold {C['brand']} serif in a top corner (never bottom-right)."]
        L += ["Text never covers a face.",
              f"Before finishing, compare every {lang}character with: " + " / ".join(t for t in (hook, title, acc) if t),
              ""]
    L += ["Avoid: " + "; ".join(avoid) + "."]
    if not with_text:
        L += ["The picture must contain NO text at all: the title is added afterwards."]
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("spec")
    ap.add_argument("--thumb", help="accepted for compatibility; no longer attached (a layout sketch is)")
    ap.add_argument("--out")
    ap.add_argument("--style", help="the channel's profile (default: the project's channel/thumbnail/style.json)")
    a = ap.parse_args()
    spec_path = Path(a.spec).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    st = P.load(P.find(spec_path, a.style))
    layout = spec.get("layout", "left")
    if layout not in AI_BOXES:
        sys.exit(f"unknown layout {layout}")
    out = Path(a.out).resolve() if a.out else spec_path.parent.parent / "output" / "thumbnail_prompt"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("[0-9]_*.jpg"):
        old.unlink()

    refs: list[tuple[str, str]] = []
    sources = {}
    ai = spec.get("ai") or {}
    pairs = [("image", "subject", ai.get("subject") or "the main subject")]
    if layout == "split":
        pairs.append(("image2", "context", ai.get("context") or "the context scene"))
    for key, role, what in pairs:
        if not spec.get(key):
            continue
        src = enhanced_copy((spec_path.parent / spec[key]).resolve())
        name = f"{len(refs) + 1}_{role}.jpg"
        from PIL import Image
        Image.open(src).convert("RGB").save(out / name, quality=93)
        refs.append((name, f"{what} (real archival photo: reference for {role})"))
        sources[name] = str(src)
    name = f"{len(refs) + 1}_layout.jpg"
    sketch(layout, st, bool(headline_lines(spec))).save(out / name, quality=90)
    refs.append((name, "a layout sketch: grey boxes only, showing where the subject and the text go "
                       "(follow the positions, not its colours)"))
    sources[name] = "sketch"

    (out / "prompt.txt").write_text(build(spec, st, refs, False), encoding="utf-8")
    (out / "prompt_with_text.txt").write_text(build(spec, st, refs, True), encoding="utf-8")
    (out / "prompt.json").write_text(json.dumps({"spec": str(spec_path), "layout": layout,
                                                 "attach": [n for n, _ in refs], "refs": sources},
                                                ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{out / 'prompt.txt'}\n{out / 'prompt_with_text.txt'}\nattach: {', '.join(n for n, _ in refs)}")


if __name__ == "__main__":
    main()
