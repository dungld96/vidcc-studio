# Production style: history documentary

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

A serious, calm documentary about real history. The pictures are the evidence: real photographs,
prints, paintings and films of the period. Nothing is dramatised beyond what the sources show.

## Material

- Prefer **public-domain archives**: `loc` (Library of Congress photos/prints, with `"dates"` like
  `"1900/1910"`), `commons` (Wikimedia Commons: specific people/events LoC lacks, 1–4 images per key),
  `loc_film` (period films). Use English queries even for Japanese/Vietnamese narration.
- About one image per 8–10 s of narration: 150–300 images for a 45-minute video.
- Gaps: maps (`maps.py`, era-appropriate borders by highlighting and labels) and title cards. Never
  fabricate a "photo" of a real event; generated visuals must read as maps, diagrams or cards.

## What to reject

Modern photos of a historical topic (colour snapshots, museums, plaques), the wrong person or place,
anything violent-gratuitous or sexual, posters/ads from other eras, duplicates, stereo cards that were
not split, pictures from another country or period than the narration's. Satirical prints (e.g.
百撰百笑 ponchi-e) are period-authentic but should not dominate.

## Music

The generated score (`palette` in `style.json`). Pick the mood from the narration: `somber` for
war and loss, `tense` for conflict, `hopeful` for progress, `calm` for reflective passages or
sleep/work-listening content.

## Sound effects

Sparse and under the voice; the viewer should feel them more than hear them.
- Accents: only what `style.json` → `sfx.accents` sets (a soft whoosh on chapter cards, a low boom
  under the opening title). `sfx.py auto` places them.
- Ambience: a quiet bed for a few scenes where the place is the story (wind on a battlefield at
  dawn, the sea under a naval chapter, rain, a fire). A handful per video, each 10–40 s, never
  under a whole chapter. A real recording fetched from Commons/Freesound (`sfx.py search`) is better than
  a made bed when the place has a sound of its own (a temple bell, a steam train, waves on rocks), as long as
  it could belong to the period. Do not put battle sounds (guns, explosions, screams) on real photographs:
  the pictures are evidence and the sound must not stage the event.

## Description

Hook, chapters, then sources/credits listing every archive and film used (with their collection
names), then hashtags.
