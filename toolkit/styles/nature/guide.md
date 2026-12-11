# Production style: nature and geography

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

Wonder and clarity: a land, a river, an animal or a climate explained so the viewer sees it and
understands why it is so. Calm, generous pacing; the pictures are the reward.

## Material

- **Colour photographs of real places and animals**: `commons` (search the place or species by name,
  and its scientific name for animals; 2–6 images per key), `loc` for historic photographs and old
  maps of the place (with `"dates"`), `loc_film` for historic footage. English queries.
- The channel's own clips (`channel/clips/`) when they fit: moving water, sky and land are worth more
  than stills here.
- **Maps for every place** (`maps.py`): where it is, its size against something known, routes,
  rivers, borders.
- About one image per 6–8 s; prefer wide, sharp, high-resolution pictures.
- Never fabricate a "photo" of a real place or animal; generated visuals read as maps, diagrams or
  cards.

## What to reject

Low-resolution, blurry or heavily processed pictures (HDR, oversaturated); the wrong species or a
look-alike place; zoo and captivity pictures when the narration is about the wild; dead or injured
animals; watermarked images; tourists in the foreground; duplicates.

## Music

The `chamber` score. `calm` by default, `hopeful` for a sunrise, a migration, a recovery; `tense` for
a storm, a predator, a disaster; `somber` for loss and extinction.

## Sound effects

Nature is the sound effect.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a soft whoosh on chapter cards and maps.
- Ambience is part of the style: a bed under most landscape scenes, matched to the place: `wind` for
  mountains and plains, `sea` for coasts, `rain` for forests and monsoons, `rumble` for a storm or a
  volcano; 15–60 s each, faded under the voice. A real recording (`sfx.py search`: "birdsong forest",
  "river stream", "whale song", "jungle night") is better than a made bed: fetch one whenever the place
  or animal has a sound of its own, and keep good ones in the channel's library.
- Never a sound from another place or species than the picture.

## Description

Hook, chapters, a short "where it is" line, then sources/credits (photographers and licences), then
hashtags.
