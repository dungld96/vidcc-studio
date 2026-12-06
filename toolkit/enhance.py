#!/usr/bin/env python3
"""Find archival images that will look soft on screen and sharpen them.

  python enhance.py <project> scan                       # measure, write work/assets/quality.json
  python enhance.py <project> run [--ids a,b] [--all] [--no-source] [--no-ai] [--strength 0.8]
  python enhance.py <project> revert <id> [...]          # go back to the original file
  python enhance.py <project> status                     # used pictures still waiting to be sharpened

After a run, AI-restored images are shown before|after in work/review/enhance_NN.jpg.
Halftone prints and heavily compressed scans can come out "painted"; no metric catches
that reliably, so look at the sheets and revert those.

Two steps, in this order:
  1. Better source: fetch the archive's full-resolution file (Library of Congress
     master/largest derivative, Wikimedia Commons original), find the asset's exact
     crop inside it (SIFT + RANSAC, so stereo-card halves and manual crops survive)
     and match its tone to the original.
  2. AI restoration where the image's *real* detail (measured from edge width, so a
     large but soft scan counts as small) falls short of the canvas, up to ~3x; worse
     than that stays flagged for replacement, since the model would paint it:
     Real-ESRGAN realesr-general-x4v3 (BSD-3, toolkit/models) run tiled through
     OpenCV DNN. Black-and-white stays black-and-white; there is no colourisation
     and no face model, so nothing is invented beyond sharper detail.

The original file is never modified. The result goes to work/assets/enhanced/<id>.jpg
and the manifest entry gets "enhanced": <path>; render.py uses it in place of "file".
A revert (here or "Dùng ảnh gốc" in the app) sets "enhance_reverted": a later run leaves
that picture alone unless it is named with --ids.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import emit, hold_lock, project_from_argv, read_json, unsharpened, write_json  # noqa: E402

MODEL = Path(__file__).resolve().parent / "models" / "realesr-general-x4v3.onnx"
OUT_W, CANVAS_W, CANVAS_H = 1920, 2304, 1296   # must match render.py (W, CW, CH)
KB_ZOOM = 1.1                                   # typical Ken Burns zoom on top of the canvas
SOFT_NEED, BLUR_NEED = 1.4, 2.0   # on-screen enlargement of the image's *real* detail
AI_MAX = 3.2                      # beyond this the model paints rather than restores
SHARP_EDGE = 2.0                  # 10-90% edge width (px) of a crisp image
MAX_SIDE = 2600


# --------------------------------------------------------------------------- measuring
def display_scale(w: int, h: int) -> float:
    """Canvas pixels per source pixel, mirroring render.prep_canvas (cover vs contain)."""
    ar = w / h
    if 1.45 <= ar <= 2.1:
        return max(CANVAS_W / w, CANVAS_H / h)
    return min(CANVAS_W * 0.9 / w, CANVAS_H * 0.9 / h)


def target_size(w: int, h: int) -> tuple[int, int]:
    s = display_scale(w, h)
    tw, th = w * s, h * s
    k = min(1.0, MAX_SIDE / max(tw, th))
    return int(round(tw * k)), int(round(th * k))


def edge_width(img, max_side: int = 2000) -> float:
    """Median 10-90% transition width (px, at the image's own scale) across its
    strongest edges. A crisp image is ~2 px; an old scan can be large in pixels yet
    have 5-10 px edges. Unlike Laplacian energy this isn't fooled by film grain,
    JPEG noise or plain backgrounds."""
    import cv2
    import numpy as np
    g = gray_of(img).astype(np.float32)
    h, w = g.shape
    r = min(1.0, max_side / max(h, w))
    if r < 1:
        g = cv2.resize(g, (int(w * r), int(h * r)), interpolation=cv2.INTER_AREA)
        h, w = g.shape
    g = cv2.GaussianBlur(g, (0, 0), 0.6)
    gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.hypot(gx, gy)
    ys, xs = np.nonzero(mag >= np.percentile(mag, 99.0))
    if len(ys) > 4000:
        sel = np.random.default_rng(0).choice(len(ys), 4000, replace=False)
        ys, xs = ys[sel], xs[sel]
    if len(ys) < 30:
        return SHARP_EDGE / r
    ux, uy = gx[ys, xs] / mag[ys, xs], gy[ys, xs] / mag[ys, xs]
    t = np.arange(-12, 12.5, 0.5, dtype=np.float32)
    mx = (xs[:, None] + ux[:, None] * t).astype(np.float32)
    my = (ys[:, None] + uy[:, None] * t).astype(np.float32)
    prof = cv2.remap(g, mx, my, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    c = len(t) // 2
    widths = []
    for p in prof:                     # walk out from the centre while monotonic
        i = c
        while i > 0 and p[i - 1] <= p[i]:
            i -= 1
        j = c
        while j < len(p) - 1 and p[j + 1] >= p[j]:
            j += 1
        seg = p[i:j + 1]
        a, b = seg[0], seg[-1]
        if b - a < 25:
            continue
        widths.append((np.argmax(seg >= a + 0.9 * (b - a)) - np.argmax(seg >= a + 0.1 * (b - a))) * 0.5)
    if len(widths) < 30:
        return SHARP_EDGE / r
    return max(SHARP_EDGE, float(np.median(widths))) / r


def effective_width(img) -> int:
    """Width at which the image would be crisp: the real detail it holds."""
    w = img.shape[1]
    return int(min(w, w * SHARP_EDGE / edge_width(img)))


def measure(path: Path) -> dict:
    img = imread(path)
    h, w = img.shape[:2]
    eff = effective_width(img)
    need = display_scale(w, h) * (w / eff) * OUT_W / CANVAS_W * KB_ZOOM
    level = "blurry" if need >= BLUR_NEED else "soft" if need >= SOFT_NEED else "ok"
    return {"w": w, "h": h, "eff_w": eff, "need": round(need, 2), "level": level, "gray": is_gray(img)}


# --------------------------------------------------------------------------- image io
def imread(path: Path):
    import cv2
    import numpy as np
    data = np.fromfile(str(path), np.uint8)          # unicode-safe on Windows
    return decode(data.tobytes())


def decode(data: bytes):
    import cv2
    import numpy as np
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_ANYDEPTH | cv2.IMREAD_ANYCOLOR)
    if img is None:
        from PIL import Image
        import io
        img = cv2.cvtColor(np.asarray(Image.open(io.BytesIO(data)).convert("RGB")), cv2.COLOR_RGB2BGR)
    if img.dtype == np.uint16:
        img = (img >> 8).astype(np.uint8)
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        img = cv2.cvtColor(img, cv2.COLOR_BGRA2BGR)
    return img


def imwrite(path: Path, img) -> None:
    import cv2
    path.parent.mkdir(parents=True, exist_ok=True)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 93])
    if not ok:
        raise RuntimeError("jpeg encode failed")
    buf.tofile(str(path))


def gray_of(img):
    import cv2
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


def is_gray(img) -> bool:
    import numpy as np
    a = img[::4, ::4].astype(np.int16)
    return float(np.abs(a[..., 0] - a[..., 1]).mean() + np.abs(a[..., 1] - a[..., 2]).mean()) < 6


# --------------------------------------------------------------------------- 1. better source
_BLOCKED: set[str] = set()   # hosts that rate-limited us with a long Retry-After this run


def _get(url: str, tries: int = 3):
    """Fetch with short retries. A host that asks us to wait long (Wikimedia often
    says 600 s) is skipped for the rest of the run; the image then gets AI only."""
    import urllib.error
    import urllib.request
    from fetch_assets import UA
    host = urllib.parse.urlparse(url).netloc
    for i in range(tries):
        if host in _BLOCKED:
            return None
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            return urllib.request.urlopen(req, timeout=120).read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                ra = (e.headers.get("retry-after") or "") if e.headers else ""
                wait = float(ra) if ra.isdigit() else 5.0 * (i + 1)
                if wait > 30:
                    _BLOCKED.add(host)
                    print(f"{host} asks to wait {int(wait)} s; skipping it this run", file=sys.stderr, flush=True)
                    return None
                time.sleep(wait + 1)
            elif e.code >= 500:
                time.sleep(3 * (i + 1))
            else:
                return None
        except Exception:
            time.sleep(3 * (i + 1))
    return None


def source_candidates(asset: dict) -> list[str]:
    """Full-resolution URLs for an asset, best first. Empty if the archive is unknown."""
    uid, page = asset.get("uid") or "", (asset.get("page") or "").replace("http://", "https://", 1)
    if uid.startswith("commons:"):
        import hashlib
        name = uid.split(":", 1)[1]
        h = hashlib.md5(name.encode()).hexdigest()
        return [f"https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/{urllib.parse.quote(name)}"]
    if uid.startswith("loc:") or "loc.gov/item/" in page or "loc.gov/pictures/item/" in page:
        m = re.search(r"/item/([0-9a-z]+)", page)
        if not m:
            return []
        raw = _get(f"https://www.loc.gov/item/{m.group(1)}/?fo=json")
        if not raw:
            return []
        try:
            res = json.loads(raw).get("resources") or []
        except ValueError:
            return []
        files = []
        for r in res:
            for group in r.get("files") or []:
                for f in group if isinstance(group, list) else [group]:
                    u, mt = f.get("url") or "", f.get("mimetype") or ""
                    if not (mt.startswith("image/jpeg") or mt.startswith("image/tiff")) or "iiif" in u:
                        continue
                    area = (f.get("width") or 0) * (f.get("height") or 0)
                    if not area and mt.startswith("image/tiff"):     # masters often list no size
                        area = (f.get("size") or 0) // 3             # ~uncompressed RGB bytes
                    if (f.get("size") or 0) > 300_000_000:
                        continue
                    files.append((area, mt.startswith("image/jpeg"), u.replace("http://", "https://", 1)))
        files.sort(reverse=True)
        return [u for _a, _j, u in files[:2]]
    return []


def align_into(orig, big):
    """Locate `orig` (possibly a crop, e.g. one stereo half) inside the larger `big`
    and return that region of `big`, or None if it can't be matched reliably."""
    import cv2
    import numpy as np
    oh, ow = orig.shape[:2]
    kb = min(1.0, 1800 / max(big.shape[:2]))
    ko = min(1.0, 1200 / max(oh, ow))
    B = cv2.resize(gray_of(big), None, fx=kb, fy=kb, interpolation=cv2.INTER_AREA)
    A = cv2.resize(gray_of(orig), None, fx=ko, fy=ko, interpolation=cv2.INTER_AREA)
    sift = cv2.SIFT_create(4000)
    ka, da = sift.detectAndCompute(A, None)
    kbp, db = sift.detectAndCompute(B, None)
    if da is None or db is None or len(ka) < 12 or len(kbp) < 12:
        return None
    pairs = cv2.BFMatcher().knnMatch(da, db, k=2)
    good = [m for m, n in (p for p in pairs if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(good) < 12:
        return None
    src = np.float32([ka[m.queryIdx].pt for m in good])
    dst = np.float32([kbp[m.trainIdx].pt for m in good])
    M, inl = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=4.0)
    if M is None or int(inl.sum()) < 10:
        return None
    # A (scaled by ko) -> B (scaled by kb): full-res orig -> full-res big
    S = np.array([[ko, 0, 0], [0, ko, 0], [0, 0, 1]], np.float64)
    T = np.array([[1 / kb, 0, 0], [0, 1 / kb, 0], [0, 0, 1]], np.float64)
    F = T @ np.vstack([M, [0, 0, 1]]) @ S
    scale = float(np.hypot(F[0, 0], F[1, 0]))
    if scale < 1.15:                                   # not meaningfully larger
        return None
    # warp big back into orig's frame at `scale` x orig resolution
    out_w, out_h = int(ow * scale), int(oh * scale)
    U = np.array([[scale, 0, 0], [0, scale, 0], [0, 0, 1]], np.float64) @ np.linalg.inv(F)
    region = cv2.warpAffine(big, U[:2], (out_w, out_h), flags=cv2.INTER_AREA, borderMode=cv2.BORDER_REFLECT)
    # verify: the region, shrunk to orig size, must look like orig
    a = cv2.resize(gray_of(region), (ow, oh), interpolation=cv2.INTER_AREA).astype(np.float32)
    b = gray_of(orig).astype(np.float32)
    a, b = (a - a.mean()) / (a.std() + 1e-6), (b - b.mean()) / (b.std() + 1e-6)
    if float((a * b).mean()) < 0.6:
        return None
    return region


def match_tone(img, ref):
    """Per-channel mean/std transfer so the new scan keeps the look of the original."""
    import cv2
    import numpy as np
    small = cv2.resize(img, (ref.shape[1], ref.shape[0]), interpolation=cv2.INTER_AREA).astype(np.float32)
    r = ref.astype(np.float32)
    out = img.astype(np.float32)
    for c in range(3):
        ms, ss = small[..., c].mean(), small[..., c].std() + 1e-6
        mr, sr_ = r[..., c].mean(), r[..., c].std() + 1e-6
        out[..., c] = (out[..., c] - ms) * (sr_ / ss) + mr
    return np.clip(out, 0, 255).astype(np.uint8)


def better_source(asset: dict, orig):
    """(image, url, unreachable): unreachable means the archive refused us this run."""
    urls = source_candidates(asset)
    for url in urls:
        data = _get(url)
        if not data or len(data) < 20000:
            continue
        try:
            big = decode(data)
        except Exception:
            continue
        if big.shape[0] * big.shape[1] < 1.3 * orig.shape[0] * orig.shape[1]:
            continue
        region = align_into(orig, big)
        if region is not None:
            return match_tone(region, orig), url, False
    hosts = {urllib.parse.urlparse(u).netloc for u in urls}
    page = (asset.get("page") or "")
    return None, None, bool(hosts & _BLOCKED) or ("loc.gov" in page and not urls and "www.loc.gov" in _BLOCKED)


# --------------------------------------------------------------------------- 2. AI sharpening
_NET = None


def _net():
    global _NET
    if _NET is None:
        import cv2
        if not MODEL.exists():
            raise FileNotFoundError(f"missing model {MODEL}")
        _NET = cv2.dnn.readNetFromONNX(str(MODEL))
    return _NET


def upscale4(img, tile: int = 160, pad: int = 10):
    """Real-ESRGAN x4 on a BGR uint8 image, tiled to bound memory."""
    import numpy as np
    net = _net()
    h, w = img.shape[:2]
    rgb = img[..., ::-1].astype(np.float32) / 255.0
    out = np.zeros((h * 4, w * 4, 3), np.float32)
    for y in range(0, h, tile):
        for x in range(0, w, tile):
            y0, x0 = max(0, y - pad), max(0, x - pad)
            y1, x1 = min(h, y + tile + pad), min(w, x + tile + pad)
            blob = np.ascontiguousarray(rgb[y0:y1, x0:x1].transpose(2, 0, 1)[None])
            net.setInput(blob)
            r = net.forward()[0].transpose(1, 2, 0)
            ty, tx = (y - y0) * 4, (x - x0) * 4
            th, tw = min(tile, h - y) * 4, min(tile, w - x) * 4
            out[y * 4:y * 4 + th, x * 4:x * 4 + tw] = r[ty:ty + th, tx:tx + tw]
    return np.clip(out[..., ::-1] * 255.0 + 0.5, 0, 255).astype(np.uint8)


def ai_sharpen(img, target: tuple[int, int], strength: float = 0.8, gray: bool = False,
               eff_w: int | None = None):
    """Restore to `target` (canvas pixels). A soft scan is first reduced to its real
    detail (`eff_w`), where it is clean and crisp, so the model rebuilds edges from
    real information instead of sharpening blur; never below a quarter of the target."""
    import cv2
    import numpy as np
    h, w = img.shape[:2]
    tw, th = target
    k = min(1.0, (tw / 2) / w, max((eff_w or w) / w, (tw / 4) / w))
    src = cv2.resize(img, (max(8, int(w * k)), max(8, int(h * k))), interpolation=cv2.INTER_AREA) if k < 1 else img
    up = upscale4(src)
    up = cv2.resize(up, (tw, th), interpolation=cv2.INTER_AREA if up.shape[1] >= tw else cv2.INTER_CUBIC)
    base = cv2.resize(img, (tw, th), interpolation=cv2.INTER_LANCZOS4 if tw > w else cv2.INTER_AREA)
    out = cv2.addWeighted(up, strength, base, 1 - strength, 0)
    if gray:  # keep monochrome photos strictly monochrome
        out = cv2.cvtColor(gray_of(out), cv2.COLOR_GRAY2BGR)
    return out


# --------------------------------------------------------------------------- pipeline
def enhance_image(orig, asset: dict | None = None, use_source: bool = True, use_ai: bool = True,
                  strength: float = 0.8):
    """Return (image, info) or (None, info) when nothing improved."""
    import cv2
    h, w = orig.shape[:2]
    info: dict = {"from": [w, h], "methods": []}
    img = orig
    if use_source and asset:
        better, url, unreachable = better_source(asset, orig)
        info["source_unreachable"] = unreachable
        if better is not None:
            img, info["source_url"] = better, url
            info["methods"].append("source")
    ih, iw = img.shape[:2]
    target = target_size(iw, ih)
    eff = effective_width(img)          # re-measured: a big master scan can still be soft
    need = target[0] / eff
    info["eff_w"], info["need"] = eff, round(need, 2)
    # AI restores up to ~3x of the image's real detail. Beyond that it paints (waxy faces,
    # invented texture); such images stay flagged so a better photo can replace them.
    if use_ai and 1.25 < need <= AI_MAX:
        soft_scan = eff < 0.85 * iw     # large but blurry: lighter touch keeps it natural
        img = ai_sharpen(img, target, min(strength, 0.6) if soft_scan else strength,
                         gray=is_gray(orig), eff_w=eff)
        info["methods"].append("ai")
    elif need > AI_MAX:
        info["too_degraded"] = True
    if "ai" not in info["methods"] and iw > target[0]:
        img = cv2.resize(img, target, interpolation=cv2.INTER_AREA)
    if not info["methods"]:
        return None, info
    info["to"] = [img.shape[1], img.shape[0]]
    return img, info


def review_sheets(p, items: list[dict]) -> list[str]:
    """Before | after crops (centre, at on-screen scale) of every AI-restored image, 4 per
    sheet, numbered by asset id, so a human or the agent can spot painted results."""
    import cv2
    import numpy as np
    from PIL import Image, ImageDraw
    from vidcc.common import font
    rows = []
    for x in items:
        after = imread(p.abs(x["enhanced"]))
        h, w = after.shape[:2]
        before = cv2.resize(imread(p.abs(x["file"])), (w, h), interpolation=cv2.INTER_LANCZOS4)
        cw, ch = min(w, 560), min(h, 360)
        x0, y0 = (w - cw) // 2, max(0, min(h - ch, int(h * 0.4) - ch // 2))
        row = np.full((ch + 34, 2 * cw + 10, 3), 24, np.uint8)
        row[34:, :cw] = before[y0:y0 + ch, x0:x0 + cw]
        row[34:, cw + 10:] = after[y0:y0 + ch, x0:x0 + cw]
        im = Image.fromarray(row[..., ::-1])
        ImageDraw.Draw(im).text((8, 6), f"{x['id']}  before | after", fill=(230, 230, 230), font=font("sans", 20))
        rows.append(np.asarray(im)[..., ::-1])
    out = []
    (p.work / "review").mkdir(parents=True, exist_ok=True)
    for old in (p.work / "review").glob("enhance_*.jpg"):
        old.unlink()
    for i in range(0, len(rows), 4):
        chunk = rows[i:i + 4]
        W = max(r.shape[1] for r in chunk)
        sheet = np.vstack([np.pad(r, ((0, 6), (0, W - r.shape[1]), (0, 0))) for r in chunk])
        dest = p.work / "review" / f"enhance_{i // 4 + 1:02d}.jpg"
        imwrite(dest, sheet)
        out.append(p.rel(dest))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("cmd", choices=["scan", "run", "revert", "status"])
    ap.add_argument("refs", nargs="*")
    ap.add_argument("--ids", default="")
    ap.add_argument("--all", action="store_true", help="also images rated ok")
    ap.add_argument("--no-source", action="store_true")
    ap.add_argument("--no-ai", action="store_true")
    ap.add_argument("--strength", type=float, default=0.8)
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if a.cmd == "status":  # read-only: no lock
        left = unsharpened(p, read_json(p.assets / "manifest.json", {"assets": []}) or {"assets": []},
                           read_json(p.work / "plan.json", {}) or {})
        for x in left:
            print(f"{x.get('quality') or 'unmeasured':10s} {x['id']} {x['file']}")
        print(f"{len(left)} picture(s) in the plan still to sharpen" + (": run enhance.py . run" if left else ""))
        emit("enhance_status", unsharpened=len(left))
        return
    hold_lock(p, "manifest")  # scan, run and revert all rewrite the manifest
    mpath, qpath = p.assets / "manifest.json", p.assets / "quality.json"
    man = read_json(mpath, {"assets": []})
    plan = read_json(p.work / "plan.json", {}) or {}
    used = {s.get("asset") for s in plan.get("shots", [])}
    images = [x for x in man["assets"] if x.get("kind") == "image" and x.get("file") and x["status"] != "rejected"
              and not x.get("generated") and p.abs(x["file"]).exists()]

    if a.cmd == "revert":
        n = 0
        for x in images:
            if x["id"] in a.refs and x.get("enhanced"):
                p.abs(x["enhanced"]).unlink(missing_ok=True)
                x.pop("enhanced", None)
                x.pop("enhance", None)
                x["enhance_reverted"] = "agent"
                n += 1
        write_json(mpath, man)
        print(f"reverted {n}")
        return

    quality = read_json(qpath, {}) or {}
    for i, x in enumerate(images):
        q = measure(p.abs(x["file"]))
        q["used"] = x["id"] in used
        quality[x["id"]] = q
        x["quality"] = q["level"]
        if i % 10 == 0:
            emit("stage", progress=i / len(images) * 0.1, message=f"measuring {i}/{len(images)}")
    write_json(qpath, quality)
    write_json(mpath, man)
    flagged = [x for x in images if quality[x["id"]]["level"] != "ok"]
    if a.cmd == "scan":
        for x in sorted(flagged, key=lambda x: -quality[x["id"]]["need"]):
            q = quality[x["id"]]
            print(f"{q['level']:7s} need x{q['need']:<5} detail {q['eff_w']:>5}/{q['w']:<5} {'used' if q['used'] else '    '} {x['id']} {x['file']}")
        print(f"{len(flagged)} of {len(images)} images would look soft "
              f"({sum(1 for x in flagged if quality[x['id']]['used'])} used in the plan)")
        return

    ids = {s for s in a.ids.split(",") if s} | set(a.refs)
    todo = [x for x in images if x["id"] in ids] if ids else \
        [x for x in (images if a.all else flagged) if (x["status"] == "approved" or x["id"] in used)
         and not x.get("enhanced") and not x.get("enhance_tried") and not x.get("enhance_reverted")]
    t0 = time.time()
    for i, x in enumerate(todo):
        orig = imread(p.abs(x["file"]))
        img, info = enhance_image(orig, x, not a.no_source, not a.no_ai, a.strength)
        if img is None:
            if info.get("source_unreachable"):
                print(f"later   {x['id']} (archive rate-limited us; run again later)", flush=True)
            else:
                x["enhance_tried"] = time.time()   # no better scan, too big for AI: replace if prominent
                print(f"skip    {x['id']} ({'too degraded for AI: replace it' if info.get('too_degraded') else 'nothing to improve'})", flush=True)
        else:
            dest = p.assets / "enhanced" / f"{x['id']}.jpg"
            imwrite(dest, img)
            x["enhanced"] = p.rel(dest)
            x.pop("enhance_tried", None)
            x.pop("enhance_reverted", None)
            info["at"] = time.time()
            x["enhance"] = info
            print(f"{'+'.join(info['methods']):9s} {x['id']} {info['from']} -> {info['to']}", flush=True)
        write_json(mpath, man)
        emit("enhance_done", id=x["id"], done=i + 1, total=len(todo), methods=(info.get("methods") or []),
             eta=round((time.time() - t0) / (i + 1) * (len(todo) - i - 1)))
    print(f"enhanced {sum(1 for x in todo if x.get('enhanced'))} of {len(todo)} image(s) in {int(time.time() - t0)} s")
    ai = [x for x in todo if x.get("enhanced") and "ai" in (x.get("enhance") or {}).get("methods", [])]
    if ai:
        sheets = review_sheets(p, ai)
        print("review AI results (revert any that look painted):", " ".join(sheets))


if __name__ == "__main__":
    main()
