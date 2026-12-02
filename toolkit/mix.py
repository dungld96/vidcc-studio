#!/usr/bin/env python3
"""Mix narration with background music and normalise loudness.

  python mix.py <project> [--preview START DUR]

Reads   input/<narration audio>, work/audio.json, work/audio/music.wav (generated) or the
        user's track (work/audio.json "file"; looped and faded to the video length)
Writes  work/audio/mix.m4a (AAC 192k, two-pass loudnorm to target_lufs)
        work/audio/preview.m4a with --preview (single pass, quick listening check)

The music ducks under the voice (sidechain compression): it sits level_db below
the narration in pauses and about duck_db lower while someone speaks. With
"music": false the narration is only loudness-normalised. A content fingerprint
in work/audio/mix.json skips the work when nothing changed.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (audio_config, ffmpeg_bin, loudness, media_duration, project_from_argv,  # noqa: E402
                          read_json, update_stage, write_json)


def fingerprint(path: Path) -> str:
    h = hashlib.sha1(str(path.stat().st_size).encode())
    with open(path, "rb") as f:
        h.update(f.read(65536))
    return h.hexdigest()


def music_input(p, cfg, dur):
    if not cfg["music"]:
        return None
    if cfg["source"] == "file":
        if not cfg.get("file") or not p.abs(cfg["file"]).exists():
            sys.exit("audio.json: source is 'file' but the music file is missing")
        return p.abs(cfg["file"])
    m = p.work / "audio" / "music.wav"
    if not m.exists():
        sys.exit("no generated music yet: run music.py first")
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--preview", nargs=2, type=float, metavar=("START", "DUR"))
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    cfg = audio_config(p)
    voice = p.find_input(".mp3", ".wav", ".m4a", ".aac", ".flac")
    if not voice:
        sys.exit("no narration audio in input/")
    dur = media_duration(voice)
    music = music_input(p, cfg, dur)
    out_dir = p.work / "audio"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / ("preview.m4a" if a.preview else "mix.m4a")

    key = hashlib.sha1(json.dumps({"cfg": cfg, "voice": fingerprint(voice),
                                   "music": fingerprint(music) if music else None, "v": 1}, sort_keys=True).encode()).hexdigest()
    meta = read_json(out_dir / "mix.json", {}) or {}
    if not a.preview and not a.force and out.exists() and meta.get("key") == key:
        print(f"{p.rel(out)} up to date")
        return

    if not a.preview:  # a listening check must not move the stage board
        update_stage(p, "deliver", "running", 0.6, "Mixing narration and music")
    v_lufs = loudness(voice)
    trim_in, trim_out = [], []
    if a.preview:
        s, d = a.preview
        trim_in = ["-ss", str(s), "-t", str(d)]
    inputs = [*trim_in, "-i", str(voice)]
    if music:
        m_lufs = loudness(music)
        gain_db = (v_lufs + cfg["level_db"]) - m_lufs
        loop = ["-stream_loop", "-1"] if cfg["source"] == "file" else []
        inputs += [*loop, *trim_in, "-i", str(music)]
        # Sidechain: ratio chosen so speech pulls the music down by about duck_db.
        ratio = max(1.5, min(20.0, 1 + cfg["duck_db"] / 1.6))
        fade = f",afade=t=out:st={max(0, dur - 8):.2f}:d=8" if cfg["source"] == "file" and not a.preview else ""
        graph = (f"[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=2[v][sc];"
                 f"[1:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain_db:.2f}dB,atrim=0:{dur:.3f}{fade}[m];"
                 f"[m][sc]sidechaincompress=threshold=0.025:ratio={ratio:.2f}:attack=150:release=1400:makeup=1[md];"
                 f"[v][md]amix=inputs=2:normalize=0:duration=first[mix]")
    else:
        graph = "[0:a]aresample=48000,aformat=channel_layouts=stereo[mix]"
    tgt = cfg["target_lufs"]
    if a.preview:
        subprocess.run([ffmpeg_bin(), "-v", "error", "-y", *inputs, "-filter_complex",
                        graph + f";[mix]loudnorm=I={tgt}:TP=-1.5:LRA=11[o]", "-map", "[o]",
                        "-c:a", "aac", "-b:a", "192k", str(out)], check=True)
        print(p.rel(out))
        return
    wav = out_dir / "mix.wav"
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", *inputs, "-filter_complex", graph, "-map", "[mix]",
                    "-c:a", "pcm_s24le", str(wav)], check=True)
    update_stage(p, "deliver", progress=0.75, message="Normalising loudness")
    res = subprocess.run([ffmpeg_bin(), "-nostats", "-i", str(wav), "-af",
                          f"loudnorm=I={tgt}:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    j = json.loads(res[res.rindex("{"):res.rindex("}") + 1])
    ln = (f"loudnorm=I={tgt}:TP=-1.5:LRA=11:measured_I={j['input_i']}:measured_TP={j['input_tp']}:"
          f"measured_LRA={j['input_lra']}:measured_thresh={j['input_thresh']}:offset={j['target_offset']}:linear=true")
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(wav), "-af", ln, "-ar", "48000",
                    "-c:a", "aac", "-b:a", "192k", str(out)], check=True)
    wav.unlink(missing_ok=True)
    write_json(out_dir / "mix.json", {"key": key, "voice_lufs": v_lufs, "music": bool(music), "target_lufs": tgt})
    print(f"{p.rel(out)}  narration {v_lufs:.1f} LUFS -> {tgt} LUFS, music {'on' if music else 'off'}")


if __name__ == "__main__":
    main()
