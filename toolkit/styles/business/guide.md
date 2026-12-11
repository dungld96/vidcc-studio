# Production style: business and economics

How this channel makes its videos. The app's playbook says how the tools work; this guide says what
this channel wants from them. Follow it at every stage; the brief of a video wins where they differ,
and the channel's notes (`channel/notes.md`) add to it. The numbers (look, music, sound effects)
are in `style.json` next to this file: never change them, they are the human's.

## Tone

Clear, sharp storytelling about companies, markets and money: who made which decision, why, and what
it cost or earned. Facts and numbers are exact and traceable; no hype, no financial advice.

## Material

- `commons` for founders, products, buildings, stores, factories and cities (by name; 2–6 images per
  key), `loc` (with `"dates"`) for historic companies, advertising and industry; `loc_film` for historic
  factories and trade. English queries.
- The channel's own clips (`channel/clips/`) for cities, offices, trading floors and B-roll.
- **Cards carry the numbers**: every amount, percentage, date and ranking the narration states gets a
  card (with its currency, year and source); maps for markets, factories and trade routes.
- About one image per 5–7 s: the rhythm is modern and quick.
- Never fabricate a "photo" of a real person, product or event; generated visuals read as charts,
  maps or cards.

## What to reject

Logos and adverts used as the main picture for long (a product or building is better); the wrong
company, product generation or person; generic stock clichés (handshakes, piles of cash, people
pointing at screens); watermarked images; low-resolution screenshots; duplicates.

## Music

The `ambient` score: modern and understated. `hopeful` for growth and success, `tense` for a crisis, a
rival or a gamble, `calm` for explanation, `somber` for a collapse.

## Sound effects

They mark the numbers.
- Accents from `style.json` → `sfx.accents` (`sfx.py auto`): a riser into the opening title, a swoosh on
  chapter cards, a pop on maps, a click on name tags.
- Add a `ding` on a striking number and a `click` on list items; keep within `sfx.max_per_minute`, never
  two in the same second. A specific recording (`sfx.py search`: "cash register", "stock exchange
  bell", "typewriter") on the moment it fits.
- No ambience beds: they muddy a clean mix.

## Description

Hook (the question or the number), chapters, a "key numbers" line, sources/credits (reports, filings,
archives named), a line saying it is not financial advice, then hashtags.
