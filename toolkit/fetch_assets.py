#!/usr/bin/env python3
"""Search and download archival images (and list archival films) for a project.

  python fetch_assets.py <project> [--queries work/research/queries.json]

queries.json — written by the agent:
  [
    {"key": "togo", "query": "Togo Heihachiro", "source": "commons", "n": 3},
    {"key": "soldiers_jp", "query": "Japanese soldiers Russo-Japanese War", "source": "loc", "n": 10},
    {"key": "portsmouth_film", "query": "Russo-Japanese peace conference", "source": "loc_film", "n": 5}
  ]

Optional "dates": "1900/1910" limits Library of Congress results to that range
(strongly recommended — LoC search ranks modern items highly otherwise).

source: "loc" (Library of Congress photos, IIIF), "commons" (Wikimedia Commons),
        "loc_film" (Library of Congress films — listed only, use clips.py to cut).

Results are appended to work/assets/manifest.json with status "pending". The
script is resumable: a (key, source, query) already present is skipped. It is
polite to the servers (descriptive User-Agent, honours Retry-After) because
both sites rate-limit aggressively.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import (Project, decided_by_human, emit, fsync_file, hold_lock, project_from_argv, read_json,
                          replace_file, update_stage, write_json)  # noqa: E402

UA = "VidCC-Studio/0.1 (desktop documentary tool; non-commercial research)"
BAD_TITLE = re.compile(
    r"shunga|nude|erotic|porn|naked|logo|flag_of|coat_of_arms|icon|stamp|signature|autograph|"
    r"\.svg|\.gif|\.pdf|\.tif|\.webm|\.ogv|\.djvu|cosplay|DSC_?\d|IMG_\d|P\d{6,}", re.I)


def http_get(url: str, tries: int = 6, binary: bool = True):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            data = urllib.request.urlopen(req, timeout=90).read()
            return data if binary else data.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (400, 403, 404, 410):
                return None
            ra = e.headers.get("retry-after") if e.headers else None
            time.sleep(float(ra) + 1 if ra and ra.isdigit() else 4 + 4 * i)
        except Exception:
            time.sleep(4 + 4 * i)
    return None


# --------------------------------------------------------------------------- Library of Congress
def search_loc(q: str, n: int, dates: str | None = None):
    params = {"q": q, "fo": "json", "c": max(40, n * 3), "fa": "online-format:image"}
    if dates:
        params["dates"] = dates
    url = "https://www.loc.gov/photos/?" + urllib.parse.urlencode(params)
    raw = http_get(url, binary=False)
    if not raw:
        return
    try:
        results = json.loads(raw).get("results", [])
    except Exception:
        return
    for r in results:
        iu = [u for u in r.get("image_url", []) if "tile.loc.gov" in u]
        if not iu:
            continue
        m = re.search(r"storage-services/service/(pnp/.+)/([0-9a-z]+?)(?:v|r|t|_150px|_\d+px)?\.(?:jpg|gif)", iu[-1])
        if not m:
            continue
        iid = "service:" + m.group(1).replace("/", ":") + ":" + m.group(2)
        yield {
            "uid": "loc:" + iid,
            "title": (r.get("title") or "")[:200],
            "page": r.get("url") or r.get("id"),
            "date": r.get("date"),
            "license": "Library of Congress — check rights advisory (usually no known restrictions)",
            "urls": [f"https://tile.loc.gov/image-services/iiif/{iid}/full/!2200,2200/0/default.jpg", iu[-1].split("#")[0]],
            "stereo_hint": "stereo" in iid,
        }


def search_loc_film(q: str, n: int, dates: str | None = None):
    params = {"q": q, "fo": "json", "c": max(25, n * 3)}
    if dates:
        params["dates"] = dates
    url = "https://www.loc.gov/film-and-videos/?" + urllib.parse.urlencode(params)
    raw = http_get(url, binary=False)
    if not raw:
        return
    try:
        results = json.loads(raw).get("results", [])
    except Exception:
        return
    for r in results[: n * 3]:
        item = r.get("id") or r.get("url")
        fmt = " ".join(r.get("original_format") or []).lower()
        if not item or (fmt and "film" not in fmt and "video" not in fmt):
            continue
        item = item.replace("http://", "https://", 1)
        detail = http_get(item.rstrip("/") + "/?fo=json", tries=3, binary=False)
        if not detail:
            continue
        mp4 = sorted(set(re.findall(r"https://[^\"]+?\.mp4", detail)))
        if not mp4:
            continue
        yield {"uid": "loc_film:" + item, "title": (r.get("title") or "")[:200], "page": item,
               "date": r.get("date"), "license": "Library of Congress — check rights advisory",
               "video_url": mp4[0]}
        time.sleep(0.5)


# --------------------------------------------------------------------------- Wikimedia Commons
def _commons_urls(name: str):
    h = hashlib.md5(name.encode()).hexdigest()
    q = urllib.parse.quote(name)
    base = "https://upload.wikimedia.org/wikipedia/commons"
    return [f"{base}/thumb/{h[0]}/{h[:2]}/{q}/1280px-{q}", f"{base}/thumb/{h[0]}/{h[:2]}/{q}/960px-{q}"]


def search_commons(q: str, n: int, dates: str | None = None):
    # The HTML search page is far less rate-limited than the API for anonymous clients.
    url = "https://commons.wikimedia.org/w/index.php?" + urllib.parse.urlencode(
        {"search": q, "title": "Special:Search", "ns6": 1, "limit": 40, "fulltext": 1})
    raw = http_get(url, binary=False)
    if not raw:
        return
    seen = set()
    for m in re.finditer(r'href="/wiki/File:([^"]+)"', raw):
        nm = urllib.parse.unquote(html.unescape(m.group(1)))
        if nm in seen or not re.search(r"\.(jpe?g|png)$", nm, re.I) or BAD_TITLE.search(nm):
            continue
        seen.add(nm)
        yield {"uid": "commons:" + nm, "title": nm, "page": "https://commons.wikimedia.org/wiki/File:" + urllib.parse.quote(nm),
               "license": "Wikimedia Commons — see file page", "urls": _commons_urls(nm)}


SOURCES = {"loc": search_loc, "commons": search_commons, "loc_film": search_loc_film}


# --------------------------------------------------------------------------- image post-processing
def looks_stereo(im) -> float:
    """Return split ratio (0..1) if the image is a side-by-side stereo pair, else 0."""
    import numpy as np
    w, h = im.size
    if not (1.5 <= w / h <= 2.2):
        return 0.0
    g = np.asarray(im.convert("L").resize((400, 200))).astype(float)
    best = (0.0, 200)
    for mid in range(180, 221, 4):
        hw = min(mid, 400 - mid) - 20
        L = g[30:170, mid - hw - 10:mid - 10]
        for dx in range(-12, 13, 3):
            a = mid + 10 + dx
            R = g[30:170, a:a + hw]
            if R.shape != L.shape or L.std() < 1 or R.std() < 1:
                continue
            c = float(np.corrcoef(L.ravel(), R.ravel())[0, 1])
            if c > best[0]:
                best = (c, mid)
    return best[1] / 400 if best[0] > 0.45 else 0.0


def save_image(data: bytes, dest: Path, stereo_hint: bool) -> tuple[int, int] | None:
    from PIL import Image
    try:
        im = Image.open(io.BytesIO(data)).convert("RGB")
    except Exception:
        return None
    w, h = im.size
    split = 0.5 if (stereo_hint and w > 1.6 * h) else looks_stereo(im)
    if split:
        im = im.crop((int(w * 0.06), int(h * 0.1), int(w * (split - 0.02)), int(h * 0.9)))
    if min(im.size) < 400:
        return None
    part = dest.with_name(dest.stem + ".part.jpg")   # renamed once complete: a cut-short run leaves no half image
    im.save(part, "JPEG", quality=92)
    fsync_file(part)
    replace_file(part, dest)
    return im.size


def whole_jpeg(path: Path) -> bool:
    """Complete JPEG on disk: starts with SOI and ends with EOI (cheap; catches truncation)."""
    try:
        with open(path, "rb") as f:
            if f.read(2) != b"\xff\xd8":
                return False
            f.seek(-2, os.SEEK_END)
            return f.read(2) == b"\xff\xd9"
    except OSError:
        return False


def check_library(p, manifest: dict) -> int:
    """Before resuming: drop downloaded images whose file is missing or broken (a run cut short,
    a disk problem) and reopen the queries that fed them, so this run fetches them again.
    Images the human decided on stay listed (their decision stands) with a warning."""
    for d in {p.assets / s for s in SOURCES}:
        for f in d.glob("*.part.jpg") if d.is_dir() else []:
            f.unlink(missing_ok=True)
    bad, keep = [], []
    for a in manifest["assets"]:
        broken = a.get("kind") == "image" and a.get("source") in SOURCES and a.get("file") \
            and not whole_jpeg(p.abs(a["file"]))
        if broken and decided_by_human(a):
            print(f"WARNING: {a['file']} ({a['id']}) is missing or damaged; it was {a.get('status')} by the human, "
                  "so it stays in the library", flush=True)
        if broken and not decided_by_human(a):
            bad.append(a)
            p.abs(a["file"]).unlink(missing_ok=True)
        else:
            keep.append(a)
    if not bad:
        return 0
    reopen = {(a["source"], k) for a in bad for k in a.get("keys", [])}
    manifest["assets"] = keep
    manifest["done_queries"] = [q for q in manifest.get("done_queries", [])
                                if tuple(q.split("|", 2)[:2]) not in reopen]
    return len(bad)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--queries", default="work/research/queries.json")
    args = ap.parse_args()
    p = project_from_argv([sys.argv[0], args.project])
    hold_lock(p, "manifest")  # for the whole run: the app shows the library read-only meanwhile
    queries = read_json(p.abs(args.queries))
    if not queries:
        print(f"no queries at {args.queries}", file=sys.stderr)
        sys.exit(2)
    mpath = p.assets / "manifest.json"
    manifest = read_json(mpath, {"assets": [], "done_queries": []})
    broken = check_library(p, manifest)
    if broken:
        write_json(mpath, manifest)
        print(f"{broken} image(s) missing or damaged; fetching them again", flush=True)
    done = set(manifest.get("done_queries", []))
    known = {a["uid"] for a in manifest["assets"]}
    update_stage(p, "research", "running", 0.0, "Downloading archival material")
    for qi, q in enumerate(queries):
        key, src, text, n = q["key"], q.get("source", "loc"), q["query"], int(q.get("n", 6))
        qid = f"{src}|{key}|{text}"
        if qid in done:
            continue
        if src not in SOURCES:
            print(f"unknown source {src}", file=sys.stderr)
            continue
        got = 0
        for item in SOURCES[src](text, n, q.get("dates")):
            if got >= n:
                break
            if item["uid"] in known:
                # same asset under another key: record the extra key only
                for a in manifest["assets"]:
                    if a["uid"] == item["uid"] and key not in a["keys"]:
                        a["keys"].append(key)
                got += 1
                if got >= n:
                    break
                continue
            aid = hashlib.md5(item["uid"].encode()).hexdigest()[:10]
            entry = {"id": aid, "uid": item["uid"], "keys": [key], "source": src, "title": item["title"],
                     "page": item.get("page"), "date": item.get("date"), "license": item.get("license"),
                     "status": "pending", "addedAt": time.time()}
            if src == "loc_film":
                entry.update(kind="film", video_url=item["video_url"])
            else:
                dest = p.assets / src / f"{key}_{aid}.jpg"
                dest.parent.mkdir(parents=True, exist_ok=True)
                size = None
                for u in item["urls"]:
                    data = http_get(u, tries=5)
                    if data and len(data) > 8000:
                        size = save_image(data, dest, item.get("stereo_hint", False))
                        if size:
                            break
                if not size:
                    continue
                entry.update(kind="image", file=p.rel(dest), w=size[0], h=size[1])
                time.sleep(1.5 if src == "commons" else 0.4)
            manifest["assets"].append(entry)
            known.add(item["uid"])
            got += 1
            write_json(mpath, manifest)
            if got >= n:
                break
        manifest.setdefault("done_queries", []).append(qid)
        write_json(mpath, manifest)
        update_stage(p, "research", progress=(qi + 1) / len(queries), message=f"{key}: {got} item(s)")
        emit("query_done", key=key, source=src, count=got)
        print(f"{src:8s} {key:24s} {got}", flush=True)
    update_stage(p, "research", "done", 1.0, f"{len(manifest['assets'])} assets in library")


if __name__ == "__main__":
    main()
