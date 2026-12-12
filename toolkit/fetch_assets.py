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
        "openverse" (Openverse: openly licensed images from many museums/archives/Flickr;
        only CC0, public domain mark, CC BY, CC BY-SA — the licence and attribution are recorded),
        "loc_film" (Library of Congress films — listed only, use clips.py to cut).

Results are appended to work/assets/manifest.json with status "pending". The
script is resumable: a (key, source, query) already present is skipped. It is
polite to the servers (User-Agent with contact information, honours short
Retry-After) because these sites rate-limit aggressively.

A source that refuses us (Cloudflare 403, a long Retry-After, repeated 429) is
dropped for the rest of the run: its remaining queries are NOT marked done (a
later run retries them), a line "SOURCE BLOCKED <source>: <why>" is printed and
the stage message says so. Switch to another source or draw the gaps then.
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
                          replace_file, update_stage, user_agent, write_json)  # noqa: E402

UA = user_agent("desktop documentary tool; archival research")
BAD_TITLE = re.compile(
    r"shunga|nude|erotic|porn|naked|logo|flag_of|coat_of_arms|icon|stamp|signature|autograph|"
    r"\.svg|\.gif|\.pdf|\.tif|\.webm|\.ogv|\.djvu|cosplay|DSC_?\d|IMG_\d|P\d{6,}", re.I)


BLOCKED: dict[str, str] = {}   # host -> why it refused us this run
_STRIKES: dict[str, int] = {}  # host -> refusals in a row
LONG_WAIT = 60                 # a Retry-After longer than this (s) means "not today"


def _block(host: str, why: str) -> None:
    if host not in BLOCKED:
        BLOCKED[host] = why
        print(f"{host} refuses us ({why}); skipping it for the rest of this run", file=sys.stderr, flush=True)


def _cloudflare(e) -> bool:
    h = e.headers or {}
    if (h.get("server") or "").lower() == "cloudflare" or h.get("cf-ray") or h.get("cf-mitigated"):
        return True
    try:
        body = e.read(4000).decode("utf-8", "replace")
    except Exception:
        return False
    return "cloudflare" in body.lower() or "Just a moment" in body


def http_get(url: str, tries: int = 6, binary: bool = True):
    host = urllib.parse.urlparse(url).netloc
    for i in range(tries):
        if host in BLOCKED:
            return None
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            data = urllib.request.urlopen(req, timeout=90).read()
            _STRIKES[host] = 0
            return data if binary else data.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (400, 404, 410):
                return None
            if e.code == 403:
                if _cloudflare(e):
                    _block(host, "403 Cloudflare challenge")
                    return None
                _STRIKES[host] = _STRIKES.get(host, 0) + 1
                if _STRIKES[host] >= 5:
                    _block(host, "403 on every request")
                return None
            ra = e.headers.get("retry-after") if e.headers else None
            wait = float(ra) if ra and ra.isdigit() else 4 + 4 * i
            if e.code == 429:
                _STRIKES[host] = _STRIKES.get(host, 0) + 1
                if wait > LONG_WAIT or _STRIKES[host] >= 4:
                    _block(host, f"429 rate limit, asks to wait {int(wait)} s" if wait > LONG_WAIT else "429 on every request")
                    return None
            time.sleep(min(wait, LONG_WAIT) + 1)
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


def _commons_info(names: list[str]) -> dict[str, dict]:
    """imageinfo for up to 50 files in one API call: the thumbnail URL the servers have (a standard width, served
    from cache instead of rendered for us), the original, and the licence. Empty when the API refuses."""
    if not names:
        return {}
    url = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode({
        "action": "query", "format": "json", "formatversion": 2, "prop": "imageinfo",
        "iiprop": "url|size|mime|extmetadata", "iiurlwidth": 1280, "iiextmetadatafilter": "LicenseShortName|Artist",
        "titles": "|".join("File:" + n for n in names[:50])})
    raw = http_get(url, tries=3, binary=False)
    out: dict[str, dict] = {}
    try:
        pages = json.loads(raw or "{}").get("query", {}).get("pages", [])
    except ValueError:
        return out
    for pg in pages:
        ii = (pg.get("imageinfo") or [None])[0]
        if not ii:
            continue
        meta = ii.get("extmetadata") or {}
        lic = (meta.get("LicenseShortName") or {}).get("value") or ""
        artist = re.sub(r"<[^>]+>", "", (meta.get("Artist") or {}).get("value") or "").strip()
        urls = [u for u in (ii.get("thumburl"),) if u]
        if ii.get("url") and (ii.get("size") or 0) < 25_000_000 and str(ii.get("mime", "")).startswith("image/"):
            urls.append(ii["url"])
        out[str(pg.get("title", "")).removeprefix("File:")] = {"urls": urls, "license": lic, "artist": artist[:120]}
    return out


