#!/usr/bin/env python3
"""Download archival films and cut styled 1920x1080 clips from them.

  python clips.py <project> contact <asset_id> [--every 20]   # contact sheet of a film
  python clips.py <project> cut [--spec work/clips/specs.json]

specs.json — written by the agent after looking at film contact sheets:
  [ {"id": "portsmouth_1", "film": "<asset id of a kind=film asset>", "start": 42, "dur": 16,
     "key": "clip_portsmouth", "title": "Envoys board the launch (Edison, 1905)", "sepia": true} ]

Films are cached in work/clips/src/. Each clip is pillarboxed onto a blurred
background, optionally sepia-toned, at the render fps (render.json, 25), no audio, and registered in the asset
library (kind "clip", status approved).
"""
import argparse
import hashlib
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import ffmpeg_bin, hold_lock, project_from_argv, read_json, upsert_asset, write_json  # noqa: E402
from fetch_assets import UA  # noqa: E402

SEPIA = "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131"


def film_path(p, asset):
    src = p.clips / "src"
    src.mkdir(parents=True, exist_ok=True)
    f = src / f"{asset['id']}.mp4"
    if not f.exists():
        req = urllib.request.Request(asset["video_url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=300) as r, open(f.with_suffix(".part"), "wb") as o:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                o.write(b)
        f.with_suffix(".part").rename(f)
    return f


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("cmd", choices=["contact", "cut"])
    ap.add_argument("asset", nargs="?")
    ap.add_argument("--every", type=float, default=20)
    ap.add_argument("--spec", default="work/clips/specs.json")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if a.cmd == "cut":
        hold_lock(p, "manifest")
    mpath = p.assets / "manifest.json"
    man = read_json(mpath, {"assets": []})
    fps = int((read_json(p.work / "render.json", {}) or {}).get("fps", 25))
    by_id = {x["id"]: x for x in man["assets"]}

    if a.cmd == "contact":
        asset = by_id.get(a.asset)
        if not asset or asset.get("kind") != "film":
            sys.exit("give the id of a film asset (python assets.py <project> list)")
        f = film_path(p, asset)
        out = p.work / "review" / f"film_{asset['id']}.jpg"
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(f), "-vf",
                        f"fps=1/{a.every},scale=320:-1,drawtext=text='%{{pts\\:hms}}':x=4:y=4:fontcolor=yellow:fontsize=18,tile=6x6",
                        "-frames:v", "1", str(out)], check=False)
        if not out.exists():  # drawtext needs fontconfig; retry without timestamps
            subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-i", str(f), "-vf",
                            f"fps=1/{a.every},scale=320:-1,tile=6x6", "-frames:v", "1", str(out)], check=True)
        print(f"{p.rel(out)}  (one frame every {a.every}s, left-to-right, top-to-bottom)")
        return

    specs = read_json(p.abs(a.spec), [])
    for sp in specs:
        film = by_id.get(sp["film"])
        if not film:
            print(f"skip {sp['id']}: unknown film {sp['film']}", file=sys.stderr)
            continue
        src = film_path(p, film)
        out = p.clips / f"{sp['id']}.mp4"
        tone = "," + SEPIA if sp.get("sepia", True) else ""
        fc = (f"[0:v]fps={fps},split[a][b];"
              "[a]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,boxblur=30:3,eq=brightness=-0.25[bg];"
              f"[b]scale=-2:1080,eq=contrast=1.08{tone}[fg];[bg][fg]overlay=(W-w)/2:0,vignette=PI/5,format=yuv420p")
        subprocess.run([ffmpeg_bin(), "-v", "error", "-y", "-ss", str(sp["start"]), "-t", str(sp.get("dur", 16)),
                        "-i", str(src), "-filter_complex", fc, "-an", "-c:v", "libx264", "-preset", "fast",
                        "-crf", "18", str(out)], check=True)
        rel = p.rel(out)
        aid = hashlib.md5(rel.encode()).hexdigest()[:10]
        upsert_asset(man, {"id": aid, "uid": "local:" + rel, "keys": [sp.get("key", "clip")], "source": film["source"],
                              "title": sp.get("title") or film["title"], "kind": "clip", "file": rel,
                              "page": film.get("page"), "license": film.get("license"), "film": film["id"],
                              "status": "approved", "addedAt": time.time()})
        print(rel)
    write_json(mpath, man)


if __name__ == "__main__":
    main()
