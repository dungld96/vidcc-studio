#!/usr/bin/env python3
"""Change asset status in work/assets/manifest.json.

  python assets.py <project> reject <id|#n> [...] --reason "modern photo"
  python assets.py <project> approve <id|#n> [...]
  python assets.py <project> approve-pending        # approve everything still pending
  python assets.py <project> add <file> --key maps --title "..." [--kind image|clip] [--source generated]
  python assets.py <project> list [--key k] [--status s]

"#n" refers to the number printed on the latest contact sheet.

Assets the human approved or rejected in the app ("status_by": "human") are never
changed here: they are skipped and listed, so you can take their decision into account.
"""
import argparse
import hashlib
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import decided_by_human, emit, hold_lock, project_from_argv, read_json, upsert_asset, write_json  # noqa: E402


def resolve(p, refs):
    idx = read_json(p.work / "review" / "sheet_index.json", {}) or {}
    return [idx.get(r[1:], r) if r.startswith("#") else r for r in refs]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("cmd", choices=["reject", "approve", "approve-pending", "add", "list"])
    ap.add_argument("refs", nargs="*")
    ap.add_argument("--reason", default="")
    ap.add_argument("--key", default=None)
    ap.add_argument("--title", default="")
    ap.add_argument("--kind", default="image")
    ap.add_argument("--source", default="generated")
    ap.add_argument("--status", default=None)
    a = ap.parse_args()
    p = project_from_argv([sys.argv[0], a.project])
    if a.cmd != "list":
        hold_lock(p, "manifest")
    mpath = p.assets / "manifest.json"
    man = read_json(mpath, {"assets": [], "done_queries": []})
    by_id = {x["id"]: x for x in man["assets"]}

    human = []
    if a.cmd in ("reject", "approve"):
        n = 0
        for rid in resolve(p, a.refs):
            if rid in by_id and decided_by_human(by_id[rid]):
                human.append(by_id[rid])
            elif rid in by_id:
                by_id[rid]["status"] = "rejected" if a.cmd == "reject" else "approved"
                if a.reason:
                    by_id[rid]["reason"] = a.reason
                n += 1
            else:
                print(f"unknown asset {rid}", file=sys.stderr)
        print(f"{a.cmd}ed {n}")
    elif a.cmd == "approve-pending":
        n = 0
        for x in man["assets"]:
            if x["status"] == "pending" and not decided_by_human(x):
                x["status"] = "approved"
                n += 1
        print(f"approved {n}")
    elif a.cmd == "add":
        if not a.refs or not a.key:
            sys.exit("add needs <file> and --key")
        f = Path(a.refs[0]).resolve()
        rel = p.rel(f)
        aid = hashlib.md5(rel.encode()).hexdigest()[:10]
        upsert_asset(man, {"id": aid, "uid": "local:" + rel, "keys": [a.key], "source": a.source,
                              "title": a.title or f.name, "kind": a.kind, "file": rel, "status": "approved",
                              "license": "Created for this project" if a.source == "generated" else "",
                              "addedAt": time.time()})
        print(aid)
    elif a.cmd == "list":
        for x in man["assets"]:
            if (not a.key or a.key in x["keys"]) and (not a.status or x["status"] == a.status):
                who = " (human)" if decided_by_human(x) else ""
                print(f"{x['id']}  {x['status'] + who:16s} {x.get('kind', ''):5s} {','.join(x['keys']):24s} {x.get('file', x.get('video_url', ''))}")
        return
    write_json(mpath, man)
    if human:
        print(f"skipped {len(human)} asset(s) the human already decided in the app (their choice stands):")
        for x in human:
            print(f"  {x['id']} {x['status']}{' — ' + x['reason'] if x.get('reason') else ''}  {x.get('title', '')[:60]}")
    emit("assets_changed")


if __name__ == "__main__":
    main()
