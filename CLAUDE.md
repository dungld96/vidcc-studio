# VidCC Studio

## Business

A Windows desktop app for producing long documentary-style YouTube videos with AI.
The user supplies a script, narration audio and subtitles, plus a short brief. An
autonomous agent (the user's own Claude Code, Pro/Max login; or Codex on their ChatGPT login, chosen in Settings,
fixed per project once it starts) researches archival
material, builds the video and delivers it. The human steers, approves and
fine-tunes; the agent does the work.

Principles: autonomous by default, human by exception, everything visible and
controllable, recoverable after any failure.

## Where things are

- `README.md`: the user guide (Vietnamese): install, use, build.
- `docs/ARCHITECTURE.md`: how it is built: module map, folders on disk, each subsystem's mechanics, toolkit commands,
  testing. Read the section of the area you change; keep it current when the mechanics change.
- `docs/ROADMAP.md`: planned work. `docs/UPDATES.md`: update server and releases. `docs/CODEX.md`: what running Codex
  as the agent needs (3.8); `docs/AB-TEST.md`: how Codex is compared with Claude Code before release.
- `playbook/AGENT.md` / `playbook/CHANNEL.md`: the production agent's / channel assistant's instructions (product
  behaviour, not developer docs); `playbook/agents/vidcc-reviewer.md`: the subagent that looks at pictures for it.
  `skills/yt-thumbnail/SKILL.md`: the thumbnail skill.
- Most `src/main/*.ts` files start with a comment saying what they do (not `bus.ts`, `index.ts` or `settings.ts`).

## Rules

**Working**
- Branches are named for what they do: `feat/<feature>` or `fix/<bug>` (e.g. `feat/error-bundle`), never a generated name.
  Exception: a cloud session works on the `claude/...` branch it was given.
- `npm run typecheck` must pass before committing. Tick the matching checklist item in `docs/ROADMAP.md` in the same change.
- A change to `agent.ts`, `backend.ts`, `claude.ts`, `codex.ts` or `usage.ts` must pass `npm run test:agent` (the agent
  replay test); a change to `guard.py` must pass `npm run test:guard`.
- Minimal dependencies, exact version pins. Python pins live in `scripts/pin_requirements.py` (regenerates
  `toolkit/requirements.txt` with hashes); changing one means re-testing the toolkit chain and bumping render.py's
  segment-hash `"v"`.
- UI text in Vietnamese; code, comments and the playbooks in English.

**Files and contracts**
- Files in the project folder are the source of truth. The UI reads files; never derive state from chat text.
- A contract change updates `src/shared/types.ts`, the toolkit and the playbook together.
- `playbook/AGENT.md` is product behaviour. Change it deliberately and keep it consistent with the toolkit.
- Toolkit scripts stay standalone: `script.py <project_dir> …`, progress as `@@vidcc {json}` lines. They run only with
  the app's venv (`toolkitPython()`), never the Python from Settings.
- Shared files have one writer at a time: `.vidcc/locks/<name>.lock` (`project_lock` / `hold_lock` in
  `toolkit/vidcc/common.py`, `withLock` in `src/main/locks.ts`). A toolkit script that edits a shared file holds its
  lock for the whole run; the app takes it only to save, and shows the matching view read-only while someone else
  holds it. JSON writes are atomic on both sides. `render` (render/assemble/music/mix) fails fast instead of waiting;
  children of a holder inherit its lock (`VIDCC_HELD_LOCKS`), and a forked child never releases its parent's lock.

**Human edits win**
- Shots with `"locked": true` are never changed by the agent or `plan.py` (one that no longer fits is kept in
  `plan.json` `orphaned_locked`, never dropped).
- Assets with `"status_by": "human"` keep the human's status (`upsert_asset`, `assets.py`).
- A thumbnail spec with `"text_by": "human"` keeps the human's words ("Sửa chữ", `editThumbText` in `thumbs.ts`).
- A title with `"by": "human"` in `output/titles.json` is never replaced; sound-effect cues `by: human` / `locked` are
  never changed by the agent; a channel-draft field in `human.json` only gets proposals.

**Subscription and credentials**
- Claude Code runs on the user's subscription: never use `--bare`, never require an API key for the main flow (an
  API-key mode is a separate, later feature).
- The agent never sees credentials. Tokens stay in the main process; uploads and publishing are app actions started by
  a human click. Secrets on disk are encrypted (safeStorage); the agent runs with deny rules + the `toolkit/guard.py`
  hook (`src/main/guard.ts`): keep both when adding a new secret or a new place where one lives. The error bundle
  (`src/main/bundle.ts`) must leave it out too (settings blanked, token files never read, known values scrubbed).

**Pixels**
- Anything that changes rendered pixels must be part of the segment hash in `render.py`; bump its `"v"` when renderer
  output changes. It covers the files, cues (plus the `SUB_TAIL` they linger), the default card background, the font
  files (`font_signature`) and the channel's `look` when it differs from the base template's (`look_of`: existing
  projects keep their hashes).
- Fonts ship in `toolkit/fonts` (`scripts/fonts.mjs`). Which font is the channel's choice (`use_project_fonts` in
  `vidcc/common.py`: the profile's `font_files`, else the pair for the channel's language, else Japanese); never pick a
  font by globbing the fonts folder.
- Thumbnails come only from the `skills/yt-thumbnail` skill, one for every channel, and every one must pass `check.py`.
  Layouts are shared: a profile only picks, colours and sizes them. Anything that changes a thumbnail's pixels must
  show in `skills/yt-thumbnail/tests/golden.py` (run it with the venv; `--update` only for an intended change). A
  picture from another image AI enters only through `make.py --background` (text and brand are always ours).

**Channels have their own identity**
- The app holds the mechanism and the technical limits (loudness, YouTube rules, licensing, the human's edits
  winning); taste lives in the channel's profiles, never in code or the playbook: the thumbnail profile
  (`<channel>/thumbnail/`), the production style (`<channel>/style/`), the title rules, the notes. Each starts from a
  template (per language or genre) and is copied into each project (`channel/`), which is what the scripts read.
- A feature that has a look, a sound, a tone or a "how much" asks "what does the channel decide?" first: its numbers
  in a profile's JSON, the rest in the profile's `guide.md`, which the agent follows. Templates' defaults keep
  existing channels' output unchanged.

## Gotchas

- A project's agent is fixed once it starts (`project.json` `agentKind`); everything CLI-specific lives in a driver
  (`claude.ts`, `codex.ts`), never in `agent.ts`. Codex is chosen in Settings (`agentKind`, no separate switch); it runs
  `codex app-server` with the app's own CODEX_HOME (`docs/CODEX.md`).
- Agent process: `claude -p --input-format stream-json --output-format stream-json --verbose`, one per project, cwd =
  project folder, `--permission-prompts none`; details in `docs/ARCHITECTURE.md` → Agent.
- Usage: add only each `result`'s `model_usage_since_last_result`; `modelUsage` and `total_cost_usd` are per-process totals.
- The narration's length is measured by decoding it (`audio_duration`), never from a header.
- Paths passed to the agent and toolkit are forward-slash (Git Bash on Windows).
- Claude Code on Windows needs Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, never WSL's bash); `claude` may be a `.cmd` shim
  (`shell: true`).
- TypeScript 7: no `baseUrl`, `paths` must be relative. electron-builder in CI needs `--publish never`.
- Library of Congress: item URLs come back as `http://` (use https); filter by `dates` or results are modern.
  Wikimedia rate-limits anonymous clients hard (429 + Retry-After). Stereo cards need splitting.
- No Windows here? See `docs/ARCHITECTURE.md` → Testing without Windows.
