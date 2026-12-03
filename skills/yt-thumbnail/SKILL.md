---
name: yt-thumbnail
description: Make YouTube thumbnails for the 時代の断面 channel in its fixed brand style (dark archival image, short hook, huge serif title, gold cut-line motif) and verify them against YouTube's requirements and phone-size legibility. Use whenever a video needs a thumbnail or thumbnail variants for A/B testing.
---

# YouTube thumbnail — 時代の断面 style

Every thumbnail of the channel is built by `scripts/make.py` from a small JSON spec
and checked by `scripts/check.py`. The look lives in `style.json` (colours, fonts,
sizes, rules): never restyle by hand-drawing; change `style.json` if the brand changes.

## Workflow

1. **Understand the video.** Read the script/plan: the one question or tension that
   makes a viewer click (a paradox, a cost, a turning point, a person's decision).
2. **Pick the hero image** from the approved assets (`work/assets/manifest.json`,
   status `approved`). Prefer, in order:
   - a recognisable **face or figure with emotion** (portraits, painted scenes with people);
   - a **dramatic moment** (battle print, explosion, crowd) with one clear subject;
   - a map only when geography *is* the story.
   Avoid busy group photos with no focal point, documents, and anything gory.
   Note where the subject is: that decides the layout and `focus`.
3. **Write the text** (Japanese for this channel):
   - `title`: the topic in **2–6 characters** (日露戦争, 旅順, 奉天会戦). Not the full video title.
   - `title_accent`: optional 2–4 characters that add the angle (の真実, 攻囲戦, の代償).
   - `hook`: 1–2 lines, **≤ 12 characters each**, a question or tension that the title
     alone does not answer (勝ったのに、/ なぜ国民は怒ったのか). Put the sharpest line in
     `hook_accent` (yellow).
   - `band`: optional subtitle strip; it is texture, not meant to be read on phones.
   - Text must **complement** the video title, not repeat it word for word.
4. **Choose the layout**: subject on the right → `"left"` (text left); subject on the
   left → `"right"`; wide scene or map with no single subject → `"center"`.
5. **Make 2–3 variants** for YouTube's *Test & Compare* (it tests up to 3 thumbnails):
   vary the hero image or the hook, not the brand elements. Name them A, B, C.
6. **Render and check each variant**:
   ```bash
   python "$SKILL_DIR/scripts/make.py" work/thumbnail_A.json --out output/thumbnail_A.jpg
   python "$SKILL_DIR/scripts/check.py" output/thumbnail_A.jpg
   ```
   (`$SKILL_DIR` = this skill's folder; inside VidCC projects it is `.claude/skills/yt-thumbnail`.
   Use the VidCC Python, `"$VIDCC_PY"`, when it is set.)
   Fix every ✗ (hard requirement) and every ! (channel rule) by changing the spec —
   shorter text, another layout, another `focus` — then re-run. Do not edit the JPEG.
7. **Look at `<name>.preview.png`** with the Read tool: the thumbnail at the sizes YouTube
   actually shows (360×202 home, 246×138 search, 168×94 sidebar) on light and dark
   backgrounds, with a fake duration badge. The title must be readable at 168×94.
8. **Deliver**: copy the preferred variant to `output/thumbnail.jpg`, keep the others as
   `output/thumbnail_B.jpg`, `output/thumbnail_C.jpg`, and say in one line why A is the pick.

## YouTube requirements (hard, checked)

- 1280×720 px (16:9; minimum width 640 px), JPG/PNG/GIF/BMP, **≤ 2 MB**.
  `make.py` writes JPEG and lowers quality until it fits.
- Custom thumbnails must follow the **Community Guidelines** and **thumbnail policy**:
  no sexual content, no graphic violence or gore, no hate, no harmful acts, and
  **not misleading** — the image and words must reflect what the video actually shows.
  For war history: show soldiers, ships, prints and maps, never bodies or wounds; no
  shocking claims the video does not make.
- No external links, QR codes, or platform-violating promises in the image.

## Channel rules (checked, from `style.json` → `rules`)

- Nothing in the **bottom-right corner** (YouTube overlays the duration there).
- Everything inside a ~3.5 % safe margin; no element overlaps another.
- Title ink height ≥ 17 % of the frame, hook ≥ 7 % (readable on phones).
- Text colour vs its outline contrast ≥ 4.5:1; outlines are always on.
- At most 2 hook lines × 12 characters; title ≤ 6; ≤ 32 readable characters in total.
- Brand mark 時代の断面 in a top corner, gold cut line under the hook — on every thumbnail.

## Spec reference

```json
{
  "image": "../work/assets/commons/tsushima_f27deedb.png",
  "focus": [0.78, 0.5],
  "layout": "left",
  "hook": ["勝ったのに、", "なぜ国民は怒ったのか"],
  "hook_accent": 1,
  "title": "日露戦争",
  "title_accent": "の真実",
  "band": "大国ロシアに挑んだ明治日本 ― その勝利の代償"
}
```
Paths are relative to the spec file. `focus` is the point of the image (0–1) that must stay
in frame after the 16:9 crop. A full example: `examples/nichiro.json`.
