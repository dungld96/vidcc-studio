---
name: yt-thumbnail
description: Make YouTube thumbnails in the channel's own style (its thumbnail profile) — one clear subject made to stand out, a short concrete headline as the biggest text, the topic as a small label, mood grading — and verify them against YouTube's requirements and the channel's click principles. Use whenever a video needs a thumbnail or A/B variants.
---

# YouTube thumbnail

A thumbnail is built by `scripts/make.py` from a small JSON spec and must pass
`scripts/check.py`. Never hand-edit images or restyle in code.

**The channel's profile.** Every channel has its own: `channel/thumbnail/` in the project (the
app's copy of the channel's profile; read it, never change it):
- `style.json`: the look (colours, fonts, moods, the brand mark), the layouts the channel uses,
  and how much text fits (`text`: counted in characters or in words, with the limits).
- `guide.md`: **read it first.** How this channel writes its headlines and labels, in its
  language: examples, the phrases it never uses, what its pictures show and avoid.
- `examples/` (if any): the channel's own thumbnails.

`make.py` and `check.py` find the profile by themselves (or take `--style`); outside a project
they fall back to the Japanese template in `profiles/ja/` without a brand mark. Write every word
on the thumbnail in the channel's language (`style.json` → `language`).

## What a good thumbnail is here

1. **One message.** One subject, one surprise, one topic. If you need two ideas, it is two variants.
2. **A concrete headline, not the topic.** The biggest text says what is surprising in THIS video:
   a number, a person, an image. The event's name is only a small label: almost every competing
   video shows it too, so it gives nobody a reason to click (examples in `guide.md`).
3. **A subject you recognise at 168 px**: a face, a figure, a ship firing — not a crowd or a landscape.
4. **Bright, not dark**: the subject bright and warm; the frame stays light; only the area right
   behind the text is shaded (the script does this, and darkens it more only if the text needs it).
5. **Few words**: the headline on 1–2 lines and the label within the profile's `text` limits.
6. **The picture tells the story**; the text adds the surprise the picture cannot show.
7. **Emotion** through the subject's face/action, the mood and the angle of the headline.
8. **Hierarchy**: subject → headline → label. Nothing else competes.
9. **Brand**: brand mark, label band, headline typography — always the same.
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
     The usual choice: the face stays large and the headline has room.
   - `split`: a story by juxtaposition — subject panel (left) against a context panel (right, the
     text sits on it), meeting along a diagonal edge. E.g. victorious admiral ↔ angry crowd.
     Give the context image its own `subject2` and usually the opposite mood.
   - `center`: the subject above, the headline across the bottom (a single dramatic moment).
     In the older style it is title-only, with no hook line.
5. **Choose the mood** from the profile's `style.json` → `image.moods`: `tragic` (loss, death, defeat),
   `victory` (triumph), `mystery` (hidden truth), `fear` (threat, crisis), `neutral` (overview).
