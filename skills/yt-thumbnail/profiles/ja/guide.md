# How this channel writes its thumbnails (Japanese)

The channel's own part of the thumbnail skill: read it before writing the words. The look, the
fonts and the limits are in `style.json` next to this file; the steps are in the skill's SKILL.md.

## Words

- **The headline, not the topic.** The biggest text says what is surprising in THIS video: a
  number, a person, an image (「敵兵6000人が / 温泉に!?」, 「選挙の6日後 / クーデター」). The
  event's name (日露戦争, 二・二六事件) is only the small label: almost every competing video
  shows it too, so it gives nobody a reason to click.
- `headline`: 1–2 lines, ≤ 9 characters each, ≤ 16 in all (punctuation not counted). Line 1 sets
  the scene, line 2 is the **punch** (yellow, the biggest text). One line is fine when it says it all.
- It holds **one concrete thing from this video**: a number (6000人, 6日後), a person (乃木, 小村),
  or an image (東京が燃えた, 温泉). Never the event's name alone.
- Write from the video's **emotional angle**: pride, humanity between enemies, a person's fate, a
  paradox. A plain statement of the surprise usually beats a bare question (「なぜ？」 alone tells nothing).
- Avoid the stock phrases every channel in the niche uses (「勝ったのに…」, 「…の真実」,
  「…は本当か」, 「知られざる…」); use a detail only this script has.
- `label`: the topic and year, ≤ 12 characters (「日露戦争・1905」).
- `facts`: write each number and name **as the subtitles or script say it**: 「六千人」, 「6,000人」
  and 「６０００人」 all match 6000人.

## Pictures

- War history: soldiers, leaders, ships, prints, maps; never bodies or wounds.
- Prefer a face with expression > a person doing something > one dramatic object (a ship firing).

## Examples

`examples/`: `headline_*` are the current style (`examples/src/` holds their pictures, so they can
be re-made); the others are the older hook/title style, kept as the control of a Test & Compare.
