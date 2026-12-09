# Production style: lively

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

Bright, warm and quick: an explainer that is fun to watch. Clear pictures with colour and faces;
the rhythm keeps moving.

## Material

- Any licensed picture that shows what is said: `commons` and `loc` for real people and places,
  maps and cards for numbers, places and lists. Colour pictures are welcome.
- About one image per 5–7 s of narration: change the picture often.
- Generated visuals (maps, cards) must read as graphics, never as a photo of a real event.

## What to reject

Dull, dark or faded pictures when a brighter one of the same subject exists; anything violent,
sexual or mocking a real person; duplicates; pictures that do not show what is said.

## Music

The generated score with the `bright` palette (`style.json`). `hopeful` by default, `calm` for
gentle passages, `tense` only for a real twist.

## Sound effects

Part of the style: they mark the rhythm.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a swoosh on chapter cards, a pop when a
  name tag or a map appears, a riser into the opening title.
- Add your own on moments the narration lands: a ding on a surprising number, a click on a list
  item, a boom on a reveal. Keep within `sfx.max_per_minute`; never two in the same second.
- When the made sounds do not fit a moment, fetch a specific one (`sfx.py search`, e.g. "cash register",
  "crowd cheer", "cartoon slide whistle"): short, clean, funny. Keep them in the channel's library for the
  next videos when they work well.
- No ambience beds: they muddy a bright mix.

## Description

Hook in one or two short lines, chapters, sources/credits, hashtags.
