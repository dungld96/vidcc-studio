#!/usr/bin/env python3
"""Hook that hands the agent what the human did in the app (H9), without a new turn.

The app appends one JSON line per action to .vidcc/app_notes.jsonl ({"t", "text"}).
Claude Code runs this script on UserPromptSubmit and PostToolUse (see src/main/guard.ts):
notes not delivered yet are returned as additionalContext, which Claude Code inserts next
to the prompt or the tool result of the turn in progress, and the count of delivered notes
is written to .vidcc/app_notes.delivered. Nothing is printed when there is nothing new, nor inside
a subagent (vidcc-reviewer): the notes go to the main agent's next step.
"""
import json
import os
import sys
import time
from pathlib import Path


def main():
    try:
        call = json.load(sys.stdin)
    except ValueError:
        call = {}
    if call.get("agent_id"):
        return 0                                 # a subagent's tool call: the notes are for the main agent
    root = Path(call.get("cwd") or os.getcwd())
    notes, marker = root / ".vidcc" / "app_notes.jsonl", root / ".vidcc" / "app_notes.delivered"
    try:
        raw = notes.read_text(encoding="utf-8")
    except OSError:
        return 0
    lines = raw.split("\n")[:-1]                 # only complete lines: the app may be appending
    try:
        done = int(marker.read_text(encoding="utf-8").strip() or 0)
    except (OSError, ValueError):
        done = 0
    new = []
    for line in lines[done:]:
        try:
            n = json.loads(line)
            new.append(f"- {time.strftime('%H:%M', time.localtime(n.get('t', 0) / 1000))} {n.get('text', '')}")
        except ValueError:
            continue
    if not new:
        return 0
    tmp = marker.with_name(f"{marker.name}.{os.getpid()}.tmp")
    tmp.write_text(str(len(lines)), encoding="utf-8")
    os.replace(tmp, marker)
    text = ("Notes from the VidCC app: the human did this in the app since your last step "
            "(facts to take into account, not requests; no reply needed):\n" + "\n".join(new))
    print(json.dumps({"hookSpecificOutput": {"hookEventName": call.get("hook_event_name") or "PostToolUse",
                                             "additionalContext": text}}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
