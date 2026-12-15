#!/usr/bin/env python3
"""PreToolUse hook for the production agent: keep it away from credentials.

The app runs Claude Code with this hook on Bash, Read, Edit, Write, Glob, Grep and
NotebookEdit (see src/main/guard.ts). The hook reads the tool call (JSON on stdin) and
exits 2, which blocks the call, when it touches a protected place:

  python guard.py --home <dir> --protect <dir-or-file> ... [--allow <dir>] ... [--readonly <glob>] ...

Protected: the app's own data (settings, Google token: --protect), and secrets in the home
folder (~/.claude, ~/.codex, ~/.ssh, ~/.aws, ...). --allow carves out what the agent needs inside a
protected place (the toolkit's Python environment). This is a best-effort text check on
top of Claude Code's own deny rules: it stops ordinary and injected attempts, not a
determined obfuscation; the agent never needs any of these files.

--readonly (Codex, which has no deny rules): files the agent may read but never edit (the
channel's own files). Checked on the file-editing tools only: apply_patch (the paths in the
patch), Edit, Write, MultiEdit, NotebookEdit. `**` spans folders, `*` stays inside one.

Exit codes: 0 lets the call through, 2 blocks it with the reason on stderr. Codex drops stderr for any other code
(it shows only "hook exited with code 1"), so an unexpected error here also exits 2 with its traceback: the call
stays blocked (fail closed) and the human and the agent see why. `--selftest` checks the hook can run at all.
"""
from __future__ import annotations

import json
import posixpath
import re
import sys
import traceback

HOME_SECRETS = [".claude", ".claude.json", ".codex", ".ssh", ".aws", ".gnupg", ".config/gcloud", ".netrc", ".git-credentials",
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


EDIT_TOOLS = ("apply_patch", "Edit", "Write", "MultiEdit", "NotebookEdit")


def glob_re(pattern: str) -> re.Pattern:
    """A path glob over norm()'d paths: ** spans folders, * does not."""
    out, i, p = "", 0, norm(pattern)
    while i < len(p):
        if p.startswith("**", i):
            out, i = out + ".*", i + 2
        elif p[i] == "*":
            out, i = out + "[^/]*", i + 1
        else:
            out, i = out + re.escape(p[i]), i + 1
    return re.compile(out + r"\Z")


def edited_paths(call: dict) -> list[str]:
    """The files a file-editing tool call writes, made absolute against the call's working folder."""
    if call.get("tool_name") not in EDIT_TOOLS:
        return []
    inp = call.get("tool_input") or {}
    if not isinstance(inp, dict):
        inp = {"command": inp}
    if call.get("tool_name") == "apply_patch":
        found = re.findall(r"^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$", str(inp.get("command") or ""), re.M)
    else:
        found = [str(inp[k]) for k in ("file_path", "notebook_path") if inp.get(k)]
    cwd = call.get("cwd") or ""
    return [f if re.match(r"^(/|[A-Za-z]:[\\/])", f) or not cwd else f"{cwd}/{f}" for f in found]


def main():
    args = sys.argv[1:]
    home, protect, allow, appdata, readonly, selftest = "", [], [], None, [], False
    i = 0
    while i < len(args):
        k, v = args[i], args[i + 1] if i + 1 < len(args) else ""
        if k == "--selftest":
            selftest, i = True, i + 1
            continue
        if k == "--home":
            home = v
        elif k == "--protect":
            protect.append(v)
        elif k == "--allow":
            allow.append(v)
        elif k == "--appdata":
            appdata = v
        elif k == "--readonly":
            readonly.append(v)
        i += 2
    protect += [f"{home}/{s}" for s in HOME_SECRETS] if home else []
    if selftest:
        print("guard.py ok")
        return 0
    # the hook input is UTF-8 whatever the console's code page (cp1252 / cp1258 on Windows): the project paths are
    # Vietnamese, and decoding them with the locale either failed (and let every call through) or garbled them
    raw = sys.stdin.buffer.read().decode("utf-8", "replace")
    if not raw.strip():
        return 0
    try:
        call = json.loads(raw)
    except ValueError:
        return 0
    if not isinstance(call, dict):
        return 0
    inp = call.get("tool_input") or {}
    if isinstance(inp, dict):
        texts = [str(inp.get(k)) for k in ("command", "file_path", "path", "notebook_path", "pattern") if inp.get(k)]
    else:
        texts = [str(inp)]                         # a freeform tool (Codex's patch can come as the bare text)
    for text in texts:
        found = hits(expand(text, home, appdata) if home else text, protect, allow)
        if found:
            print(f"Blocked by VidCC Studio: this {call.get('tool_name', 'tool')} call reaches {found}, which holds "
                  "credentials or the app's private data. The production agent never needs it (uploads and "
                  "Google Drive are done by the app). Continue without it.", file=sys.stderr)
            return 2
    globs = [glob_re(g) for g in readonly]
    for path in edited_paths(call):
        p = posixpath.normpath(norm(path))        # ../channel.json from the project folder is the channel's
        if any(g.match(p) for g in globs):
            print(f"Blocked by VidCC Studio: {path} is the channel's (or the human's) and the agent never edits it. "
                  "Change the project's own files instead, or tell the human what should change there.", file=sys.stderr)
            return 2
    return 0


def run() -> int:
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")   # the reason reaches Codex / Claude Code as UTF-8
    except (AttributeError, ValueError):
        pass
    try:
        return main()
    except Exception:                                # fail closed, but say why (Codex hides stderr unless exit 2)
        print("VidCC Studio's guard.py failed, so this call is blocked. Tell the human (it is a bug in the app):\n"
              + traceback.format_exc(limit=3), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(run())
