#!/usr/bin/env python3
"""Build numbered contact sheets so the agent can vet many images at once.

  python contact_sheet.py <project> [--status pending] [--key soldiers_jp]

Writes work/review/sheet_XX.jpg (48 thumbnails each) and work/review/sheet_index.json
mapping each number to an asset id. Look at the sheets with the Read tool, then
reject bad items with:  python assets.py <project> reject <id|#n> ... --reason "..."
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import font, project_from_argv, read_json, write_json  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--status", default="pending", help="pending|approved|rejected|all")
    ap.add_argument("--key")
    args = ap.parse_args()
    from PIL import Image, ImageDraw
    p = project_from_argv([sys.argv[0], args.project])
    man = read_json(p.assets / "manifest.json", {"assets": []})
    items = [a for a in man["assets"] if a.get("kind") == "image"
             and (args.status == "all" or a["status"] == args.status)
             and (not args.key or args.key in a["keys"])]
    out = p.work / "review"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("sheet_*.jpg"):
        old.unlink()
    f = font("sans", 15)
    per, cols, tw, th = 48, 8, 240, 172
    index = {}
    for s in range(0, len(items), per):
        im = Image.new("RGB", (cols * tw, (per // cols) * th), (38, 38, 38))
        d = ImageDraw.Draw(im)
        for i, a in enumerate(items[s:s + per]):
            n = s + i
            index[str(n)] = a["id"]
            try:
                t = Image.open(p.abs(a["file"])).convert("RGB")
                t.thumbnail((tw - 6, th - 26))
            except Exception:
                continue
            x, y = (i % cols) * tw, (i // cols) * th
            im.paste(t, (x + 3, y + 3))
            d.text((x + 3, y + th - 22), f"#{n} {a['keys'][0][:18]}", font=f, fill=(255, 230, 0))
        im.save(out / f"sheet_{s // per:02d}.jpg", quality=80)
    write_json(out / "sheet_index.json", index)
    print(f"{len(items)} images on {max(1, -(-len(items) // per)) if items else 0} sheet(s) in {p.rel(out)}")


if __name__ == "__main__":
    main()
