# VidCC Studio — developer guide for Claude Code

Windows desktop app (Electron + React + TypeScript) that drives the user's locally
installed **Claude Code CLI** (Pro/Max login) to produce documentary videos, plus a
**Python toolkit** that does the media work. Roadmap: `docs/ROADMAP.md`.

Two different instruction files — don't mix them:
- `CLAUDE.md` (this file): for developing this repo.
- `playbook/AGENT.md`: appended to the system prompt of the *production agent* the app runs inside each video project. Changing it changes product behaviour.

## Layout

```
src/main/       Electron main (Node)
  index.ts      window, vidcc:// protocol (project files, Range support), all IPC handlers
  agent.ts      spawns `claude -p` in stream-json in/out mode, parses events → feed
  jobs.ts       runs toolkit scripts from the app, parses "@@vidcc {json}" progress lines
  projects.ts   project folders, snapshots, plan/asset/approval edits, fs.watch
  google.ts     Drive OAuth (loopback + PKCE, safeStorage), list/download/resumable upload
  env.ts        tool discovery (claude, Git Bash, python venv, ffmpeg-static), toolEnv()
src/preload/    contextBridge API (window.vidcc) — the only renderer→main surface
src/renderer/   React UI (pages/, components/), plain CSS in styles.css
src/shared/     types.ts — mirrors the on-disk file contracts
toolkit/        Python scripts, each `script.py <project_dir> ...`; shared code in vidcc/common.py
playbook/       AGENT.md for the production agent
```

## Commands

```bash
npm install
npm run dev          # electron-vite dev
npm run typecheck    # must pass before committing
npm run build        # electron-vite build → out/
npm run dist:win     # NSIS installer (CI does this: .github/workflows/build-win.yml)
python -m py_compile toolkit/*.py toolkit/vidcc/*.py
```

## Invariants (do not break)

- **Files are the source of truth.** Every stage writes to the project folder; the UI reads
  files, never parses chat text for state. Contracts: `work/assets/manifest.json`,
  `work/structure.json`, `work/keywords.json`, `work/plan.json`, `work/segments/*.json`,
  `.vidcc/state.json`, `.vidcc/approvals.json`, `.vidcc/events.jsonl`, `.vidcc/session.json`.
  When a contract changes, update `src/shared/types.ts`, the toolkit, and `playbook/AGENT.md` together.
- **Claude Code runs on the user's subscription**: never add `--bare` (it ignores the
  OAuth login) and never require an API key for the main flow.
- **The agent never sees credentials.** Google tokens live in the main process only;
  uploads/publishing are app actions triggered by a human click.
- **Human edits win.** Shots with `"locked": true` are preserved by `plan.py` and must not be changed by the agent.
- **Incremental render.** Segment cache keys are content-based (`render.py: seg_hash`,
  `file_fingerprint`); anything that affects pixels must be part of the hash. Bump the
  `"v"` field when the renderer's output changes.
- **Toolkit scripts stay standalone**: runnable from a shell with only the project dir,
  stdout progress as `@@vidcc {json}`, stage updates via `update_stage`.
- Paths handed to the agent/toolkit are forward-slash (`posix()`), Windows Git Bash friendly.

## Conventions

- UI strings in Vietnamese; code, comments, and the playbook in English.
- Keep dependencies minimal; prefer Node/Electron built-ins (no chokidar: ESM-only).
- Pin exact versions in package.json.

## Testing without Windows

- Build a small fixture project: 5 minutes of audio + trimmed SRT in `<proj>/input/`, then run
  the toolkit chain (`plan.py`, `render.py --jobs 4`, `render.py --still 18`, `assemble.py`).
- UI: `npm run build`, then Playwright `_electron.launch({ args: ['.', '--no-sandbox'] })` under
  `xvfb-run`. Launch with `'.'` (not `out/main/index.js`) or userData lands in `~/.config/Electron`.
- Settings live in `<userData>/settings.json` (`~/.config/VidCC Studio/` on Linux); point
  `projectsRoot` at the fixture folder.
- Agent protocol smoke test (costs a few cents): pipe one
  `{"type":"user","message":{"role":"user","content":"..."},"parent_tool_use_id":null,"session_id":"<uuid>"}`
  line into `claude -p --input-format stream-json --output-format stream-json --verbose --model haiku`.

## Gotchas already hit

- TypeScript 7: no `baseUrl`; `paths` must be relative (`./src/...`).
- electron-builder in CI needs `--publish never`.
- Library of Congress returns `http://` item URLs — switch to https; use `dates` filter or results are modern.
- Wikimedia rate-limits anonymous clients hard (HTTP 429 + Retry-After) on both API and upload hosts.
- Stereograph cards need splitting (`fetch_assets.looks_stereo`).
- Claude Code on Windows needs Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`); `claude` may be a `.cmd` shim needing `shell: true`.
- Stream-json emits `system/init` per turn; session is marked resumable only after the first init.
