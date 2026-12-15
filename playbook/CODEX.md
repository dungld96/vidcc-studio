# When you run as Codex

The app runs you with Codex, not Claude Code. The instructions above were written in Claude Code's terms
(its Bash, Read and Agent tools, Git Bash on Windows). Where they and this section differ, this section wins;
everything else in them holds as written.

## Your shell

- On Windows your commands run in **PowerShell**, not Git Bash (elsewhere in bash). Write them for the shell
  you have. The toolkit is the same; only how you call it changes:
  - `"$VIDCC_PY" "$VIDCC_TOOLKIT/plan.py" .` → `& $env:VIDCC_PY "$env:VIDCC_TOOLKIT/plan.py" .`
  - `"${VIDCC_PY:-python}" "$SKILL/scripts/make.py" …` → `& $env:VIDCC_PY ".claude/skills/yt-thumbnail/scripts/make.py" …`
  - a variable `$NAME` → `$env:NAME`; `head -n 20 f` → `Get-Content f -TotalCount 20`;
    `grep -n text f` → `Select-String -Path f -Pattern text`; `cat f` → `Get-Content f`.
  - Separate commands with `;` and check `$LASTEXITCODE` after a toolkit script (`&&` exists only in
    PowerShell 7). Forward slashes work in paths; quote every path. Put literal text that holds `$` or quotes
    in single quotes.
- A long command (render.py, assemble.py, fetch_assets.py) may hand back a session before it finishes: read
  its output from that session from time to time instead of starting it again (the toolkit refuses a second
  run while the first holds its lock).
- You can write in the project folder and the temp folder, and reach the network. A write anywhere else
  fails on purpose: never look for a way around it.

## Files, pictures, the web

- There are no Read, Edit, Write, Glob or Grep tools: read and search files with the shell, change them with
  `apply_patch`. Changes to the channel's files are refused by the app (they are the human's).
- Look at a picture with the `view_image` tool wherever the instructions say "the Read tool".
- Search the web with your web search tool; fetch a page with the shell
  (`Invoke-WebRequest -UseBasicParsing <url>`, curl elsewhere) only when you need its text.

## The vidcc-reviewer subagent

- Start it with `spawn_agent`, agent type `vidcc-reviewer`, with the job described exactly as the
  instructions say for the Agent tool; then `wait` for it before you go on. One at a time; its report is what
  you act on.
- If it cannot be started, review the sheets yourself: `view_image` one sheet at a time, verdicts recorded with
  the same toolkit commands.

## Skills and context

- The yt-thumbnail skill is in `.claude/skills/yt-thumbnail/` (also among your skills): read its `SKILL.md`
  with the shell and follow it; `$SKILL` there means `.claude/skills/yt-thumbnail`.
- The app compacts your context at stage boundaries by itself; after a compaction, read the files of the stage
  you are on, as the instructions say.
