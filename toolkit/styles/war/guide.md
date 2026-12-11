# Production style: military history

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

A firm, precise account of battles, campaigns and the people who fought them. The narration carries
the strategy; the pictures put the viewer on the ground. Respect for the dead of every side: no
glorifying, no gore.

## Material

- Period photographs and films first: `loc` (with `"dates"`), `commons` (specific battles, ships,
  aircraft, commanders, 1–4 images per key), `loc_film` (newsreels, training films). English queries.
- **Maps carry the campaign** (`maps.py`): a map whenever the narration moves troops, names a front or
  compares positions; borders of the time, highlighting and labels for the sides and places.
- About one image per 6–8 s of narration: 200–350 images for a 45-minute video.
- Weapons, ships and uniforms must be the right ones for the war and the side; check the caption.
- Never fabricate a "photo" of a real battle; generated visuals must read as maps, diagrams or cards.

## What to reject

Photographs of the dead or wounded in close-up, executions, atrocity images used for shock (an
atrocity the narration names may be shown by a distant or aftermath picture, never by bodies);
equipment from another war or side; re-enactments and film stills presented as real; modern
memorials when the narration is about the battle itself; propaganda posters, unless the narration is
about propaganda (then say so on screen with a name tag); duplicates.

## Music

The `chamber` score. `tense` for the build-up and the fighting, `somber` for losses and aftermaths,
`hopeful` for a turning point or the peace, `calm` for background and reflection.

## Sound effects

Present but under the voice.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a boom under the opening title, a whoosh
  on chapter cards and when a map appears.
- Ambience: distant `rumble` under a few battle scenes, `wind` on an empty battlefield, `sea` under
  naval chapters; 10–40 s each, a handful per video. A real recording from Commons/Freesound
  (`sfx.py search`: "distant artillery", "ship engine room", "morse code") when the scene has a sound
  of its own.
- Never close gunfire, explosions or screams on real photographs: the pictures are evidence and the
  sound must not stage the event.

## Description

Hook, chapters, a short "forces and dates" line, then sources/credits listing every archive and film
(with their collection names), then hashtags.