6. **Write the words**, in the channel's language, the way `guide.md` says:
   - `headline`: 1–2 lines within the profile's limits. Line 1 sets the scene, line 2 is the
     **punch** (yellow, the biggest text). One line is fine when it says it all.
   - It must hold **one concrete thing from this video**: a number, a person or an image. Never
     the event's name alone.
   - Write from the video's **emotional angle**: pride, humanity between enemies, a person's
     fate, a paradox. Avoid the niche's stock phrases (`guide.md` lists the channel's).
   - `label`: the topic and year, within the profile's limit.
   - `facts`: every number and every person's name in the headline, written **as the subtitles
     or script say it**, with the cue it comes from: `{"text": "…", "cue": 4}`. `check.py`
     finds each fact in `input/` (numbers match however the channel's language writes them) and
     flags any number in the headline that has no fact. Never put a number you cannot trace.
   - Write the thumbnail and the **YouTube title** together (step 8 of the playbook): they
     complete each other, and **no word is said twice**: the thumbnail's room is for the curiosity, the
     title's for what the video is and its search keywords. Only the topic may be on both: the label,
     and `topic` in the spec: the event, the main person, the place the video is about, as the title
     names them (`["東郷平八郎"]`). Never put a hook word or number in `topic` to get past the check:
     a number is excused only by the label (the year). `title.py` refuses an agent's title that
     repeats the delivered thumbnail's words, and `check.py` flags them once `output/title.txt` exists.
   - **The human's words win.** A spec with `"text_by": "human"` holds words the human typed in the
     app ("Sửa chữ"; the app re-made and re-checked it). Never change its `headline`, `label`, `hook`,
     `title` or `title_accent`, nor remove the mark. If you think other words would do better, or
     `check.py` flags them, say so and propose; to try other words, make a new variant from a copy
     of the spec without the mark.
7. **Make 2–3 variants** that differ in ONE thing — usually the headline wording, same picture —
   so the test result means something. Name them A, B, C. When a video already has a thumbnail
   in the older style (`hook`/`title`), keep it as one variant: it is the control that shows
   whether the new one does better.
8. **Render and check each**:
   ```bash
   "${VIDCC_PY:-python}" "$SKILL/scripts/make.py" work/thumb_A.json --out output/thumbnail_A.jpg
   "${VIDCC_PY:-python}" "$SKILL/scripts/check.py" output/thumbnail_A.jpg
   ```
   `$SKILL` is this folder (in a VidCC project: `.claude/skills/yt-thumbnail`). Fix every ✗ and !
   by changing the spec — tighter subject box, other layout, shorter words, another image — and
   re-run. Never deliver with a ✗ or !. A "Font có đủ ký tự" ! means the channel's font cannot
   draw a character: rewrite the words, and tell the human (the font is set in the channel's profile).
9. **Look at `<name>.preview.png`** (real sizes on light/dark UI + a blurred "squint" view).
   In the squint view the subject and the headline must be the first two things you see, and
   the headline must be readable at 168 px. If the eye lands on background or on the label
   first, change the spec.
10. **Deliver** the best as `output/thumbnail.jpg`, keep the others as `output/thumbnail_B.jpg` …,
    and state in one line what each variant tests and why A is first. Give every delivered spec
    its `ai` block (below) so the human can re-make the picture elsewhere if they want to.

## Spec

```json
{
  "layout": "left",
  "image": "../work/assets/import/togo_02628451.jpg",
  "subject": [0.12, 0.02, 0.92, 0.62],
  "mood": "victory",
  "headline": ["Tokyo Burned", "Nothing Won"],
  "label": "Russo-Japanese War · 1905",
  "topic": ["Tōgō"],
  "facts": [{"text": "reparations", "cue": 212}]
}
```
Paths are relative to the spec file. `split` adds `image2`, `subject2`, `mood2` (a context
panel; the text sits on it). The older style (`hook` + `title` + `title_accent`, topic huge)
still renders, for a control variant. More: the channel's `examples/`, and `profiles/ja/examples/`
(`headline_*` are the current style; `examples/src/` holds their pictures).

`ai` (English, factual, one line each) names what the photos show, for `prompt.py`:
```json
"ai": {"subject": "Admiral Tōgō Heihachirō in 1905, naval uniform with medals",
       "context": "the angry crowd of the Hibiya riot, Tokyo, September 1905",
       "scene": "the victorious admiral against the furious crowd his victory left behind"}
```
Always write `context`, in every layout: it is the place the picture is set in (a hospital ward
in Matsuyama, the harbour at Port Arthur at dusk), not only the split's second panel. The image
AI paints it behind the subject and, in soft focus, under the text; without it the text side
comes back as a blank wall.

## Re-making the picture with another AI (optional, human's choice)

Your thumbnail stays the default. If the human wants a more striking picture, the app runs
`scripts/prompt.py <spec> --thumb output/thumbnail.jpg` → `output/thumbnail_prompt/`
(`prompt.txt` without text, `prompt_with_text.txt`, reference images to attach: the source
photos and a plain layout sketch — not the current thumbnail, which would pull the new picture
back to the old look; the channel's painting style, wording and things to avoid are in `style.json` → `ai`).
The human takes these to an image AI, or, if they set one up, the app sends them to an
OpenAI-compatible image API itself; you never call an image API. The picture that comes back goes
through `make.py` and `check.py`, so text, brand and YouTube rules stay the channel's: the app
writes the picture's own spec next to the original (`work/<spec>_ai_N.json`, with
`"background": "thumb_ai/ai_N.png"`) and renders `output/thumbnail_ai_N.jpg` from it.

The image AI does not always put the subject where the layout sketch asked, and until told
otherwise `check.py` measures the sketch's position (it says so with a `!`). When the human
asks you to mark the subject ("Nhờ agent khoanh nhân vật"): Read the picture in
`work/thumb_ai/`, add `"ai_subject": [x0, y0, x1, y1]` (fractions of that picture, tight around
the main subject as for a photo's `subject`; a list of boxes for two subjects) to that
picture's spec, re-run `make.py <its spec> --out output/thumbnail_ai_N.jpg` and `check.py`. Do
not change the words, layout or picture on your own: if the text now covers the subject or the
subject does not stand out, say so and propose a fix (other layout, a shorter headline, another
picture) for the human to choose. Don't do this unprompted; don't regenerate
your own thumbnail when the human brings one back.

## YouTube rules (hard)

- 1280×720, 16:9, JPG/PNG/GIF/BMP, ≤ 2 MB (`make.py` writes JPEG under the limit).
- Community Guidelines and thumbnail policy: no sexual content, no graphic violence or gore,
  no hate, not misleading — the image and words must match what the video shows. Never bodies
  or wounds (the channel's `guide.md` says what its pictures show).
- Nothing in the bottom-right corner (YouTube's duration badge); no links or QR codes.
