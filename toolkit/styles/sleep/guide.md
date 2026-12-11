# Production style: sleep storytelling

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

A gentle, unhurried story to fall asleep or work to: history, everyday life in the past, far places.
Nothing should startle or demand attention. The narration is soft; the pictures change slowly and are
pleasant to rest the eyes on.

## Material

- Calm pictures of the period and place: `loc` (with `"dates"`), `commons` (paintings of everyday
  life, landscapes, towns, interiors), `loc_film` rarely. English queries.
- **Few, long shots**: about one image per 15–20 s of narration (120–200 images for an hour). Hold
  each picture; no quick cuts.
- Paintings, engravings and soft photographs are better than sharp news photographs.
- Maps only when the story travels; cards only for chapters.
- Never fabricate a "photo" of a real event; generated visuals read as maps or cards.

## What to reject

Anything violent, sad or frightening (battles, executions, disasters, the dead, illness), even when the
narration mentions it in passing: show the place or the period instead; harsh, high-contrast or very
bright pictures; busy pictures with crowds and text; duplicates.

## Music

The `ambient` score, `calm` only, for the whole video. Leave chapter accents off in `audio.json`
(`"chapter_accents": false`) unless the brief asks otherwise.

## Sound effects

No accents at all (`style.json` → `sfx.accents` are all off): never add one.
- Ambience is welcome when soft and long: `rain`, `sea`, `fire` or `wind` under whole passages, 1–5 min
  each, very quiet (the channel's `ambience_db`), one at a time, faded in and out slowly. A real
  recording (`sfx.py search`: "gentle rain", "fireplace", "calm waves") is better than a made bed.
- Never a sudden sound: no thunder, no bells, no animals calling.

## Description

A calm one-line hook, the length and "for sleep, study and relaxation", chapters, then sources/credits,
then hashtags.
