#!/usr/bin/env python3
"""Join rendered segments, mix narration + background music, and write delivery files.

  python assemble.py <project> [--name final] [--light | --no-light] [--raw-audio]

Channel intro/outro: if project.json has "intro"/"outro" ({"name", "path"}), the clips are
normalised to the render format (1920x1080, 25 fps, same x264 settings, -14 LUFS) into
work/stock/ and joined around the video by stream copy, so the main video is not re-encoded.
Chapter times in output/chapters.txt are shifted by the intro length.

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


def _probe(path: Path) -> str:
    return subprocess.run([ffmpeg_bin(), "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr


def normalise_clip(p, src: Path, kind: str, timescale: str, preset: str, crf: int) -> Path | None:
    """Re-encode a channel clip to match the rendered segments so it can be joined by stream copy."""
    import hashlib
    st = src.stat()
    key = hashlib.sha1(f"{src}|{st.st_size}|{int(st.st_mtime)}|{timescale}|{preset}|{crf}|v2".encode()).hexdigest()[:12]
    out = p.work / "stock" / f"{kind}_{key}.mp4"
    if out.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    for old in out.parent.glob(f"{kind}_*.mp4"):
        old.unlink()
    has_audio = "Audio:" in _probe(src)
    inputs = ["-i", str(src)]
    if not has_audio:
        inputs += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
    vf = ("scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,"
          "fps=25,setsar=1,format=yuv420p")
    af = "aresample=48000,aformat=channel_layouts=stereo" + (",loudnorm=I=-14:TP=-1.5:LRA=11" if has_audio else "")
    tmp = out.with_suffix(".part.mp4")
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", *inputs, "-map", "0:v:0", "-map", "0:a:0" if has_audio else "1:a:0",
                    "-vf", vf, "-af", af, "-shortest", "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-g", "50",
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                    "-video_track_timescale", timescale, "-movflags", "+faststart", str(tmp)], check=True)
    tmp.replace(out)
    return out


def add_intro_outro(p, body: Path, meta: dict) -> float:
    """Join intro/outro around `body` in place. Returns the intro duration (0 if none)."""
    import re as _re
    clips = {}
    for kind in ("intro", "outro"):
        c = meta.get(kind) or {}
        path = Path(c["path"]) if c.get("path") else None
        if path and path.exists():
            clips[kind] = path
        elif path:
            print(f"WARNING: {kind} '{c.get('name')}' not found at {path}; skipped")
    if not clips:
        return 0.0
    update_stage(p, "deliver", "running", 0.88, "Adding channel intro/outro")
    m = _re.search(r"(\d+) tbn", _probe(body))
    timescale = m.group(1) if m else "12800"
    rcfg = read_json(p.work / "render.json", {}) or {}
    preset, crf = rcfg.get("preset", "faster"), int(rcfg.get("crf", 23))
    parts = []
    if "intro" in clips:
        parts.append(normalise_clip(p, clips["intro"], "intro", timescale, preset, crf))
    parts.append(body)
    if "outro" in clips:
        parts.append(normalise_clip(p, clips["outro"], "outro", timescale, preset, crf))
    lst = p.work / "stock" / "join.txt"
    lst.write_text("".join(f"file '{x.as_posix()}'\n" for x in parts), encoding="utf-8")
    joined = body.with_name(body.stem + ".joined.mp4")
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy",
                    "-movflags", "+faststart", str(joined)], check=True)
    joined.replace(body)
    return media_duration(parts[0]) if "intro" in clips else 0.0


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
    meta = read_json(p.root / "project.json", {}) or {}
    intro_len = add_intro_outro(p, tmp, meta)
    tmp.replace(out)
    dur = media_duration(out)
    res = {"video": p.rel(out), "duration": dur, "bytes": out.stat().st_size}
    chapters = plan.get("chapters", [])
    if chapters:
        lines = ["00:00 " + (title if plan["shots"][0]["kind"] == "opening" else chapters[0]["title"])]
        for c in chapters:
            if c["s"] < 1 and lines:
                continue
            lines.append(f"{fmt(c['s'] + intro_len)} {(c['num'] + '　' if c['num'] else '')}{c['title']}")
        (p.output / "chapters.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        res["chapters"] = "output/chapters.txt"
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
