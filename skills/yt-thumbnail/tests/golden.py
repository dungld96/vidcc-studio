#!/usr/bin/env python3
"""Golden test of the thumbnail skill: every spec in tests/specs is rendered with make.py and checked
with check.py; the pixels, the layout and check.py's verdicts must equal tests/golden.json.

  python golden.py            # compare (exit 1 on any difference)
  python golden.py --update   # record the current output as the new golden (after an intended change)
  python golden.py --keep DIR # also keep the rendered files in DIR (to look at a difference)

Run it with the toolkit's venv (exact Pillow / NumPy pins: other versions draw other pixels) after
`npm install` (the fonts). A spec renders with the profile template it names ("_profile": "ja" / "en",
default ja) and "_channel" as the brand (default 時代の断面 for ja: the channel the ja template was made for).
Anything that changes a thumbnail's pixels must show up here.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
SPECS = HERE / "specs"
GOLDEN = HERE / "golden.json"


def run(spec: Path, out_dir: Path) -> dict:
    spec_data = json.loads(spec.read_text(encoding="utf-8"))
    # the profile: a template from profiles/ with the channel's name as brand (default: 時代の断面 on the ja template)
    prof = spec_data.get("_profile", "ja")
    st = json.loads((SKILL / "profiles" / prof / "style.json").read_text(encoding="utf-8"))
    st["channel"] = spec_data.get("_channel", "時代の断面" if prof == "ja" else "History Uncut")
    st["language"] = spec_data.get("_language", st["language"])
    style_file = out_dir / f"{spec.stem}.style.json"
    style_file.write_text(json.dumps(st, ensure_ascii=False), encoding="utf-8")
    style = ["--style", str(style_file)]
    out = out_dir / f"{spec.stem}.jpg"
    r = subprocess.run([sys.executable, str(SKILL / "scripts" / "make.py"), str(spec), "--out", str(out), *style],
                       capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        return {"error": (r.stderr or r.stdout).strip().splitlines()[-1:]}
    c = subprocess.run([sys.executable, str(SKILL / "scripts" / "check.py"), str(out), *style],
                       capture_output=True, text=True, encoding="utf-8")
    pixels = np.asarray(Image.open(out).convert("RGB"))
    lay = json.loads(out.with_suffix(".layout.json").read_text(encoding="utf-8"))
    for k in ("spec", "background", "profile"):   # absolute paths: differ between machines
        lay.pop(k, None)
    verdicts = [re.sub(r"\s+", " ", ln).strip() for ln in c.stdout.splitlines() if ln[:1] in ("✓", "✗", "!")]
    return {
        "pixels": hashlib.sha1(pixels.tobytes()).hexdigest(),
        "layout": hashlib.sha1(json.dumps(lay, sort_keys=True, ensure_ascii=False).encode()).hexdigest(),
        "check": verdicts,
        "exit": c.returncode,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--update", action="store_true")
    ap.add_argument("--keep")
    ap.add_argument("only", nargs="*", help="spec names (default: all)")
    a = ap.parse_args()
    specs = sorted(p for p in SPECS.glob("*.json") if not a.only or p.stem in a.only)
    tmp = Path(a.keep) if a.keep else Path(tempfile.mkdtemp(prefix="thumb_golden_"))
    tmp.mkdir(parents=True, exist_ok=True)
    got = {p.stem: run(p, tmp) for p in specs}
    if a.update:
        old = json.loads(GOLDEN.read_text(encoding="utf-8")) if GOLDEN.exists() else {}
        old.update(got)
        GOLDEN.write_text(json.dumps(old, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"golden updated: {len(got)} specs")
    else:
        want = json.loads(GOLDEN.read_text(encoding="utf-8"))
        bad = 0
        for name, r in got.items():
            w = want.get(name)
            if r == w:
                print(f"ok    {name}")
                continue
            bad += 1
            print(f"DIFF  {name}")
            if not w:
                print("      (no golden: run with --update)")
                continue
            for k in ("error", "pixels", "layout", "exit"):
                if r.get(k) != w.get(k):
                    print(f"      {k}: {w.get(k)} -> {r.get(k)}")
            if r.get("check") != w.get("check"):
                for ln in sorted(set(w.get("check") or []) ^ set(r.get("check") or [])):
                    print(f"      {'+' if ln in (r.get('check') or []) else '-'} {ln}")
        print(f"\n{len(got) - bad}/{len(got)} identical")
        if bad:
            sys.exit(1)
    if not a.keep:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
