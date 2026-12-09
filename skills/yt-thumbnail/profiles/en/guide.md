# How this channel writes its thumbnails (English)

The channel's own part of the thumbnail skill: read it before writing the words. The look, the
fonts and the limits are in `style.json` next to this file; the steps are in the skill's SKILL.md.
Edit this file to make it the channel's own: its tone, its topics, what it never says.

## Words

- **The headline, not the topic.** The biggest text says what is surprising in THIS video: a
  number, a person, an image ("6,000 Enemies / In Hot Springs", "Six Days Later / A Coup"). The
  event's name (Russo-Japanese War, D-Day) is only the small label: almost every competing video
  shows it too, so it gives nobody a reason to click.
- `headline`: 1–2 lines, ≤ 3 words each, ≤ 5 words in all. Line 1 sets the scene, line 2 is the
  **punch** (yellow, the biggest text). Short words: a long one shrinks the whole line, and
  check.py flags a punch smaller than 11% of the frame. Title Case; no full stop.
- It holds **one concrete thing from this video**: a number (6,000; 6 Days), a person (Nogi,
  Tōgō), or an image (Tokyo Burned, Hot Springs). Never the event's name alone.
- Write from the video's **emotional angle**: pride, humanity between enemies, a person's fate, a
  paradox. A plain statement of the surprise usually beats a bare question ("Why?" alone tells nothing).
- Avoid the stock phrases every channel in the niche uses ("The Truth About…", "…Explained",
  "You Won't Believe…", "The Untold Story…", "Nobody Talks About…"); use a detail only this script has.
- `label`: the topic and year, ≤ 5 words ("Russo-Japanese War · 1905"; the year is a word, "·" is not).
- `facts`: write each number and name **as the subtitles or script say it**: "6,000", "6000" and
  "six thousand" are different spellings; copy the one the subtitles use.
- The same video's YouTube title and thumbnail complete each other: never the same words on both,
  except the topic (the label and the spec's `topic`), which the title needs for search.

## Pictures

- History: people, leaders, ships, prints, maps; never bodies or wounds.
- Prefer a face with expression > a person doing something > one dramatic object.
