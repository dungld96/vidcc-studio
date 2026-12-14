#!/usr/bin/env python3
"""Mix narration with background music and normalise loudness.

  python mix.py <project> [--preview START DUR]

Reads   input/<narration audio>, work/audio.json, work/audio/music.wav (generated, or built from the
        channel's music library by music.py when "source" is "library") or the
        user's track (work/audio.json "file"; looped and faded to the video length)
Writes  work/audio/mix.m4a (AAC 192k, two-pass loudnorm to target_lufs)
        work/audio/preview.m4a with --preview (single pass, quick listening check)

Sound effects (sfx.py, as the channel's style says) come in two tracks it builds: accents, set
relative to the narration and never ducked, and ambience beds, ducked like the music.
The music ducks under the voice: it sits level_db below the narration in pauses and
duck_db lower while someone speaks. The ducking follows a gain curve computed from the
narration (50 ms frames, pauses shorter than 1.2 s bridged, 0.8 s ramps) instead of a
compressor, so the music does not "breathe" between sentences. With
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
import musiclib  # noqa: E402
import sfx  # noqa: E402
from vidcc.common import (audio_config, audio_duration, ffmpeg_bin, hold_lock, loudness, project_from_argv, replace_file,  # noqa: E402
                          read_json, update_stage, write_json)


def fingerprint(path: Path) -> str:
    h = hashlib.sha1(str(path.stat().st_size).encode())
    with open(path, "rb") as f:
        h.update(f.read(65536))
    return h.hexdigest()


ENV_SR = 1000          # sample rate of the ducking gain curve (upsampled by ffmpeg)


def duck_curve(voice: Path, dest: Path, duck_db: float) -> None:
    """Write the music gain (1.0 in pauses, -duck_db under speech) as a mono WAV."""
    import wave

    import numpy as np
    sr, fr_s, bridge_s, ramp_s = 8000, 0.05, 1.2, 0.8
    raw = subprocess.run([ffmpeg_bin(), "-v", "error", "-i", str(voice), "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32)
    fr = int(sr * fr_s)
    nf = max(1, len(x) // fr)
    e = np.sqrt((x[:nf * fr].reshape(nf, fr) ** 2).mean(1))
    act = e > max(1e-4, float(np.percentile(e, 60)) * 0.25)
    gap, i = int(bridge_s / fr_s), 0
    while i < nf:                       # bridge short pauses between words and sentences
        if act[i]:
            i += 1
            continue
        j = i
        while j < nf and not act[j]:
            j += 1
        if 0 < i and j < nf and j - i < gap:
            act[i:j] = True
        i = j
    target = np.where(act, 10 ** (-duck_db / 20), 1.0)
    k = int(ramp_s / fr_s)
    g = np.convolve(np.pad(target, (k, k), mode="edge"), np.ones(k) / k, mode="same")[k:-k]
    g = np.repeat(g, int(ENV_SR * fr_s))
    with wave.open(str(dest), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(ENV_SR)
        w.writeframes((np.clip(g, 0, 1) * 32767).astype("<i2").tobytes())


def music_input(p, cfg, dur):
    if not cfg["music"]:
        return None
    if cfg["source"] == "file":
        if not cfg.get("file") or not p.abs(cfg["file"]).exists():
            sys.exit("audio.json: source is 'file' but the music file is missing")
        return p.abs(cfg["file"])
    m = p.work / "audio" / "music.wav"
    if cfg["source"] == "library" and not musiclib.clips(p):
        print("the channel's music library is empty: no background music", flush=True)
        return None
    if not m.exists():
        sys.exit("no music yet: run music.py first")
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--preview", nargs=2, type=float, metavar=("START", "DUR"))
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if not a.preview:
        hold_lock(p, "render", wait=0)   # a preview writes only its own files and runs any time
    cfg = audio_config(p)
    voice = p.find_input(".mp3", ".wav", ".m4a", ".aac", ".flac")
    if not voice:
        sys.exit("no narration audio in input/")
    dur = audio_duration(p, voice)
    music = music_input(p, cfg, dur)
    out_dir = p.work / "audio"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / ("preview.m4a" if a.preview else "mix.m4a")

    plan_dur = float((read_json(p.work / "plan.json", {}) or {}).get("duration") or dur)
    fx_acc, fx_amb = sfx.build(p, plan_dur)
    # the tracks' own key (every cue, level and file): a fingerprint of the WAV's head would miss a cue added later on
    fx = (read_json(out_dir / "sfx_tracks.json", {}) or {}).get("key") if (fx_acc or fx_amb) else None
    keyd = {"cfg": cfg, "voice": fingerprint(voice), "music": fingerprint(music) if music else None, "v": 2}
    if fx_acc or fx_amb:          # without sound effects the key is what it was: an older mix stays up to date
        keyd["sfx"] = fx
    if music and cfg["source"] == "library":   # another clip in a later chapter changes neither size nor head
        keyd["built"] = (read_json(out_dir / "music.json", {}) or {}).get("composedAt")
    key = hashlib.sha1(json.dumps(keyd, sort_keys=True).encode()).hexdigest()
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
    parts, n_in = ["[0:a]aresample=48000,aformat=channel_layouts=stereo[v]"], 1
    mixed = ["[v]"]
    env_idx = None
    if music or fx_amb:
        env = out_dir / ("duck_preview.wav" if a.preview else "duck.wav")
        duck_curve(voice, env, float(cfg["duck_db"]))
        inputs += [*trim_in, "-i", str(env)]
        env_idx, n_in = n_in, n_in + 1
        users = int(bool(music)) + int(bool(fx_amb))
        parts.append(f"[{env_idx}:a]aresample=48000,pan=stereo|c0=c0|c1=c0" + (f",asplit={users}" if users > 1 else "")
                     + "".join(f"[g{k}]" for k in range(users)))
    g = 0
    if music:
        m_lufs = loudness(music)
        gain_db = (v_lufs + cfg["level_db"]) - m_lufs
        loop = ["-stream_loop", "-1"] if cfg["source"] == "file" else []
        inputs += [*loop, *trim_in, "-i", str(music)]
        fade = f",afade=t=out:st={max(0, dur - 8):.2f}:d=8" if cfg["source"] == "file" and not a.preview else ""
        parts.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={gain_db:.2f}dB,atrim=0:{dur:.3f}{fade}[m];"
                     f"[m][g{g}]amultiply[md]")
        mixed.append("[md]")
        n_in, g = n_in + 1, g + 1
    fx_gain = v_lufs - sfx.REF_DBFS      # a sound at 0 dB sits at the narration's loudness
    if fx_amb:
        inputs += [*trim_in, "-i", str(fx_amb)]
        parts.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={fx_gain:.2f}dB,atrim=0:{dur:.3f}[fa];"
                     f"[fa][g{g}]amultiply[fad]")
        mixed.append("[fad]")
        n_in, g = n_in + 1, g + 1
    if fx_acc:
        inputs += [*trim_in, "-i", str(fx_acc)]
        parts.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={fx_gain:.2f}dB,atrim=0:{dur:.3f}[fx]")
        mixed.append("[fx]")
        n_in += 1
    if len(mixed) > 1:
        parts.append("".join(mixed) + f"amix=inputs={len(mixed)}:normalize=0:duration=first[mix]")
        graph = ";".join(parts)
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
    part = out_dir / "mix.part.m4a"   # replaced at once: a cut-short run never leaves half a mix.m4a
    subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(wav), "-af", ln, "-ar", "48000",
                    "-c:a", "aac", "-b:a", "192k", str(part)], check=True)
    replace_file(part, out)
    wav.unlink(missing_ok=True)
    write_json(out_dir / "mix.json", {"key": key, "voice_lufs": v_lufs, "music": bool(music), "sfx": bool(fx_acc or fx_amb),
                                      "target_lufs": tgt})
    print(f"{p.rel(out)}  narration {v_lufs:.1f} LUFS -> {tgt} LUFS, music {'on' if music else 'off'}, "
          f"sound effects {'on' if fx_acc or fx_amb else 'off'}")


if __name__ == "__main__":
    main()
