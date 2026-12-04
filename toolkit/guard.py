#!/usr/bin/env python3
"""PreToolUse hook for the production agent: keep it away from credentials.

The app runs Claude Code with this hook on Bash, Read, Edit, Write, Glob, Grep and
NotebookEdit (see src/main/guard.ts). The hook reads the tool call (JSON on stdin) and
exits 2, which blocks the call, when it touches a protected place:

  python guard.py --home <dir> --protect <dir-or-file> ... [--allow <dir>] ...

Protected: the app's own data (settings, Google token: --protect), and secrets in the home
folder (~/.claude, ~/.ssh, ~/.aws, ...). --allow carves out what the agent needs inside a
protected place (the toolkit's Python environment). This is a best-effort text check on
top of Claude Code's own deny rules: it stops ordinary and injected attempts, not a
determined obfuscation; the agent never needs any of these files.
"""
from __future__ import annotations

import json
import re
import sys

HOME_SECRETS = [".claude", ".claude.json", ".ssh", ".aws", ".gnupg", ".config/gcloud", ".netrc", ".git-credentials",
                ".docker/config.json", ".kube"]
SECRET_NAMES = ["google-token.bin", ".credentials.json"]


def norm(path: str) -> str:
    """One spelling for every path form: lower case, forward slashes, C:/ and /c/ alike."""
    p = path.replace("\\\\", "/").replace("\\", "/").lower()
    p = re.sub(r"(?<![a-z0-9])([a-z]):/", lambda m: f"/{m.group(1)}/", p)    # c:/users -> /c/users
    return re.sub(r"/{2,}", "/", p)


def expand(text: str, home: str, appdata: str | None) -> str:
    """Spell out the usual ways a command names the home folder or AppData."""
    t = re.sub(r"\\(?=[ ()'\"&;])", "", text)            # shell escapes: VidCC\ Studio -> VidCC Studio
    for v in ("${home}", "$home", "%userprofile%", "$env:userprofile", "${env:userprofile}"):
        t = re.sub(re.escape(v), lambda _m: home, t, flags=re.I)   # a function: no escapes read in `home`
    t = re.sub(r"(^|[\s\"'=:(@])~(?=/|\\|[\s\"']|$)", lambda m: m.group(1) + home, t)
    if appdata:
        for v in ("${appdata}", "$appdata", "%appdata%", "$env:appdata", "${env:appdata}"):
            t = re.sub(re.escape(v), lambda _m: appdata, t, flags=re.I)
    return t


def hits(text: str, protect: list[str], allow: list[str]) -> str | None:
    """The protected place `text` refers to, or None."""
    t = norm(text)
    for a in allow:                      # remove allowed sub-paths before looking
        t = t.replace(norm(a), "<allowed>")
    for p in protect:
        q = norm(p).rstrip("/")
        for m in re.finditer(re.escape(q), t):
            nxt = t[m.end():m.end() + 1]
            if nxt in ("", "/", '"', "'", " ", "\t", "\n", ";", "|", "&", ")", "*"):
                return p
    for name in SECRET_NAMES:
        if name in t:
            return name
    return None


def main():
    args = sys.argv[1:]
    home, protect, allow, appdata = "", [], [], None
    i = 0
    while i < len(args):
        k, v = args[i], args[i + 1] if i + 1 < len(args) else ""
        if k == "--home":
            home = v
        elif k == "--protect":
            protect.append(v)
        elif k == "--allow":
            allow.append(v)
        elif k == "--appdata":
            appdata = v
        i += 2
    protect += [f"{home}/{s}" for s in HOME_SECRETS] if home else []
    try:
        call = json.load(sys.stdin)
    except ValueError:
        return 0
    inp = call.get("tool_input") or {}
    texts = [str(inp.get(k)) for k in ("command", "file_path", "path", "notebook_path", "pattern") if inp.get(k)]
    for text in texts:
        found = hits(expand(text, home, appdata) if home else text, protect, allow)
        if found:
            print(f"Blocked by VidCC Studio: this {call.get('tool_name', 'tool')} call reaches {found}, which holds "
                  "credentials or the app's private data. The production agent never needs it (uploads and "
                  "Google Drive are done by the app). Continue without it.", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
