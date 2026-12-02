#!/usr/bin/env python3
"""Join rendered segments, mix narration + background music, and write delivery files.

  python assemble.py <project> [--name final] [--light | --no-light] [--raw-audio]

Audio goes through music.py (if generated music is enabled and missing) and mix.py
(ducking + loudness normalisation, see work/audio.json) unless --raw-audio is given.

Writes output/<name>.mp4 (stream copy of the segments + AAC audio, faststart),
optionally output/<name>_light.mp4 (smallest watchable preview: 720p, constant quality;
turned on by --light or "light": true in project.json, skipped if not smaller than the original),
and output/chapters.txt (YouTube chapter list from the plan).
"""
import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import audio_config, ffmpeg_bin, media_duration, project_from_argv, read_json, update_stage, write_json  # noqa: E402


def fmt(t):
    t = int(t)
    return f"{t // 3600}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60:02d}:{t % 60:02d}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--name", default="final")
    ap.add_argument("--light", dest="light", action="store_true", default=None, help="also write a small preview copy")
    ap.add_argument("--no-light", dest="light", action="store_false")
    ap.add_argument("--light-mb", type=float, default=0, help=argparse.SUPPRESS)  # legacy: treated as --light
    ap.add_argument("--raw-audio", action="store_true", help="skip music/loudness mixing, use the narration as is")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    plan = read_json(p.work / "plan.json")
    audio = p.find_input(".mp3", ".wav", ".m4a", ".aac", ".flac")
    lst = p.segments / "list.txt"
    names = [l.split("'")[1] for l in lst.read_text(encoding="utf-8").splitlines() if "'" in l]
    missing = [n for n in names if not (p.segments / n).exists()]
    if missing:
        sys.exit(f"missing segments: {missing[:5]} — run render.py")
    update_stage(p, "deliver", "running", 0.1, "Assembling final video")
    audio_codec = ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
    if not a.raw_audio:
        # Background music + loudness normalisation (cached when nothing changed).
        cfg = audio_config(p)
        if cfg["music"] and cfg["source"] == "generated" and not (p.work / "audio" / "music.wav").exists():
            subprocess.run([sys.executable, str(Path(__file__).with_name("music.py")), str(p.root)], check=True)
        subprocess.run([sys.executable, str(Path(__file__).with_name("mix.py")), str(p.root)], check=True)
        audio = p.work / "audio" / "mix.m4a"
        audio_codec = ["-c:a", "copy"]
        update_stage(p, "deliver", "running", 0.85, "Muxing video and audio")
    out = p.output / f"{a.name}.mp4"
    tmp = p.output / f"{a.name}.part.mp4"
    title = plan.get("title") or a.name
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-i", str(audio),
                    "-map", "0:v", "-map", "1:a", "-c:v", "copy", *audio_codec,
                    "-movflags", "+faststart", "-metadata", f"title={title}", str(tmp)], check=True)
    tmp.replace(out)
    dur = media_duration(out)
    res = {"video": p.rel(out), "duration": dur, "bytes": out.stat().st_size}
    chapters = plan.get("chapters", [])
    if chapters:
        lines = ["00:00 " + (title if plan["shots"][0]["kind"] == "opening" else chapters[0]["title"])]
        for c in chapters:
            if c["s"] < 1 and lines:
                continue
            lines.append(f"{fmt(c['s'])} {(c['num'] + '　' if c['num'] else '')}{c['title']}")
        (p.output / "chapters.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        res["chapters"] = "output/chapters.txt"
    meta = read_json(p.root / "project.json", {}) or {}
    want_light = a.light if a.light is not None else bool(a.light_mb or meta.get("light"))
    light = p.output / f"{a.name}_light.mp4"
    if want_light:
        # Smallest watchable preview: 720p at constant quality (size follows the content),
        # mono-ish low-bitrate audio. Kept only if it really is smaller than the original.
        update_stage(p, "deliver", progress=0.9, message="Encoding a light preview copy (720p)")
        tmp_l = p.output / f"{a.name}_light.part.mp4"
        subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(out), "-vf", "scale=-2:720:flags=lanczos",
                        "-c:v", "libx264", "-preset", "medium", "-crf", "30", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(tmp_l)], check=True)
        if tmp_l.stat().st_size < out.stat().st_size:
            tmp_l.replace(light)
            res["light"] = p.rel(light)
        else:
            tmp_l.unlink()
            light.unlink(missing_ok=True)
            print("light copy would not be smaller than the original; skipped")
    else:
        light.unlink(missing_ok=True)  # don't leave a stale preview of an older cut
    write_json(p.output / "delivery.json", res)
    update_stage(p, "deliver", "done", 1.0, f"{out.name}: {dur / 60:.1f} min, {out.stat().st_size / 1e6:.0f} MB")
    print(res)


if __name__ == "__main__":
    main()