def search_commons(q: str, n: int, dates: str | None = None):
    # The HTML search page is far less rate-limited than the API for anonymous clients.
    url = "https://commons.wikimedia.org/w/index.php?" + urllib.parse.urlencode(
        {"search": q, "title": "Special:Search", "ns6": 1, "limit": 40, "fulltext": 1})
    raw = http_get(url, binary=False)
    if not raw:
        return
    names: list[str] = []
    for m in re.finditer(r'href="/wiki/File:([^"]+)"', raw):
        nm = urllib.parse.unquote(html.unescape(m.group(1))).replace("_", " ")
        if nm in names or not re.search(r"\.(jpe?g|png)$", nm, re.I) or BAD_TITLE.search(nm):
            continue
        names.append(nm)
    info = _commons_info(names[: max(10, n * 3)])
    for nm in names:
        file_name = nm.replace(" ", "_")
        i = info.get(nm, {})
        lic = i.get("license")
        yield {"uid": "commons:" + file_name, "title": file_name,
               "page": "https://commons.wikimedia.org/wiki/File:" + urllib.parse.quote(file_name),
               "license": f"Wikimedia Commons — {lic}{' — ' + i['artist'] if i.get('artist') else ''}" if lic
               else "Wikimedia Commons — see file page",
               "urls": i.get("urls") or _commons_urls(file_name)}


# --------------------------------------------------------------------------- Openverse
OPENVERSE_LICENSES = {"cc0": "CC0", "pdm": "Public Domain Mark", "by": "CC BY", "by-sa": "CC BY-SA"}


def search_openverse(q: str, n: int, dates: str | None = None):
    """Openly licensed images aggregated by Openverse (museums, archives, Flickr Commons...). Only licences that allow
    commercial use and modification; the attribution goes into the asset's licence (credit it in the description)."""
    url = "https://api.openverse.org/v1/images/?" + urllib.parse.urlencode({
        "q": q, "license": ",".join(OPENVERSE_LICENSES), "page_size": min(50, max(20, n * 3)), "mature": "false"})
    raw = http_get(url, tries=3, binary=False)
    if not raw:
        return
    try:
        results = json.loads(raw).get("results", [])
    except ValueError:
        return
    for r in results:
        lic = str(r.get("license") or "").lower()
        title = str(r.get("title") or "")
        if lic not in OPENVERSE_LICENSES or not r.get("url") or not r.get("id") or BAD_TITLE.search(title):
            continue
        if (r.get("width") or 9999) < 400 or (r.get("height") or 9999) < 400:
            continue
        name = f"{OPENVERSE_LICENSES[lic]} {r.get('license_version') or ''}".strip()
        credit = r.get("attribution") or (f"by {r['creator']}" if r.get("creator") else "")
        yield {"uid": "openverse:" + str(r["id"]), "title": title[:200] or str(r["id"]),
               "page": r.get("foreign_landing_url") or r.get("detail_url"),
               "license": f"{name} — {credit}"[:400] if credit else name,
               "urls": [r["url"]] + ([r["thumbnail"]] if r.get("thumbnail") else [])}


SOURCES = {"loc": search_loc, "commons": search_commons, "openverse": search_openverse, "loc_film": search_loc_film}
# the hosts a source cannot work without: one of them blocked = the source is blocked
SOURCE_HOSTS = {"loc": ("www.loc.gov", "tile.loc.gov"), "loc_film": ("www.loc.gov",),
                "commons": ("commons.wikimedia.org", "upload.wikimedia.org"), "openverse": ("api.openverse.org",)}


def blocked_why(src: str) -> str | None:
    hit = [f"{h}: {BLOCKED[h]}" for h in SOURCE_HOSTS.get(src, ()) if h in BLOCKED]
    return "; ".join(hit) or None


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
    left_open: dict[str, int] = {}
    for qi, q in enumerate(queries):
        key, src, text, n = q["key"], q.get("source", "loc"), q["query"], int(q.get("n", 6))
        qid = f"{src}|{key}|{text}"
        if qid in done:
            continue
        if src not in SOURCES:
            print(f"unknown source {src}", file=sys.stderr)
            continue
        if blocked_why(src):
            left_open[src] = left_open.get(src, 0) + 1   # retried by a later run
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
        why = blocked_why(src)
        if why and not got:
            # refused, not "nothing found": leave the query open for a later run
            left_open[src] = left_open.get(src, 0) + 1
            print(f"SOURCE BLOCKED {src}: {why}", flush=True)
            emit("source_blocked", source=src, reason=why)
            continue
        manifest.setdefault("done_queries", []).append(qid)
        write_json(mpath, manifest)
        update_stage(p, "research", progress=(qi + 1) / len(queries), message=f"{key}: {got} item(s)")
        emit("query_done", key=key, source=src, count=got)
        print(f"{src:8s} {key:24s} {got}", flush=True)
    total = len(manifest["assets"])
    blocked = [x for x in SOURCES if blocked_why(x)]
    if blocked:
        lst = "; ".join(f"{x} ({blocked_why(x)}{f', {left_open[x]} queries left open' if left_open.get(x) else ''})"
                        for x in blocked)
        working = [x for x in SOURCES if x not in blocked and x != "loc_film"]
        print(f"\nSOURCES BLOCKED this run: {lst}.\nDo not stop for this: query the sources that still work "
              f"({', '.join(working) or 'none'}), and draw what is still missing (maps.py, generated cards and "
              f"diagrams: playbook, Not enough material). A later run of this script retries the open queries.", flush=True)
    if left_open:
        update_stage(p, "research", "running", 1.0,
                     f"{total} assets in library; blocked: {', '.join(blocked)} ({sum(left_open.values())} queries left open)")
    else:
        update_stage(p, "research", "done", 1.0, f"{total} assets in library"
                     + (f"; blocked: {', '.join(blocked)}" if blocked else ""))

if __name__ == "__main__":
    main()
