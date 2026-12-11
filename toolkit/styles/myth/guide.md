# Production style: mythology and legends

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

A storyteller's voice for myths, legends and epics: vivid and dramatic, but clear about what is myth,
what is history and where each version comes from. The gods and heroes are characters; the cultures
that told the stories are respected.

## Material

- **Art about the myth**: paintings, engravings, illustrations, vase paintings, sculptures and
  manuscripts in `commons` (search the god, hero or episode by name, and "painting", "engraving",
  "vase"; 2–6 images per key), `loc` prints and book illustrations. English queries.
- The right culture's art first (Greek vases for Greek myths, Norse carvings and manuscripts for Norse
  myths…); later paintings of the myth are fine and often more vivid.
- Maps for the world of the myth and the places it is told in; cards for names, family trees and
  sources (which text, which century).
- About one image per 7–9 s.
- Never fabricate a "photo"; generated visuals read as maps or cards.

## What to reject

Film, game and comic stills; modern fan art; nudity in close-up (classical art has a lot: prefer
another painting of the same scene, or a detail); gore; art from another culture's myth with a
similar name; duplicates.

## Music

The `chamber` score. `tense` for battles, monsters and curses, `somber` for tragedies and the
underworld, `hopeful` for heroes' triumphs and creation stories, `calm` for the world and its gods
being introduced.

## Sound effects

Moderate, to lift the storytelling.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a boom under the opening title, a whoosh
  on chapter cards.
- Ambience: `wind` on mountains and voyages, `sea` for sea myths, `fire` for forges and the
  underworld, `rumble` for a god's anger, `drone` for a prophecy; 10–40 s, a handful per video. A real
  recording (`sfx.py search`: "lyre", "temple bell", "ship oars") when it fits.

## Description

Hook, chapters, "the sources of this myth" (the ancient texts named), then sources/credits for the art
(artist, museum, licence), then hashtags.
