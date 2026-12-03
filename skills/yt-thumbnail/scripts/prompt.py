#!/usr/bin/env python3
"""Write a ready-to-paste prompt (+ reference images) for re-making a thumbnail's picture
with an image-generation AI. Optional: the thumbnail from make.py stays the default.

  python prompt.py <spec.json> [--thumb output/thumbnail.jpg] [--out output/thumbnail_prompt]

Writes into --out:
  prompt.txt            picture only, NO text: paste it, generate, then bring the image back
                        and let make.py add text + brand (make.py <spec> --background <img>)
  prompt_with_text.txt  the same, asking the AI to write the Japanese text itself
                        (for use without the app; check every character)
  1_subject.jpg, 2_context.jpg (split), 3_layout.jpg   images to attach, in this order
  prompt.json           what was used (spec, references), read by the app

Optional spec block, written by whoever makes the thumbnail (English):
  "ai": {"subject": "Admiral Tōgō Heihachirō, 1905 portrait in naval uniform",
         "context": "angry crowd at Hibiya Park, Tokyo, September 1905",
         "scene": "the victorious admiral against the riot his victory caused"}
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from make import AI_BOXES, SPLIT_CUT  # noqa: E402

LAYOUT_TEXT = {
    "left": "the LEFT 48% of the frame",
    "right": "the RIGHT 48% of the frame",
    "split": "the right-hand panel (right of the diagonal)",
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


def build(spec: dict, st: dict, refs: list[tuple[str, str]], with_text: bool) -> str:
    layout = spec.get("layout", "left")
    ai, G = spec.get("ai") or {}, st["image"]
    moods = G["moods"]
    mood, mood2 = spec.get("mood", "neutral"), spec.get("mood2", spec.get("mood", "neutral"))
    W, H = st["canvas"]
    att = "; ".join(f"image {i + 1} = {what}" for i, (_, what) in enumerate(refs))
    boxes = AI_BOXES[layout]
    subject = ai.get("subject") or "the main subject of image 1"
    L = [
        f"Create a YouTube thumbnail picture, exactly {W}×{H} px (16:9), for a Japanese history "
        f"documentary channel. Style: {st['ai']['style']}.",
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
            f"to {pct(x_bot)} at the bottom (leave the dividing line itself plain; a gold line is added later).",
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
            f"{moods[mood]['highlight']}; the surroundings darker and desaturated, soft vignette.",
        ]
    L += [
        f"- Keep {LAYOUT_TEXT[layout]} dark, calm and low in detail: big text goes there"
        + (" (a short line at the top, a huge title at the bottom)." if layout != "center" else "."),
        "- Keep the bottom-right corner (rightmost 20%, bottom 16%) free of anything important: "
        "YouTube shows the video length there.",
        "- Keep faces at least 5% away from every edge.",
        "- It must read instantly at phone size: one clear subject, strong light-dark contrast, crisp edges.",
        "",
    ]
    avoid = list(st["ai"]["avoid"])
    if with_text:
        avoid = [a for a in avoid if not a.startswith("any text")]
        C, S = st["colors"], st["sizes"]
        hook, title, acc = spec.get("hook") or "", spec["title"], spec.get("title_accent") or ""
        side = {"left": "left", "right": "right", "split": "right", "center": "centre"}[layout]
        L += ["Text (spell every character exactly as written; no other text anywhere):"]
        if hook:
            L += [f"1. Short line at the top {side}, bold sans-serif, yellow {C['hook_accent']} with a thin "
                  f"black outline, with a short gold ({C['cut_line']}) underline: {hook}"]
        L += [f"{2 if hook else 1}. Title at the bottom {side}, very large bold Japanese serif (Mincho), "
              f"about 20% of the image height: 「{title}」 in white {C['title']} with a thick "
              f"{C['title_stroke']} outline"
              + (f", followed directly by 「{acc}」 at {round(S['title_accent_ratio'] * 100)}% of that size "
                 f"in red {C['title_accent']} with a white outline." if acc else "."),
              f"Small channel name 「{st['channel']}」 in gold {C['brand']} serif in a top corner "
              "(never bottom-right). Text never covers a face.",
              "Before finishing, compare every Japanese character with: "
              + " / ".join(t for t in (hook, title, acc) if t),
              ""]
    L += ["Avoid: " + "; ".join(avoid) + "."]
    if not with_text:
        L += ["The picture must contain NO text at all: the title is added afterwards."]
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("spec")
    ap.add_argument("--thumb", help="the thumbnail made from this spec (attached as layout reference)")
    ap.add_argument("--out")
    ap.add_argument("--style", default=str(HERE.parent / "style.json"))
    a = ap.parse_args()
    spec_path = Path(a.spec).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    st = json.loads(Path(a.style).read_text(encoding="utf-8"))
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
    if a.thumb and Path(a.thumb).exists():
        name = f"{len(refs) + 1}_layout.jpg"
        shutil.copyfile(a.thumb, out / name)
        refs.append((name, "the channel's current thumbnail: follow its layout, colours and mood, not its exact pixels"))
        sources[name] = str(Path(a.thumb).resolve())

    (out / "prompt.txt").write_text(build(spec, st, refs, False), encoding="utf-8")
    (out / "prompt_with_text.txt").write_text(build(spec, st, refs, True), encoding="utf-8")
    (out / "prompt.json").write_text(json.dumps({"spec": str(spec_path), "layout": layout,
                                                 "attach": [n for n, _ in refs], "refs": sources},
                                                ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{out / 'prompt.txt'}\n{out / 'prompt_with_text.txt'}\nattach: {', '.join(n for n, _ in refs)}")


if __name__ == "__main__":
    main()
