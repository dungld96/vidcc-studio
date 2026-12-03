---
name: yt-thumbnail
description: Make YouTube thumbnails for the 時代の断面 channel in its brand style — one clear subject made to stand out, one short hook, one huge title, mood grading, gold cut-line motif — and verify them against YouTube's requirements and the channel's click principles. Use whenever a video needs a thumbnail or A/B variants.
---

# YouTube thumbnail — 時代の断面

A thumbnail is built by `scripts/make.py` from a small JSON spec and must pass
`scripts/check.py`. The look (colours, fonts, moods, limits) lives in `style.json`;
never hand-edit images or restyle in code.

## What a good thumbnail is here

1. **One message.** One subject, one question, one topic. If you need two ideas, it is two variants.
2. **Curiosity.** The hook asks what the picture raises but does not answer (勝ったのに、なぜ？).
3. **A subject you recognise at 168 px**: a face, a figure, a ship firing — not a crowd or a landscape.
4. **Contrast**: the subject bright and warm, the rest dark and mood-tinted (the script does this).
5. **Few words**: ≤ 15 readable characters in total.
6. **The picture tells the story**; the text only confirms it.
7. **Emotion** through the subject's face/action and the mood grading.
8. **Hierarchy**: subject → title → hook. Nothing else competes.
9. **Brand**: brand mark, gold cut line, title typography — always the same.
10. **Variants** for YouTube's *Test & Compare* (up to 3).

## Workflow

1. **Find the tension** of the video in one sentence (a paradox, a cost, a decision, a turning point).
2. **Pick the hero image** from approved assets (`work/assets/manifest.json`). Open candidates with
   the Read tool. Prefer: a face with expression > a person doing something > one dramatic object
   (ship firing, explosion). Reject: group photos with no focal person, documents, landscapes
   without a subject, anything gory.
3. **Mark the subject box** `[x0, y0, x1, y1]` as fractions of the source image: tight around the
   one thing the eye must land on (for a portrait: head and chest, not the full body).
4. **Choose the layout**:
   - `left` / `right`: text on that side, subject on the other (subject facing the text is best).
   - `split`: a story by juxtaposition — subject panel (left) against a context panel (right, the
     text sits on it), separated by the gold diagonal. E.g. victorious admiral ↔ angry crowd.
     Give the context image its own `subject2` and usually the opposite mood.
   - `center`: title only; the picture itself is the hook (a single dramatic moment). No hook line.
5. **Choose the mood** from `style.json` → `image.moods`: `tragic` (loss, death, defeat),
   `victory` (triumph), `mystery` (hidden truth), `fear` (threat, crisis), `neutral` (overview).
6. **Write the words** (Japanese):
   - `hook`: ONE line ≤ 10 characters, a question or tension, not the answer.
   - `title`: the topic, 2–6 characters. `title_accent` (optional): 2–4 characters, the angle.
   - Together ≤ 15 characters (punctuation not counted). Do not repeat the video title verbatim.
7. **Make 2–3 variants** that differ in ONE thing (image, hook, or layout), so the test result
   means something. Name them A, B, C.
8. **Render and check each**:
   ```bash
   "${VIDCC_PY:-python}" "$SKILL/scripts/make.py" work/thumb_A.json --out output/thumbnail_A.jpg
   "${VIDCC_PY:-python}" "$SKILL/scripts/check.py" output/thumbnail_A.jpg
   ```
   `$SKILL` is this folder (in a VidCC project: `.claude/skills/yt-thumbnail`). Fix every ✗ and !
   by changing the spec — tighter subject box, other layout, shorter words, another image — and
   re-run. Never deliver with a ✗ or !.
9. **Look at `<name>.preview.png`** (real sizes on light/dark UI + a blurred "squint" view).
   In the squint view the subject and the title must be the first two things you see. If the
   eye lands on background or on the hook first, change the spec.
10. **Deliver** the best as `output/thumbnail.jpg`, keep the others as `output/thumbnail_B.jpg` …,
    and state in one line what each variant tests and why A is first. Give every delivered spec
    its `ai` block (below) so the human can re-make the picture elsewhere if they want to.

## Spec

```json
{
  "layout": "split",
  "image": "../work/assets/import/togo_02628451.jpg",
  "subject": [0.26, 0.02, 0.74, 0.55],
  "mood": "victory",
  "image2": "../work/assets/import/hibiya_fe234793.jpg",
  "subject2": [0.15, 0.40, 0.85, 0.95],
  "mood2": "tragic",
  "hook": "勝ったのに、なぜ？",
  "title": "日露戦争",
  "title_accent": "の真実"
}
```
Paths are relative to the spec file. `image2`, `subject2`, `mood2` are for `split` only.
More: `examples/`.

`ai` (English, factual, one line each) names what the photos show, for `prompt.py`:
```json
"ai": {"subject": "Admiral Tōgō Heihachirō in 1905, naval uniform with medals",
       "context": "the angry crowd of the Hibiya riot, Tokyo, September 1905",
       "scene": "the victorious admiral against the furious crowd his victory left behind"}
```

## Re-making the picture with another AI (optional, human's choice)

Your thumbnail stays the default. If the human wants a more striking picture, the app runs
`scripts/prompt.py <spec> --thumb output/thumbnail.jpg` → `output/thumbnail_prompt/`
(`prompt.txt` without text, `prompt_with_text.txt`, reference images to attach; the channel's
painting style and things to avoid are in `style.json` → `ai`). The picture that comes back goes
through `make.py <spec> --background <picture> --out output/thumbnail_ai_N.jpg` and `check.py`,
so text, brand and YouTube rules stay the channel's. Don't do this unprompted; don't regenerate
your own thumbnail when the human brings one back.

## YouTube rules (hard)

- 1280×720, 16:9, JPG/PNG/GIF/BMP, ≤ 2 MB (`make.py` writes JPEG under the limit).
- Community Guidelines and thumbnail policy: no sexual content, no graphic violence or gore,
  no hate, not misleading — the image and words must match what the video shows. For war
  history: soldiers, leaders, ships, prints, maps; never bodies or wounds.
- Nothing in the bottom-right corner (YouTube's duration badge); no links or QR codes.
