#!/usr/bin/env python3
"""Draw stylised historical maps from a JSON spec (no network needed).

  python maps.py <project> [--spec work/gen/maps.json]

maps.json — written by the agent:
  [
    {
      "id": "map_eastasia",
      "title": "1900年頃の東アジア",
      "extent": [112, 150, 28, 54],                 # lon_min, lon_max, lat_min, lat_max
      "labels":  [[138.5, 37.2, "日本", 72]],         # lon, lat, text, font size
      "markers": [[139.7, 35.7, "東京", "dot"]],      # kind: dot | star
      "lines":   [{"pts": [[121,38],[123,41]], "color": "#dc4632", "width": 10, "dashed": false}],
      "highlight": {"North Korea": "#963c2d"}        # country names as in Natural Earth
    }
  ]

Each map is saved to work/gen/<id>.jpg (2560x1440) and registered in the asset
library with key "map:<id>" and status approved.
"""
import argparse
import hashlib
import json
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import font, project_from_argv, read_json, write_json  # noqa: E402

W, H = 2560, 1440
SEA = (24, 32, 38)
LAND = (92, 80, 60)
BORDER = (60, 52, 40)
GRID = (32, 42, 50)
TXT = (240, 228, 200)


def load_polys():
    topo = json.loads((Path(__file__).resolve().parent / "data" / "countries-50m.json").read_text())
    sc, tr = topo["transform"]["scale"], topo["transform"]["translate"]
    arcs = []
    for a in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in a:
            x += dx
            y += dy
            pts.append((x * sc[0] + tr[0], y * sc[1] + tr[1]))
        arcs.append(pts)

    def ring(r):
        pts = []
        for i in r:
            pts.extend(arcs[i] if i >= 0 else arcs[~i][::-1])
        return pts

    polys = []
    for g in topo["objects"]["countries"]["geometries"]:
        name = (g.get("properties") or {}).get("name", "")
        parts = [g["arcs"]] if g["type"] == "Polygon" else g["arcs"] if g["type"] == "MultiPolygon" else []
        for part in parts:
            polys.append((name, [ring(r) for r in part]))
    return polys


def hexrgb(c, default):
    if not c:
        return default
    if isinstance(c, (list, tuple)):
        return tuple(c)
    c = c.lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def draw(spec, polys, out: Path):
    import numpy as np
    from PIL import Image, ImageDraw
    lon0, lon1, lat0, lat1 = spec["extent"]
    k = math.cos(math.radians((lat0 + lat1) / 2))
    s = min(W / ((lon1 - lon0) * k), H / (lat1 - lat0))
    cx, cy = (lon0 + lon1) / 2, (lat0 + lat1) / 2

    def P(lon, lat):
        return (W / 2 + (lon - cx) * k * s, H / 2 - (lat - cy) * s)

    img = Image.new("RGB", (W, H), SEA)
    d = ImageDraw.Draw(img)
    for lo in range(-180, 181, 5):
        d.line([P(lo, -80), P(lo, 85)], fill=GRID, width=1)
    for la in range(-80, 86, 5):
        d.line([P(-180, la), P(180, la)], fill=GRID, width=1)
    hl = {kk: hexrgb(v, (150, 60, 45)) for kk, v in (spec.get("highlight") or {}).items()}
    for name, rings in polys:
        col = hl.get(name, LAND)
        for i, r in enumerate(rings):
            if any(abs(a[0] - b[0]) > 90 for a, b in zip(r[:-1], r[1:])):
                continue
            if max(q[1] for q in r) > 80 or min(q[1] for q in r) < -60:
                continue
            pts = [P(*q) for q in r]
            if len(pts) >= 3:
                d.polygon(pts, fill=col if i == 0 else SEA, outline=BORDER)
    for ln in spec.get("lines", []):
        q = [P(*pt) for pt in ln["pts"]]
        col, wd = hexrgb(ln.get("color"), (220, 70, 50)), int(ln.get("width", 8))
        if ln.get("dashed"):
            for a, b in zip(q[:-1], q[1:]):
                n = max(1, int(math.dist(a, b) / 18))
                for j in range(0, n, 2):
                    t0, t1 = j / n, min(1, (j + 1) / n)
                    d.line([(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0),
                            (a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1)], fill=col, width=wd)
        else:
            d.line(q, fill=col, width=wd, joint="curve")
    fm = font("serif", 44)
    for lon, lat, txt, kind in spec.get("markers", []):
        x, y = P(lon, lat)
        if kind == "star":
            d.ellipse([x - 16, y - 16, x + 16, y + 16], fill=(200, 40, 30), outline=(255, 230, 200), width=4)
        else:
            d.ellipse([x - 10, y - 10, x + 10, y + 10], fill=(240, 220, 170), outline=(30, 20, 10), width=3)
        if txt:
            d.text((x + 22, y - 30), txt, font=fm, fill=TXT, stroke_width=5, stroke_fill=(10, 10, 10))
    for lon, lat, txt, sz in spec.get("labels", []):
        x, y = P(lon, lat)
        d.text((x, y), txt, font=font("serif", int(sz)), fill=(250, 240, 215), anchor="mm",
               stroke_width=max(3, int(sz) // 12), stroke_fill=(15, 12, 8))
    if spec.get("title"):
        d.rectangle([0, 0, W, 130], fill=(0, 0, 0))
        d.text((80, 65), spec["title"], font=font("serif", 64), fill=(235, 215, 170), anchor="lm")
    a = np.asarray(img).astype(np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    v = 1 - 0.55 * (((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2) / 2
    a *= np.clip(v, 0.35, 1)[..., None]
    a += np.random.default_rng(1).normal(0, 5, a.shape[:2])[..., None]
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(out, quality=92)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--spec", default="work/gen/maps.json")
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    specs = read_json(p.abs(a.spec))
    if not specs:
        sys.exit(f"no map spec at {a.spec}")
    polys = load_polys()
    mpath = p.assets / "manifest.json"
    man = read_json(mpath, {"assets": [], "done_queries": []})
    for spec in specs:
        out = p.gen / f"{spec['id']}.jpg"
        draw(spec, polys, out)
        rel = p.rel(out)
        aid = hashlib.md5(rel.encode()).hexdigest()[:10]
        man["assets"] = [x for x in man["assets"] if x["id"] != aid]
        man["assets"].append({"id": aid, "uid": "local:" + rel, "keys": ["map:" + spec["id"]], "source": "generated",
                              "title": spec.get("title") or spec["id"], "kind": "image", "file": rel,
                              "status": "approved", "license": "Created for this project (Natural Earth data)",
                              "generated": True, "addedAt": time.time()})
        print(rel)
    write_json(mpath, man)


if __name__ == "__main__":
    main()
