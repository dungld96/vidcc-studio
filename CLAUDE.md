# VidCC Studio

## Business

A Windows desktop app for producing long documentary-style YouTube videos with AI.
The user supplies a script, narration audio and subtitles, plus a short brief. An
autonomous agent (the user's own Claude Code, Pro/Max login) researches archival
material, builds the video and delivers it. The human steers, approves and
fine-tunes; the agent does the work.

Principles: autonomous by default, human by exception, everything visible and
controllable, recoverable after any failure.

Setup, structure and commands are in `README.md`; planned work in `docs/ROADMAP.md`.

## Rules

- `playbook/AGENT.md` is product behaviour (the production agent's instructions), not
  developer docs. Change it deliberately and keep it consistent with the toolkit.
- Files in the project folder are the source of truth. The UI reads files; never derive
  state from chat text. A contract change updates `src/shared/types.ts`, the toolkit
  and the playbook together.
- Claude Code runs on the user's subscription: never use `--bare`, never require an API key
  for the main flow (an API-key mode is a separate, later feature).
- The agent never sees credentials. Tokens stay in the main process; uploads and publishing
  are app actions started by a human click. Secrets on disk are encrypted (safeStorage); the agent
  runs with deny rules + the `toolkit/guard.py` hook (`src/main/guard.ts`) — keep both when adding
  a new secret or a new place where one lives. The error bundle (`src/main/bundle.ts`) must leave it out too
  (settings blanked, token files never read, known values scrubbed).
- Human edits win: shots with `"locked": true` are never changed by the agent or `plan.py`
  (one that no longer fits is kept in `plan.json` `orphaned_locked`, never dropped);
  assets with `"status_by": "human"` keep the human's status (`upsert_asset`, `assets.py`); a thumbnail
  spec with `"text_by": "human"` keeps the human's words ("Sửa chữ", `editThumbText` in `thumbs.ts`).
- Shared files have one writer at a time: `.vidcc/locks/<name>.lock` (`project_lock` / `hold_lock`
  in `toolkit/vidcc/common.py`, `withLock` in `src/main/locks.ts`). A toolkit script that edits a
  shared file holds its lock for the whole run; the app takes it only to save, and shows the
  matching view read-only while someone else holds it. JSON writes are atomic on both sides.
  `render` (render/assemble/music/mix) fails fast instead of waiting; children of a holder
  inherit its lock (`VIDCC_HELD_LOCKS`), and a forked child never releases its parent's lock.
- Anything that changes rendered pixels must be part of the segment hash in `render.py`;
  bump its `"v"` when renderer output changes. It covers the files, cues (plus the `SUB_TAIL` they linger), the
  default card background, the font files (`font_signature`) and the channel's `look` when it differs from the base
  template's (`look_of`: existing projects keep their hashes); fonts ship in `toolkit/fonts` (`scripts/fonts.mjs`).
  Which font is the channel's choice (`use_project_fonts` in `vidcc/common.py`: the profile's `font_files`, else the pair
  for the channel's language, else Japanese); never pick a font by globbing the fonts folder.
- Thumbnails come only from the `skills/yt-thumbnail` skill, one for every channel; a channel's look lives in
  its thumbnail profile (`<channel>/thumbnail/style.json` + `guide.md`, from the skill's `profiles/<ja|en>`
  templates; the project's copy in `channel/thumbnail/` is what the scripts read, `thumbprofile.py`), never in
  code, and every thumbnail must pass `check.py`. Layouts are shared: a profile only picks, colours and sizes them.
  Anything that changes a thumbnail's pixels must show in `skills/yt-thumbnail/tests/golden.py` (run it with the
  venv; `--update` only for an intended change). A picture from another image AI enters only through
  `make.py --background` (text and brand are always ours).
- Channels have their own identity: the app holds the mechanism and the technical limits (loudness, YouTube rules,
  licensing, the human's edits winning); taste lives in the channel's profiles, started from a template per genre and
  copied into each project (`channel/`), never in code or the playbook. A feature that has a look, a sound, a tone or a
  "how much" asks "what does the channel decide?" first: its numbers in a profile's JSON, the rest as the profile's
  `guide.md`, which the agent follows. Templates' defaults keep existing channels' output unchanged.
- Toolkit scripts stay standalone: `script.py <project_dir> …`, progress as `@@vidcc {json}` lines.
- UI text in Vietnamese; code, comments and the playbook in English.
- Minimal dependencies, exact version pins. `npm run typecheck` must pass before committing. Python pins live in
  `scripts/pin_requirements.py` (regenerates `toolkit/requirements.txt` with hashes); changing one means re-testing
  the toolkit chain and bumping render.py's segment-hash `"v"`.
- Tick the matching checklist item in `docs/ROADMAP.md` in the same change.
- Branches are named for what they do: `feat/<feature>` or `fix/<bug>` (e.g. `feat/error-bundle`), never a generated name.

## Technical details

- Agent: one long-lived `claude -p --input-format stream-json --output-format stream-json --verbose`
  process per project, cwd = project folder, playbook via `--append-system-prompt-file`,
  `--permission-prompts none`. Session id in `.vidcc/session.json` is marked resumable only
  after the first `system/init`; `system/init` repeats every turn. A resume that finds no conversation
  (`startup_failure_reason: resume_target_not_found`: folder moved, cleaned up, other machine) starts a new
  session briefed from the project files, the brief and the recent chat (`recoveryPrompt` in `agent.ts`).
  A human message no turn picked up is re-sent once if Claude Code dies first.
- After a quit or crash (0.2): `.vidcc/agent_run.json` (`inTurn`, queued human messages, pid, session id) is kept
  current while the agent runs and left as it was by a quit (`stopAll`) or a crash. At start `recoverAfterRestart`
  (`index.ts`) stops what outlived the last run (an app-owned lock holder, or a Claude Code whose command line names
  our session id), resumes cut-short turns with `resumePrompt`, and `settleStages` turns `running` stages into
  `interrupted` whenever nothing works on the project (no agent process, app job or live lock). A stop by hand
  ("Tắt agent") does not resume. Half-written files are cleared by whoever takes the `render` lock (`clear_partials`
  in `vidcc/common.py`, same pattern as `removePartials` in `jobs.ts`); `fetch_assets.py` drops broken images
  (`check_library`) and reopens their queries; files are fsync'ed before the rename that makes them final.
- Usage and plan limits (0.3, `src/main/usage.ts`): each `result` adds that turn's share to `.vidcc/usage.json`
  (`model_usage_since_last_result`; `modelUsage` and `total_cost_usd` are per-process totals, so never add those).
  `rate_limit_event` → `<userData>/limits.json` (the plan's windows, account-wide). A turn the plan refuses
  (`rate_limit_event` status `rejected`, `api_error_status` 429 or Claude Code's limit text) is not an error: agent
  status `limited`, a wait until the reset (+1 min; 15 min when unknown) kept in `agent_run.json` `limit`, then
  `limitResumePrompt`. A message or "Tiếp tục ngay" ends the wait; "Tắt agent" cancels it. An `api_retry` 429 is
  Claude Code waiting by itself: `limited` until the next assistant event.
- Autonomous mode (0.5, `src/main/auto.ts`): `project.json` `mode: "auto"` + `autoRun` (no `outcome` = running).
  `startAuto` runs `preflight` (inputs, toolkit, intro/outro files) then the kickoff; failing it leaves the run
  `blocked` (retry or guided). Every turn end (`agent.onTurnEnd`) goes to `auto.onTurnEnd`: a `failed` stage ends the
  run as failed, `deliver` done + complete `output/` (`missingOutputs`, incl. report.md's `## Quyết định tự đưa ra`)
  as delivered, otherwise a "continue" nudge (3 in a row with nothing changed on disk, or 40 in all: stalled). Any
  end switches back to `mode: "guided"` and leaves the agent a note. While it runs the main process refuses edits
  (`hp`/`ha` handlers in `index.ts`) and the UI is read-only; "Dừng & chuyển sang thủ công" is `auto.handover`.
  The agent learns the mode from the kickoff, `VIDCC_MODE` and `project.json`; `state.py approval` needs
  `--decision`/`--reason` in auto mode and records `answered_by: "agent"`.
- Production queue (3.1, `src/main/queue.ts`): `<userData>/queue.json` (`QueueState` in `types.ts`), account-wide. Only
  autonomous runs, one at a time, started by "Chạy hàng đợi"; `auto.startFromQueue` switches a project to `mode: "auto"`
  with a fresh run, `auto.onRunEnd` reports every end (failed/stalled/blocked/handed_over are noted and skipped), the
  finished project's Claude Code is stopped and the next one starts. A queued project waits for its input import
  (`importEnded`); batch-created projects are guided with no `autoStart`, so only the queue starts them. Pause = start no
  other. After a restart `queue.afterRestart` settles the running entry and goes on.
- Shot review (1.2, `toolkit/review_shots.py`): sheets of shots with their narration, `flag`/`ok` into `work/qa.json`
  (an entry counts only while the shot shows the same asset), `swap` writes `plan.json` under the `plan` lock, refuses
  locked shots and marks the shot `"picked": "qa"`, which `plan.py` keeps for the same slot (`--fresh` drops it).
  `picked` is not a pixel key. The Shots tab shows the flags (`qaOf` in `types.ts`).
- Channels (3.5, `src/main/channels.ts`): `<projectsRoot>/<channel>/channel.json` (`ChannelConfig`: name, one language,
  intro/outro library in `clips/` + defaults) and the channel's project folders. A project copies what it uses at creation
  (`project.json` `channel` = `ChannelSnapshot`, `intro`/`outro`); a later channel change bumps `rev` and reaches a project
  only by "Cập nhật theo kênh". Membership is where the folder is (`ProjectSummary.channelId`); a project directly in the
  root has none and is moved by hand. `migrateToChannels` runs once (`<userData>/channels-migrated`) after the orphans are
  stopped and before resuming: old root projects and `<userData>/stock` go into a channel named after the thumbnail skill's
  brand. Clip references are absolute and re-found by id when a channel folder moves (`relinkClips`). The agent may not
  edit `channel.json` / `clips/` / `thumbnail/` nor the project's `channel/` copy (deny rules in `guard.ts`).
  `Settings.currentChannel` is the one the app shows. `ChannelConfig.defaults` (brief, notes, mode, light, render, audio)
  start a new project (`applyDefaultsToProject`: only the keys set go into `work/render.json` / `work/audio.json`, the
  agent fills the rest; notes → `channel/notes.md`, the only default that follows "Cập nhật theo kênh" and bumps `rev`).
  Google: a channel may sign in with its own account (`<userData>/channels/<id>/google-token.bin`, `accountFor` in
  `google.ts`), else the shared one; its `driveFolder` is where new projects deliver.
  Channel assistant (step 5, `src/main/assistant.ts`, `playbook/CHANNEL.md`, `toolkit/channel.py`): `<channel>/assistant/` is a
  project-like folder (`kind: 'channel-assistant'`, hidden from `listProjects` unless `{ assistants: true }`) run by the same
  agent machinery; it changes only `assistant/draft/` and only through `channel.py` (sources per field; a field in
  `human.json`, written by the app's `--by human` edits, becomes a proposal). New channels start as `status: 'draft'` (no
  projects); `applyDraft` (human only, `channel.py check` must pass) backs up to `versions/` and copies the draft in.
  Thumbnail profiles: `src/main/thumbprofile.ts` (template per
  language, copy into projects at creation / "Cập nhật theo kênh" / start for older projects, preview).
- YouTube title (3.7, `toolkit/title.py`): `ChannelDefaults.title` (`TitleRules`: guide = the channel's prompt, min/max
  characters, candidates; unset → `titleRulesOf(language)`) is copied into the project's `channel/title.json` at creation and
  by "Cập nhật theo kênh" (it bumps `rev`). `title.py set` writes `output/title.txt` + `output/titles.json` (`TitleFile`,
  `title` lock) and checks it (no word on both the title and the delivered thumbnail but the topic: `shared_words` /
  `thumb_words` in the skill's `thumbprofile.py`, also used by `check.py`; hard for the agent's title); the human's pick or typed title (`pickTitle` in `index.ts` → `title.py pick --by human`) is
  `by: "human"` and never replaced. `description.txt` carries no title line. Auto mode delivers only with a title passing
  the hard checks (`missingOutputs`). The channel assistant drafts it as field `title`.
- Channel style (1.9, `src/main/style.ts`, `toolkit/styles/<template>/`): `<channel>/style/` = `style.json` (`ChannelStyle`:
  `look` for render.py, `music.palette`/`moods` for music.py, `sfx` for sfx.py) + `guide.md` (the agent's production guide:
  material, what to reject, music, sound effects, description). Copied into `channel/style/` like the thumbnail profile; read by
  `channel_style` in `vidcc/common.py` over the templates. `history-doc` holds what was in the code (same pixels, hashes,
  music); channels from before get it with sound effects off. Sound effects (`toolkit/sfx.py`, `work/sfx.json`): procedural
  sounds only, automatic accents computed from the plan (muted ones listed), the human's cues (`by: human` / `locked`) never
  changed by the agent; `mix.py` builds the tracks and keeps its old key when there are none. Besides the procedural
  sounds: the channel's library (`<channel>/sfx/`, `src/main/sfxlibrary.ts`, copied to `channel/sfx/`: `lib:<id>`) and sounds
  fetched per project (`toolkit/sfxlib.py`, `work/sfx/`: `dl:<id>`) from Wikimedia Commons and Freesound, only licences the
  channel accepts (never NC/unclear), credits via `sfx.py credits`. Freesound goes through the app's 127.0.0.1 proxy
  (`src/main/freesound.ts`, `VIDCC_FREESOUND_PROXY`) that adds `freesoundApiKey` (encrypted, blanked in the bundle).
  The channel assistant drafts it as fields `production` (guide.md), `look`, `music`, `sfx` (`draft/style/`, merged deep).
- What the human does in the app reaches the agent as notes (`notifyAgent` → `.vidcc/app_notes.jsonl`, delivered by
  the `toolkit/notes.py` hook as `additionalContext` on the next prompt / tool result), never as a chat message:
  no extra turn, no interruption, nothing lost while the agent is stopped.
- Remote control bots (3.6): `src/main/remote.ts` holds the commands, the "moi" wizard and the notes; transports
  `telegram.ts` (long polling) and `slack.ts` (Socket Mode: `apps.connections.open` + WebSocket, every envelope acked at
  once, event ids deduped, a new socket on `disconnect` or system resume) hand it the paired person's texts and button
  data (`remote.onText` / `onButton`). Each is off unless `Settings.telegramEnabled` / `slackEnabled`; tokens in settings
  (`telegramBotToken`, `slackBotToken`, `slackAppToken`: encrypted like `imageApiKey`, blanked in the error bundle). One
  paired person each, private chat / DM only (`<userData>/telegram.json`, `slack.json`); both can be on, notes go to both.
  On purpose they only create one `mode: "auto"` project from a Drive link (through `createProject` in `index.ts`),
  refused while anything runs (`busyReason`), show status, hand over and (`tieptuc`) start a stopped, undelivered
  autonomous run again (`auto.startFromQueue`, same refusals); notes come from `auto.onRunStart` / `onRunEnd`,
  `agent.onLimitHit` and `importFailed`. Uploads stay human clicks on the PC. `capnhat` / the note on `updater.onUpdateReady`
  offer "Khởi động lại để cập nhật": confirmed, only while nothing runs (`deps.restartToUpdate` re-checks `busyList`, so the
  quit confirmation never shows), `remote-update.json` lets the restarted app report the result. Web calls use Electron's `net.fetch`
  (Windows proxy / VPN). `VIDCC_TELEGRAM_API` / `VIDCC_SLACK_API` override the APIs (testing).
- Self-update (0.4, `src/main/updater.ts`, `docs/UPDATES.md`): electron-updater, generic provider (the repo is private,
  so no GitHub Releases). CI bakes `vars.VIDCC_UPDATE_URL` into `app-update.yml` and, on a `v*` tag matching
  `package.json`, uploads installer + blockmap then `latest.yml` (S3-compatible). Downloads by itself; installs only on a
  quit (`autoInstallOnAppQuit`) or "Khởi động lại để cập nhật" (`requestQuit(win, true)`: same confirm and stop as a quit),
  never mid-run. `VIDCC_UPDATE_URL` at run time overrides the feed (testing).
- User messages are `{"type":"user","message":{"role":"user","content":…},"parent_tool_use_id":null,"session_id":…}`;
  interrupt is a `control_request` with `subtype: "interrupt"`.
- Project files reach the renderer through the `vidcc://p/<projectId>/<path>` protocol (Range-capable).
- The narration's length (= the video's) is measured by decoding it (`audio_duration` in `vidcc/common.py`), never
  from a header: VBR MP3s without a Xing header and joined MP3s make ffmpeg and ffprobe guess from the bitrate.
- Render cache is content-based (size + head/tail sha1), so moving a project doesn't re-render. Segment files are
  named by their hash (`seg_<hash>.mp4`), shot ids are start times, the hash takes only what makes pixels
  (`PIXEL_KEYS`), and re-planning keeps unchanged shots' pictures: a local change re-renders locally (M2).
- Paths passed to the agent and toolkit are forward-slash for Git Bash on Windows.
- The toolkit runs only with the app's venv (`toolkitPython()`), never the Python from Settings (that one only
  builds the venv and runs the stdlib-only hooks). Without the venv, toolkit jobs fail with `TOOLKIT_MISSING` and
  the agent does not start: what it was sent waits in `.vidcc/toolkit_wait.json` until "Cài bộ công cụ" succeeds.
  On Windows the agent also waits there for Git Bash (`gitBashProblem` in `env.ts`: Settings path, usual folders,
  the Git for Windows registry key, `git.exe` on PATH; never WSL's bash); "Kiểm tra lại" or saving the path releases it.

## Notes

- Claude Code on Windows needs Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`); `claude` may be a `.cmd` shim (`shell: true`).
- TypeScript 7: no `baseUrl`, `paths` must be relative. electron-builder in CI needs `--publish never`.
- Library of Congress: item URLs come back as `http://` (use https); filter by `dates` or results are modern.
  Wikimedia rate-limits anonymous clients hard (429 + Retry-After). Stereo cards need splitting.
- Testing without Windows: build a 5-minute fixture project and run the toolkit chain; drive the UI with
  Playwright `_electron.launch({ args: ['.', '--no-sandbox'] })` under `xvfb-run` (launch with `'.'`, or
  userData lands in `~/.config/Electron`). Agent smoke test: one stream-json line into `claude -p … --model haiku`.
