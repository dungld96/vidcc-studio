#!/usr/bin/env python3
"""Report progress and ask for human decisions from the agent.

  python state.py <project> stage <name> <status> [--progress 0.4] [--message "..."]
  python state.py <project> approval <id> --title "..." --detail "..." [--options "Approve|Reject"] [--files a.jpg b.jpg]
  python state.py <project> note "free text shown in the activity feed"

Stage names: ingest analyze research review_assets plan render qa deliver
Status: pending running waiting done failed skipped

An approval request is written to .vidcc/approvals.json. The desktop app shows it
in Review & Approval; the human's answer comes back to the agent as a chat
message that starts with "[APPROVAL <id>]". After requesting an approval, end
your turn and wait for that message.
"""
import argparse
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vidcc.common import Project, STAGES, emit, hold_lock, read_json, update_stage, write_json  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("stage")
    s.add_argument("name", choices=STAGES)
    s.add_argument("status", choices=["pending", "running", "waiting", "done", "failed", "skipped"])
    s.add_argument("--progress", type=float)
    s.add_argument("--message")
    a = sub.add_parser("approval")
    a.add_argument("id")
    a.add_argument("--title", required=True)
    a.add_argument("--detail", default="")
    a.add_argument("--options", default="Approve|Reject")
    a.add_argument("--files", nargs="*", default=[])
    a.add_argument("--stage", choices=STAGES)
    n = sub.add_parser("note")
    n.add_argument("text")
    args = ap.parse_args()
    p = Project(Path(args.project).resolve()).ensure()

    if args.cmd == "stage":
        update_stage(p, args.name, args.status, args.progress, args.message)
    elif args.cmd == "approval":
        hold_lock(p, "approvals", wait=10)
        path = p.meta / "approvals.json"
        items = read_json(path, []) or []
        items = [x for x in items if x.get("id") != args.id]
        items.append({"id": args.id, "title": args.title, "detail": args.detail,
                      "options": [o.strip() for o in args.options.split("|") if o.strip()],
                      "files": args.files, "stage": args.stage, "status": "open", "createdAt": time.time()})
        write_json(path, items)
        if args.stage:
            update_stage(p, args.stage, "waiting", message=args.title)
        emit("approval", id=args.id, title=args.title)
        print(f"Approval '{args.id}' requested. End your turn now and wait for the [APPROVAL {args.id}] message.")
    elif args.cmd == "note":
        emit("note", text=args.text)


if __name__ == "__main__":
    main()
