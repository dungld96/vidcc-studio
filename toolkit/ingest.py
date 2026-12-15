#!/usr/bin/env python3
"""Take in the project's inputs and hand the agent a compact view of them (ingest stage).

  python ingest.py <project>                        check the inputs, write work/ingest.json + work/script.txt
  python ingest.py <project> cues [--from N] [--to M]
  python ingest.py <project> find "<words>" ["<words>" ...]

(no command)  Finds the narration audio, the subtitles and the script in input/, measures the audio by
         decoding it, checks the subtitles cover it (no cue past its end, nothing long left uncaptioned at
         the end), writes the script as plain text to work/script.txt (.docx included) and prints a short
         summary. All good: the ingest stage is marked done. A problem: printed as `PROBLEM: …`, exit 3,
         the stage left as it is (the agent tells the human, or marks it failed in autonomous mode).
cues     the subtitles as one compact line per cue: `index  m:ss.s  text` (no end times), a range of
         indexes when given. Cheaper than reading the .srt.
find     the cue where each phrase is spoken (a chapter title, a name): exact matches first (case,
         spacing and punctuation ignored, a phrase may run over two cues), else the closest ones.
"""
import argparse
import difflib
import re
import sys
import unicodedata
import zipfile
from pathlib import Path
from xml.etree import ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import audio_duration, parse_srt, project_from_argv, update_stage, write_json  # noqa: E402

AUDIO = (".mp3", ".wav", ".m4a", ".aac", ".flac")
SCRIPT = (".txt", ".md", ".docx")
TAIL = 15.0          # narration after the last cue longer than this: the subtitles stop short
OVER = 1.0           # a cue ending this much after the audio: subtitles of another cut


def fmt(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:04.1f}"


def docx_text(path: Path) -> str:
    """Paragraph text of a .docx (stdlib only: no extra dependency)."""
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    with zipfile.ZipFile(path) as z:
        root = ElementTree.fromstring(z.read("word/document.xml"))
    out = []
    for para in root.iter(f"{w}p"):
        parts = []
        for el in para.iter():
            if el.tag == f"{w}t" and el.text:
                parts.append(el.text)
            elif el.tag == f"{w}tab":
                parts.append("\t")
            elif el.tag in (f"{w}br", f"{w}cr"):
                parts.append("\n")
        out.append("".join(parts))
    return "\n".join(out).strip() + "\n"


def script_file(p) -> tuple[Path | None, list[Path]]:
    """The script among input/'s text files: the largest (references may sit next to it)."""
    files = sorted(f for f in p.input.iterdir() if f.is_file() and f.suffix.lower() in SCRIPT) if p.input.exists() else []
    return (max(files, key=lambda f: f.stat().st_size) if files else None), files


def script_text(path: Path) -> str:
    if path.suffix.lower() == ".docx":
        return docx_text(path)
    return path.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n")


def norm(s: str) -> str:
    """Casefolded, no punctuation, no spaces (so CJK and spaced scripts compare the same way)."""
    s = unicodedata.normalize("NFKC", s).casefold()
    return "".join(ch for ch in s if unicodedata.category(ch)[0] in "LN")


