# Production style: science and space

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

Curious, precise and clear: one big question, answered step by step, with the scale and the numbers
made understandable. Excited about the ideas, never sensational. Uncertain things are said to be
uncertain.

## Material

- `commons` for scientific images (NASA, ESA, NOAA and other public-domain agencies' images are
  there: search the mission, object or instrument by name, 2–6 images per key), portraits of the
  scientists, historic instruments; `loc` (with `"dates"`) for the history of a discovery; `loc_film`
  for historic launches and experiments. English queries.
- **Cards and diagrams carry the explanation**: a card for every key number (with its unit and what it
  compares to), the scale of things, the steps of a process. Maps for places on Earth.
- About one image per 7–9 s.
- Artist's impressions are fine when they are labelled as such (a name tag: "artist's impression").
  Never present a generated or artist's picture as a real photograph.

## What to reject

Unlabelled artist's impressions presented as photographs, sci-fi film stills, pseudo-scientific
diagrams, pictures of the wrong planet, cell or machine, low-resolution scans of a picture that exists
in high resolution, surgery and injury pictures in medicine topics, duplicates.

## Music

The `ambient` score: a wide, slow pad. `calm` for explanation, `hopeful` for a discovery or a launch,
`tense` for a danger or an open problem, `somber` for a failure or a loss.

## Sound effects

Light and precise.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a riser into the opening title, a whoosh
  on chapter cards, a pop when a map or diagram appears.
- Add a `ding` on a surprising number and a `click` on the steps of a list; keep within
  `sfx.max_per_minute`.
- Ambience: a `drone` under space scenes, a `rumble` for a launch or an eruption, briefly. A real
  recording (`sfx.py search`: "rocket launch", "geiger counter", "radio telescope") when the subject has
  a sound of its own. Space itself is silent: never whooshes on spacecraft moving in space.

## Description

Hook (the question), chapters, a "key numbers" line, then sources/credits (agencies and papers named),
then hashtags.
