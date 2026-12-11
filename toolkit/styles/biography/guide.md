# Production style: biography

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

The life of one person, told closely and warmly: childhood, turning points, work, people around them,
legacy. The viewer should feel they know the person by the end. Fair to them: their faults are told
plainly, without mockery.

## Material

- **The person first**: portraits at every age the narration reaches (`commons` for the person by
  name, 2–6 images per key; `loc` with `"dates"` for their time and places), their work (documents,
  inventions, paintings, buildings), the people around them, the places they lived. `loc_film` when
  they were filmed. English queries.
- Show the person's age right: a portrait from the decade the narration is in.
- About one image per 8–10 s; hold a good portrait longer on an emotional line.
- Maps for journeys and the places of their life; cards for dates and quotes.
- Never fabricate a "photo" of the person; generated visuals read as maps or cards.

## What to reject

Another person with the same name; portraits from the wrong decade of their life; modern statues and
plaques when the narration is about the living person; caricatures, unless the narration is about
them; pictures of their death; duplicates.

## Music

The `chamber` score. Follow the chapters of the life: `hopeful` for youth and success, `tense` for a
struggle, `somber` for loss and the end, `calm` for quiet passages and the legacy.

## Sound effects

Almost none: the voice and the face carry the video.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a soft whoosh on chapter cards.
- Ambience: a rare bed where a place matters to the life (the sea of a sailor's youth, a fire in a
  workshop), 10–30 s, a few per video.

## Description

Hook (who they were in one line), chapters (the stages of the life), key dates, then sources/credits,
then hashtags.