def summary(p) -> int:
    problems, notes = [], []
    srt = p.find_input(".srt")
    audio = p.find_input(*AUDIO)
    script, scripts = script_file(p)
    if not audio:
        problems.append("no narration audio in input/ (" + ", ".join(AUDIO) + ")")
    if not srt:
        problems.append("no subtitles (input/*.srt): the timing of every shot comes from them")
    dur = audio_duration(p, audio) if audio else 0.0
    cues = parse_srt(srt) if srt else []
    if srt and not cues:
        problems.append(f"{srt.name} holds no cue")
    if audio and cues:
        last = max(c["e"] for c in cues)
        if last > dur + OVER:
            problems.append(f"the subtitles run to {fmt(last)} but the narration lasts {fmt(dur)}: they belong to another cut")
        elif dur - last > TAIL:
            problems.append(f"the subtitles stop at {fmt(last)} but the narration lasts {fmt(dur)}: {dur - last:.0f} s uncaptioned")
        gaps = [(b["s"] - a["e"], a["i"]) for a, b in zip(cues, cues[1:])]
        big = max(gaps, default=(0, 0))
        if big[0] > TAIL:
            notes.append(f"longest gap between cues: {big[0]:.0f} s after cue {big[1]} ({fmt(cues[big[1]]['e'])})")
        if cues[0]["s"] > TAIL:
            notes.append(f"the first cue starts at {fmt(cues[0]['s'])}")
    text = ""
    if script:
        text = script_text(script)
        (p.work / "script.txt").write_text(text, encoding="utf-8")
    else:
        notes.append("no script file in input/ (.txt, .md, .docx): work from the subtitles' text")
    words = len(re.findall(r"\w+", text))
    info = {
        "audio": audio.name if audio else None, "duration": dur,
        "srt": srt.name if srt else None, "cues": len(cues), "last_cue_end": max((c["e"] for c in cues), default=0),
        "script": script.name if script else None, "script_files": [f.name for f in scripts],
        "script_chars": len(text), "script_words": words, "problems": problems, "notes": notes,
    }
    write_json(p.work / "ingest.json", info)

    print(f"audio     {info['audio'] or '-'}  {fmt(dur)} (decoded)")
    print(f"subtitles {info['srt'] or '-'}  {len(cues)} cues" + (f", last ends {fmt(info['last_cue_end'])}" if cues else ""))
    if script:
        print(f"script    {script.name}  {len(text)} characters, {words} words -> work/script.txt (read that, not the original)")
        if len(scripts) > 1:
            print("          other text files in input/: " + ", ".join(f.name for f in scripts if f != script))
    others = sorted(f.name for f in p.input.iterdir() if f.is_file() and f.suffix.lower() not in AUDIO + SCRIPT + (".srt",)) \
        if p.input.exists() else []
    if others:
        print("other     " + ", ".join(others))
    for n in notes:
        print("NOTE: " + n)
    for x in problems:
        print("PROBLEM: " + x)
    if problems:
        return 3
    update_stage(p, "ingest", "done", message=f"{fmt(dur)} narration, {len(cues)} cues" + (f", {words} words of script" if script else ""))
    print("Chapter cues: `ingest.py . find \"<chapter title>\" …`; the subtitles compactly: `ingest.py . cues`.")
    return 0


def load_cues(p) -> list[dict]:
    srt = p.find_input(".srt")
    if not srt:
        sys.exit("no input/*.srt")
    return parse_srt(srt)


def cmd_cues(p, a) -> int:
    cues = load_cues(p)
    lo = a.start if a.start is not None else 0
    hi = a.end if a.end is not None else len(cues) - 1
    for c in cues[lo:hi + 1]:
        print(f"{c['i']:>4}  {fmt(c['s']):>7}  {c['t']}")
    return 0


def cmd_find(p, a) -> int:
    cues = load_cues(p)
    keys = [norm(c["t"]) for c in cues]
    pairs = [keys[i] + (keys[i + 1] if i + 1 < len(keys) else "") for i in range(len(keys))]
    missing = 0
    for phrase in a.phrases:
        want = norm(phrase)
        if not want:
            continue
        hits = [i for i, k in enumerate(keys) if want in k]
        # a phrase split over two cues (and not inside the second one alone)
        hits += [i for i, k in enumerate(pairs) if want in k and want not in keys[i] and (i + 1 >= len(keys) or want not in keys[i + 1])]
        exact = bool(hits)
        if exact:
            hits.sort()
        else:
            scored = sorted(((difflib.SequenceMatcher(None, want, k).ratio(), i) for i, k in enumerate(keys)), reverse=True)
            hits = [i for r, i in scored[:3] if r >= 0.4]
        print(f"{phrase!r}: " + ("" if exact else "no exact match; closest first:" if hits else "not found"))
        missing += not hits
        for i in hits[:6]:
            print(f"  {i:>4}  {fmt(cues[i]['s']):>7}  {cues[i]['t']}")
    return 1 if missing else 0


def main():
    p = project_from_argv(sys.argv[:2])
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    sub = ap.add_subparsers(dest="cmd")
    c = sub.add_parser("cues")
    c.add_argument("--from", dest="start", type=int)
    c.add_argument("--to", dest="end", type=int)
    f = sub.add_parser("find")
    f.add_argument("phrases", nargs="+")
    a = ap.parse_args()
    if a.cmd == "cues":
        return cmd_cues(p, a)
    if a.cmd == "find":
        return cmd_find(p, a)
    return summary(p)


if __name__ == "__main__":
    sys.exit(main())
