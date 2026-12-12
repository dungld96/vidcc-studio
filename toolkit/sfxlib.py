"""Sound effects from files (1.9): the channel's library and sounds fetched from Wikimedia Commons and Freesound.

Used by sfx.py. Three kinds of sound, one name space:
  <name>      made by sfx.py (procedural)
  lib:<id>    the channel's library: <channel>/sfx/library.json + files, copied into the project's channel/sfx/
              (the human adds files and keeps sounds fetched for earlier videos there; the agent only reads it)
  dl:<id>     fetched for this project: work/sfx/library.json + files (sfx.py get)

Online sources, as the channel allows (style.json "sfx.online": enabled, sources, licenses):
  commons     Wikimedia Commons audio files, no key. VIDCC_COMMONS_API overrides the API (testing).
  freesound   Freesound, through the app's local proxy (VIDCC_FREESOUND_PROXY): the app adds the human's API key,
              so the key never reaches the agent or this script. The previews (high-quality MP3) need no key.
Licences: cc0, pd (public domain), cc-by, cc-by-sa. Non-commercial, no-derivatives, sampling+ and anything unclear are
refused: the videos go on YouTube, often monetised. A cc-by / cc-by-sa sound needs its credit in the description
(sfx.py credits).
"""
from __future__ import annotations

import html
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from vidcc.common import ffmpeg_bin, read_json, user_agent

SR = 48000
UA = user_agent("desktop video tool; sound effects with their licences")
COMMONS_API = os.environ.get("VIDCC_COMMONS_API", "https://commons.wikimedia.org/w/api.php")
LICENSE_LABEL = {"cc0": "CC0", "pd": "Public domain", "cc-by": "CC BY", "cc-by-sa": "CC BY-SA", "own": "của kênh"}
ACCENT_MAX = 6.0       # an accent from a file: its first seconds
BED_MAX = 120.0        # a bed from a file: looped from its first two minutes


# ----------------------------------------------------------------------------- licences
def commons_license(short: str) -> str | None:
    s = (short or "").strip().lower()
    if not s:
        return None
    if "cc0" in s:
        return "cc0"
    if s.startswith("public domain") or s.startswith("pd"):
        return "pd"
    if re.search(r"\bnc\b|-nc|nd\b|-nd", s):
        return None
    if s.startswith("cc by-sa") or s.startswith("cc-by-sa"):
        return "cc-by-sa"
    if s.startswith("cc by") or s.startswith("cc-by"):
        return "cc-by"
    return None


def freesound_license(url_or_name: str) -> str | None:
    s = (url_or_name or "").lower()
    if "publicdomain/zero" in s or s.strip() == "creative commons 0":
        return "cc0"
    if "by-nc" in s or "sampling" in s or "noncommercial" in s:
        return None
    if "/licenses/by/" in s or s.strip() == "attribution":
        return "cc-by"
    return None


def credit(e: dict) -> str:
    """The line the description needs for a cc-by / cc-by-sa sound ('' for the rest)."""
    if e.get("license") not in ("cc-by", "cc-by-sa"):
        return ""
    return f"“{e.get('title') or e.get('name')}” — {e.get('author') or '?'} ({LICENSE_LABEL[e['license']]}), {e.get('page') or e.get('url') or ''}".strip()


# ----------------------------------------------------------------------------- the libraries
def channel_dir(root: Path) -> Path:
    return Path(root) / "channel" / "sfx"


def download_dir(root: Path) -> Path:
    return Path(root) / "work" / "sfx"


def entries(root: Path) -> dict[str, dict]:
    """lib:<id> and dl:<id> → entry with an absolute "path"."""
    out = {}
    for prefix, d in (("lib", channel_dir(root)), ("dl", download_dir(root))):
        for e in (read_json(d / "library.json", None) or {}).get("sounds", []):
            f = d / str(e.get("file") or "")
            if e.get("id") and f.is_file():
                out[f"{prefix}:{e['id']}"] = {**e, "path": str(f), "kind": "library" if prefix == "lib" else "download"}
    return out


