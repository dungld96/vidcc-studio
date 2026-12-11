# Production style: mystery and true crime

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

Quiet suspense: the narration lays out what is known, what is not, and the theories, step by step.
The pictures are places, documents and the people involved as they were in life. It is about
understanding, never about horror; the victims are people with families.

## Material

- Archive pictures of the places, the period and the documents: `loc` (with `"dates"`), `commons`
  (specific people, buildings, newspapers of the time), `loc_film` for the period. English queries.
- **Maps and cards are the evidence board**: a map for every place in the story (where it happened,
  the routes, the distances), cards for dates, times and the timeline.
- About one image per 8–10 s; a slow pace lets the tension build.
- Never fabricate a "photo" of the case, a suspect or a victim; generated visuals read as maps,
  diagrams or cards.

## What to reject

Crime-scene and autopsy photographs, bodies, blood, anything that shows a victim's suffering;
pictures of a living private person who is not part of the public record; "creepy" stock images
(skulls, ghosts, horror-film stills); the wrong person or place; colour snapshots of a period case;
duplicates.

## Music

The `ambient` score: a dark, slow pad with no pulse. `tense` for the night itself and the turns of the
investigation, `somber` for the loss and the families, `calm` for background and the closing
reflection. `ambient` with `tense` is the channel's usual sound.

## Sound effects

Sparse; they build unease, never shock.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a riser into the opening title, a whoosh
  on chapter cards.
- Ambience is part of the style: `drone` or `heartbeat` under the tensest scenes, `rain` or `wind`
  for a night outdoors, `tick` when time is running out; 10–40 s each, a few per chapter at most.
  A real recording (`sfx.py search`: "night forest", "old clock", "radio static") when the place has
  a sound of its own.
- Never screams, gunshots, breaking glass or anything that re-enacts the crime.

## Description

Hook (the question the video answers), chapters, a respectful line about the people involved, then
sources/credits (archives, newspapers and reports named), then hashtags.