def decode(path: str, seconds: float | None = None):
    """(left, right) float arrays at 48 kHz from any audio file ffmpeg reads."""
    import numpy as np
    cmd = [ffmpeg_bin(), "-v", "error", "-i", path]
    if seconds:
        cmd += ["-t", f"{seconds:.3f}"]
    raw = subprocess.run(cmd + ["-ac", "2", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    if len(x) < 2:
        raise RuntimeError(f"{path}: no audio")
    x = x[: len(x) // 2 * 2].reshape(-1, 2)
    return x[:, 0].copy(), x[:, 1].copy()


_len: dict[str, float] = {}


def length(path: str) -> float:
    if path not in _len:
        l, _ = decode(path, BED_MAX)
        _len[path] = len(l) / SR
    return _len[path]


def from_file(path: str, bed: bool, n: int | None):
    """An accent: the file's first ACCENT_MAX seconds, a short fade at the end. A bed: looped to n samples with a 1 s
    crossfade at each seam (nothing clicks), from at most its first BED_MAX seconds."""
    import numpy as np
    l, r = decode(path, BED_MAX if bed else ACCENT_MAX)
    if not bed:
        k = min(len(l), int(0.05 * SR))
        ramp = np.linspace(1, 0, k)
        l[-k:] *= ramp
        r[-k:] *= ramp
        return l, r
    n = n or len(l)
    xf = min(SR, len(l) // 4)
    out_l, out_r = np.zeros(n), np.zeros(n)
    pos = 0
    fade_in, fade_out = np.linspace(0, 1, xf), np.linspace(1, 0, xf)
    while pos < n:
        a, b = l.copy(), r.copy()
        if pos > 0:
            a[:xf] *= fade_in
            b[:xf] *= fade_in
        a[-xf:] *= fade_out
        b[-xf:] *= fade_out
        m = min(len(a), n - pos)
        out_l[pos:pos + m] += a[:m]
        out_r[pos:pos + m] += b[:m]
        pos += len(a) - xf
    return out_l, out_r


# ----------------------------------------------------------------------------- online
def http(url: str, headers: dict | None = None, tries: int = 4) -> bytes:
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
            return urllib.request.urlopen(req, timeout=60).read()
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300]
            if e.code in (429, 503) and i < tries - 1:
                time.sleep(min(60, int(e.headers.get("Retry-After") or 5 * (i + 1))))
                continue
            raise RuntimeError(f"HTTP {e.code} from {urllib.parse.urlsplit(url).netloc}: {body}") from None
        except urllib.error.URLError as e:
            if i < tries - 1:
                time.sleep(3 * (i + 1))
                continue
            raise RuntimeError(f"{urllib.parse.urlsplit(url).netloc}: {e.reason}") from None
    raise RuntimeError("unreachable")


def _strip(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def search_commons(query: str, limit: int) -> list[dict]:
    params = {"action": "query", "format": "json", "generator": "search", "gsrsearch": f"{query} filetype:audio",
              "gsrnamespace": "6", "gsrlimit": str(min(50, limit * 2)), "prop": "imageinfo",
              "iiprop": "url|size|mime|extmetadata", "iiextmetadatafilter": "LicenseShortName|Artist|ImageDescription"}
    d = json.loads(http(COMMONS_API + "?" + urllib.parse.urlencode(params)))
    out = []
    pages = sorted((d.get("query") or {}).get("pages", {}).values(), key=lambda p: p.get("index", 0))
    for pg in pages:
        ii = (pg.get("imageinfo") or [{}])[0]
        meta = ii.get("extmetadata") or {}
        lic = commons_license((meta.get("LicenseShortName") or {}).get("value", ""))
        title = pg.get("title", "")
        out.append({"ref": f"commons:{title}", "source": "commons", "title": title.removeprefix("File:"),
                    "duration": ii.get("duration"), "license": lic,
                    "license_name": (meta.get("LicenseShortName") or {}).get("value", ""),
                    "author": _strip((meta.get("Artist") or {}).get("value", ""))[:120],
                    "what": _strip((meta.get("ImageDescription") or {}).get("value", ""))[:160],
                    "url": ii.get("url"), "page": ii.get("descriptionurl")})
    return out[:limit] if len(out) > limit else out


def freesound_proxy() -> str:
    p = os.environ.get("VIDCC_FREESOUND_PROXY", "")
    if not p:
        raise RuntimeError("Freesound is off: the human turns it on with an API key in the app (Cài đặt → Freesound)")
    return p.rstrip("/")


def search_freesound(query: str, limit: int, max_dur: float | None) -> list[dict]:
    flt = 'license:("Creative Commons 0" OR "Attribution")'
    if max_dur:
        flt += f" duration:[0 TO {max_dur:g}]"
    params = {"query": query, "filter": flt, "page_size": str(min(50, limit)),
              "fields": "id,name,duration,license,username,previews,url,description"}
    d = json.loads(http(freesound_proxy() + "/search/text/?" + urllib.parse.urlencode(params)))
    out = []
    for s in d.get("results", []):
        out.append({"ref": f"freesound:{s['id']}", "source": "freesound", "title": s.get("name", ""),
                    "duration": s.get("duration"), "license": freesound_license(s.get("license", "")),
                    "license_name": s.get("license", ""), "author": s.get("username", ""),
                    "what": _strip(s.get("description", ""))[:160],
                    "url": (s.get("previews") or {}).get("preview-hq-mp3"), "page": s.get("url")})
    return out


def lookup(ref: str) -> dict:
    """One result by its ref, as the search gave it (commons:File:… / freesound:<id>)."""
    src, _, key = ref.partition(":")
    if src == "commons":
        params = {"action": "query", "format": "json", "titles": key, "prop": "imageinfo",
                  "iiprop": "url|size|mime|extmetadata", "iiextmetadatafilter": "LicenseShortName|Artist|ImageDescription"}
        d = json.loads(http(COMMONS_API + "?" + urllib.parse.urlencode(params)))
        pg = next(iter((d.get("query") or {}).get("pages", {}).values()), {})
        ii = (pg.get("imageinfo") or [{}])[0]
        if not ii.get("url"):
            raise RuntimeError(f"no file {key} on Commons")
        meta = ii.get("extmetadata") or {}
        return {"ref": ref, "source": "commons", "title": key.removeprefix("File:"), "duration": ii.get("duration"),
                "license": commons_license((meta.get("LicenseShortName") or {}).get("value", "")),
                "license_name": (meta.get("LicenseShortName") or {}).get("value", ""),
                "author": _strip((meta.get("Artist") or {}).get("value", ""))[:120], "url": ii["url"], "page": ii.get("descriptionurl")}
    if src == "freesound":
        s = json.loads(http(freesound_proxy() + f"/sounds/{int(key)}/?" + urllib.parse.urlencode(
            {"fields": "id,name,duration,license,username,previews,url"})))
        return {"ref": ref, "source": "freesound", "title": s.get("name", ""), "duration": s.get("duration"),
                "license": freesound_license(s.get("license", "")), "license_name": s.get("license", ""),
                "author": s.get("username", ""), "url": (s.get("previews") or {}).get("preview-hq-mp3"), "page": s.get("url")}
    raise RuntimeError(f"unknown source in {ref}: commons:File:<name> or freesound:<id>")
