# Architecture

How VidCC Studio is built, for whoever changes it. The rules are in `CLAUDE.md`; the user guide is `README.md`;
the production agent's own instructions (and the project folder's file contracts) are `playbook/AGENT.md`.
Every module in `src/main/` starts with a comment saying what it does: read it before changing the module.
Numbers like (0.2) or (3.5) are `docs/ROADMAP.md` items.

## Map

```
src/main/            Electron main process (Node)
  index.ts           startup, IPC handlers, recovery after a restart, createProject
  agent.ts           the project's agent: session, message queue, recovery, limits, compaction (any CLI)
  backend.ts         what agent.ts needs from an agent CLI (AgentDriver, AgentEvent); the project's agentKind
  claude.ts          the Claude Code driver: claude -p stream-json, its args, skills/subagents, its events
  auto.ts            autonomous mode            queue.ts      production queue
  usage.ts           usage and plan limits      jobs.ts       toolkit jobs started by the app
  projects.ts        project folders, snapshots, fs.watch       locks.ts  shared locks (withLock)
  channels.ts        channels, intro/outro library, migration   assistant.ts  channel assistant
  thumbprofile.ts    channel thumbnail profiles thumbs.ts     thumbnails made with another image AI
  style.ts           channel production style   sfx.ts / sfxlibrary.ts / freesound.ts  sound effects
  remote.ts          bot commands and notes     telegram.ts / slack.ts  bot transports
  google.ts          Drive OAuth, upload        updater.ts    self-update
  guard.ts           agent deny rules + hook    bundle.ts     error bundle ("Gói lỗi")
  env.ts             external tools, toolkit venv, Git Bash
src/preload/         safe API for the UI (contextIsolation)
src/renderer/        React UI (Vietnamese); the channel page: pages/Channel.tsx + components/channel/
                     (editor.ts holds every part in one state, saved by channels:save → saveChannelEdits)
src/shared/types.ts  every file contract shared by app, toolkit and playbook
toolkit/             Python scripts the agent and the app both run (standalone, `@@vidcc {json}` progress)
toolkit/vidcc/common.py  shared helpers: locks, fonts, channel style, audio duration, partial files
toolkit/styles/      production-style templates per genre (history-doc, war, mystery, biography, nature, science, sleep, business, myth, lively)
skills/yt-thumbnail/ the thumbnail skill (make.py, check.py, prompt.py, profiles/, tests/golden.py)
playbook/            AGENT.md (production agent), CHANNEL.md (channel assistant),
                     agents/vidcc-reviewer.md (the production agent's picture-review subagent)
```

## On disk

```
<projectsRoot>/<channel>/
  channel.json        ChannelConfig: name, one language, intro/outro library, defaults, Drive folder, rev
  thumbnail/          thumbnail profile (style.json, guide.md, fonts/, examples/)
  style/              production style (style.json: look, music, sfx; guide.md)
  sfx/                the channel's sound-effect library
  clips/              intro/outro files
  assistant/          channel assistant: draft/, human.json, research.md
  versions/           the channel before each save / apply (20 kept)
  <project>/          the file contracts are in playbook/AGENT.md → "Project layout"; besides those:
    project.json      name, brief, sources, mode/autoRun, intro/outro, light, the channel snapshot
    .vidcc/           session.json, agent_run.json, usage.json, events.jsonl (activity log),
                      app_notes.jsonl, toolkit_wait.json, logs/
<userData>/           settings, queue.json, limits.json, telegram.json, slack.json, logs/, sfx-samples/,
                      channels/<id>/google-token.bin, toolkit venv
```

Files are the source of truth: the UI reads them (`projects.ts` watches), never chat text.

## Agent (`agent.ts`, `backend.ts`, `claude.ts`, `codex.ts`)

- Split by what depends on the CLI (3.8). `agent.ts` holds the session, the queue of messages, recovery, the plan's
  limit, compaction and the feed/usage files, and works only on `AgentEvent`s. A driver (`AgentDriver`, one per
  project session, kept across process restarts) starts the CLI and writes to it itself through a `DriverIO`
  (handshake, messages, interrupts, compaction), turns its output into `AgentEvent`s and says why it exited. Labels
  shown to the human come from the driver (`name`: "Claude Code" / "Codex", `plan`: "gói Claude" / "gói ChatGPT"), and
  so does what blocks a start (`blocker`, `agentProblem`: Git Bash for Claude Code, the login for Codex).
- The project's agent is `project.json` `agentKind` (missing = `claude`), set at creation (`newProjectAgent`: Settings
  `agentKind`) and taken again from Settings when the agent first starts (`agentFor` / `fixAgent` in `agent.ts`, also
  the pre-flight of autonomous runs and the queue); never changed once `.vidcc/session.json` exists. An A/B copy
  (`ab`) keeps its own. The machine checks (`runChecks` in `env.ts`) require Claude Code and Git Bash only while Claude
  Code is the chosen agent, Codex (installed, signed in) only while Codex is;
  `session.json` also names it (`backend`) and keeps what the driver needs to find the session (Codex's `threadId`).
- Codex (`codex.ts`, details and why in `docs/CODEX.md`): one `codex app-server` per project, `CODEX_HOME` =
  `<userData>/codex` (credentials in a file there, the user's ~/.codex untouched), `-c vidcc_session="<id>"` on the
  command line for `stopOrphan`. `thread/start` / `thread/resume` with the playbook + `playbook/CODEX.md` as
  `developerInstructions` and a config: workspace-write sandbox with network, no project AGENTS.md, the hooks
  (`codexHooks` in `guard.ts`: guard.py with the channel's files as `--readonly`, notes.py) with hook trust
  bypassed (`prepare` first runs the guard command as Codex would, `--selftest`, and reports why it fails), `*KEY*`/`*SECRET*`/`*TOKEN*` variables kept out of commands. A message during a turn waits for it and
  starts the next (as with Claude Code); compaction is `thread/compact/start`; a refused turn is
  `usageLimitExceeded`; the ChatGPT plan's windows go to `<userData>/limits-codex.json`. Skills are copied to
  `.claude/skills` (the playbook's path) and `.agents/skills` (Codex's); `vidcc-reviewer` becomes
  `<CODEX_HOME>/agents/vidcc-reviewer.toml`.
- Claude Code: one long-lived `claude -p --input-format stream-json --output-format stream-json --verbose` per project, cwd = project
  folder, playbook via `--append-system-prompt-file`, `--add-dir <toolkit>`, `--permission-mode` from Settings
  (`acceptEdits` by default), `--allowedTools` (`ALLOWED_TOOLS`), `--settings` with the deny rules and the guard hook,
  `--permission-prompts none`. Never `--bare` (it cannot use the Pro/Max login).
- User message: `{"type":"user","message":{"role":"user","content":…},"parent_tool_use_id":null,"session_id":…}`.
  Interrupt: a `control_request` with `subtype: "interrupt"`.
- The session id in `.vidcc/session.json` is resumable only after the first `system/init` (which repeats every turn).
  A resume that finds no conversation (`startup_failure_reason: resume_target_not_found`: folder moved, cleaned up,
  other machine) starts a new session briefed from the files, the brief and the recent chat (`recoveryPrompt`).
- A human message no turn picked up is re-sent once if Claude Code dies first.
- What the human does in the app reaches the agent as notes, never as a chat message: `notifyAgent` →
  `.vidcc/app_notes.jsonl` → the `toolkit/notes.py` hook adds them as `additionalContext` on the next prompt / tool
  result. No extra turn, no interruption, nothing lost while the agent is stopped. A subagent's tool calls
  (`agent_id` in the hook input) get none: the notes wait for the main agent.

### Keeping the context small

- **Picture review subagent.** `playbook/agents/*.md` are copied into `<project>/.claude/agents/` at every start
  (`installSubagents`; `{{REVIEW_MODEL}}` ← Settings `reviewModel`, default `sonnet`; not for the channel assistant).
  `vidcc-reviewer` (Bash, Read, Glob, Grep) takes one job (`assets`, `shots` with a time range, `enhance`), reads the
  sheets, records verdicts with the toolkit and returns a short report, so pictures never enter the main context.
  Claude Code (2.1.347 tested) waits for it in `-p` mode and reports it as `task_started` / `task_notification`.
  `Agent`/`Task` are in `ALLOWED_TOOLS`; the deny rules and `guard.py` apply to subagents too. The feed shows the
  Agent call and its report, not the subagent's own steps.
- **Compaction at stage boundaries** (`maybeCompact`). When a turn ends (no error, no limit, no human message
  waiting) with more stages `done` than at the last compaction and the main context ≥ 60k tokens (input + cache of
  its latest model call), the app sends `/compact <what to keep>` before `turnEnded`; that result is not an agent
  turn (`compacting`): the turn before it ends then, so the autonomous nudge follows the compaction. In
  autonomous mode the playbook ends a turn after `analyze`, `review_assets` and `plan`, so these points exist.
  `compact_boundary` (ours or Claude Code's own) counts in `usage.json` `compactions`.
- **Compact inputs.** `ingest.py` checks the inputs and writes `work/script.txt` / `work/ingest.json`; `cues` and
  `find` replace reading the `.srt`.

## After a quit or crash (0.2)

- `.vidcc/agent_run.json` (`inTurn`, queued human messages, pid, session id) is kept current while the agent runs and
  left as it was by a quit (`stopAll`) or a crash.
- At start `recoverAfterRestart` (`index.ts`) stops what outlived the last run (an app-owned lock holder, or a Claude
  Code whose command line names our session id) and resumes cut-short turns with `resumePrompt`. A stop by hand
  ("Tắt agent") does not resume.
- `settleStages` turns `running` stages into `interrupted` whenever nothing works on the project (no agent process,
  app job or live lock).
- Half-written files are cleared by whoever takes the `render` lock (`clear_partials` in `vidcc/common.py`,
  `removePartials` in `jobs.ts`); `fetch_assets.py` drops broken images (`check_library`) and reopens their queries.
  Files are fsync'ed before the rename that makes them final.

## Usage and plan limits (0.3, `usage.ts`)

- Each `result` adds that turn's share to `.vidcc/usage.json` (`model_usage_since_last_result`). `modelUsage` and
  `total_cost_usd` are per-process totals: never add those.
- Where it went: every main-agent `assistant` event is one model call (deduplicated by message id), and each
  subagent run one `task_notification` (its `usage.total_tokens`; a subagent's own calls do not stream), counted for
  the stage running then (`currentStage`: the latest running stage, else `other`) with its own token
  figures as a weight. At the result the turn's real totals are shared out by these weights into `byStage`, and
  each model's figures go to `byModel` (calls counted per model). The project's usage line shows both.
- `limitUse`: each `rate_limit_event` while the project's agent runs adds how much each plan window's utilization rose
  since the previous one (`limitSeen`; a new `resetsAt` counts from 0, the first event only sets the start). The
  windows are account-wide, so other use at the same time counts too. The bots' delivery note shows the project's
  tokens, their API price and these shares next to the windows' current utilization (`costLines` in `remote.ts`).
- `rate_limit_event` → `<userData>/limits.json` (the plan's windows, account-wide).
- A refused turn (`rate_limit_event` status `rejected`, `api_error_status` 429, or Claude Code's limit text) is not an
  error: agent status `limited`, a wait until the reset (+1 min; 15 min when unknown) kept in `agent_run.json` `limit`,
  then `limitResumePrompt`. A message or "Tiếp tục ngay" ends the wait; "Tắt agent" cancels it.
- An `api_retry` 429 is Claude Code waiting by itself: `limited` until the next assistant event.

## Autonomous mode (0.5, `auto.ts`)

- `project.json` `mode: "auto"` + `autoRun` (no `outcome` = running). `startAuto` runs `preflight` (inputs, toolkit,
  intro/outro files, Git Bash) then the kickoff; failing it leaves the run `blocked` (retry or guided).
- Every turn end (`agent.onTurnEnd` → `auto.onTurnEnd`): a `failed` stage ends the run as failed; `deliver` done +
  complete `output/` (`missingOutputs`: incl. report.md's `## Quyết định tự đưa ra` and a title passing the hard
  checks, a `description.txt` YouTube accepts: `descriptionProblems` in `shared/types.ts`, ≤ 5000 characters, no
  `<` `>`) ends it as delivered; otherwise a "continue" nudge (3 in a row with nothing changed on disk, or 40 in all:
  stalled). The run does not end while a planned picture is unsharpened (`unsharpened`). A `failed` research /
  review_assets / plan stage is sent back twice (`materialRetries`, `materialPrompt`: other sources, then generated
  visuals, playbook "Not enough material") before it ends the run.
- Any end switches back to `mode: "guided"` and leaves the agent a note. While it runs the main process refuses edits
  (`hp`/`ha` handlers in `index.ts`) and the UI is read-only; "Dừng & chuyển sang thủ công" is `auto.handover`.
- The agent learns the mode from the kickoff, `VIDCC_MODE` and `project.json`; `state.py approval` needs
  `--decision`/`--reason` in auto mode and records `answered_by: "agent"`.

## Production queue (3.1, `queue.ts`)

- `<userData>/queue.json` (`QueueState`), account-wide. Only autonomous runs, one at a time, started by "Chạy hàng đợi".
- Every autonomous start goes through `queue.runOrQueue` (a project created in autonomous mode is created guided and
  queued, "Thử lại", the bots' "tieptuc", an import that ends on a project in `mode: "auto"`): it joins the end and
  switches the queue on; `advance` also waits while any project's run is going on outside the queue's running entry.
- `auto.startFromQueue` switches a project to `mode: "auto"` with a fresh run; `auto.onRunEnd` reports every end
  (failed/stalled/blocked/handed_over are noted and skipped); the finished project's Claude Code is stopped and the next
  starts. Pause = start no other.
- A queued project waits for its input import (`importEnded`); batch-created projects are guided with no `autoStart`,
  so only the queue starts them. After a restart `queue.afterRestart` settles the running entry and goes on.

## Shot review (1.2, `toolkit/review_shots.py`)

Sheets of shots with their narration; `flag`/`ok` into `work/qa.json` (an entry counts only while the shot shows the
same asset). `swap` writes `plan.json` under the `plan` lock, refuses locked shots and marks the shot
`"picked": "qa"`, which `plan.py` keeps for the same slot (`--fresh` drops it). `picked` is not a pixel key. The Shots
tab shows the flags (`qaOf` in `types.ts`).

## Channels (3.5, `channels.ts`)

- A project copies what it uses at creation (`project.json` `channel` = `ChannelSnapshot`, `intro`/`outro`, and the
  `channel/` folder). A later channel change bumps `rev` and reaches a project only by "Cập nhật theo kênh".
- Membership is where the folder is (`ProjectSummary.channelId`); a project directly in the root has none and is moved
  by hand. `Settings.currentChannel` is the channel the app shows.
- `migrateToChannels` runs once (`<userData>/channels-migrated`), after the orphans are stopped and before resuming: old
  root projects and `<userData>/stock` go into a channel named after the thumbnail skill's brand.
- Clip references are absolute and re-found by id when a channel folder moves (`relinkClips`).
- `ChannelConfig.defaults` (brief, notes, mode, light, render, audio, title) start a new project
  (`applyDefaultsToProject`): only the keys set go into `work/render.json` / `work/audio.json`, the agent fills the
  rest; notes → `channel/notes.md`.
- Google: a channel may sign in with its own account (`<userData>/channels/<id>/google-token.bin`, `accountFor` in
  `google.ts`), else the shared one; its `driveFolder` is where new projects deliver.
- The agent may not edit `channel.json`, `clips/`, `thumbnail/`, `style/`, `sfx/`, `music/`, the app's `_music/` library nor the project's `channel/` copy
  (deny rules in `guard.ts`).

**Channel assistant** (step 5, `assistant.ts`, `playbook/CHANNEL.md`, `toolkit/channel.py`): `<channel>/assistant/` is
a project-like folder (`kind: 'channel-assistant'`, hidden from `listProjects` unless `{ assistants: true }`) run by
the same agent machinery. It changes only `assistant/draft/`, only through `channel.py` (a source per field); a field
in `human.json` (written by the app's `--by human` edits) becomes a proposal. `set`/`keep language` brings the draft's
thumbnail profile to the language (`follow_language`): another template (`ja` for ja/zh/ko, else `en`) resets its
language parts (`sizes headline ai rules` and the fields `fonts text preview guide`, as assumptions; the human's ones
become proposals). A draft JSON file that does not parse is a `check` problem naming the file, line and column (the
other commands stop with it); `runCheck` returns null only without the toolkit, a failed check is a problem saying
why. New channels start as
`status: 'draft'` (no projects); `applyDraft` (human only, `channel.py check` must pass) backs up to `versions/` and
copies the draft in.

**Thumbnail profile** (`thumbprofile.ts`): template per language from the skill's `profiles/<ja|en>`, copied into
projects at creation / "Cập nhật theo kênh" / start for older projects; preview. The scripts read the project's copy
(`channel/thumbnail/`, `thumbprofile.py`).

**YouTube title** (3.7, `toolkit/title.py`): `ChannelDefaults.title` (`TitleRules`: guide = the channel's prompt,
min/max characters, candidates; unset → `titleRulesOf(language)`) → `channel/title.json`. `title.py set` writes
`output/title.txt` + `output/titles.json` (`TitleFile`, `title` lock) and checks it: no word on both the title and the
delivered thumbnail but the topic (`shared_words` / `thumb_words` in the skill's `thumbprofile.py`, also used by
`check.py`; hard for the agent's title). The human's pick or typed title (`pickTitle` in `index.ts` →
`title.py pick --by human`) is `by: "human"` and never replaced. `description.txt` carries no title line and stays within YouTube's 5000 characters (the Delivery tab counts them).

**Production style** (1.9, `style.ts`, `toolkit/styles/<template>/`): `<channel>/style/` = `style.json`
(`ChannelStyle`: `look` for render.py, `music.palette`/`moods` for music.py, `sfx` for sfx.py) + `guide.md` (the
agent's production guide). Copied into `channel/style/` like the thumbnail profile; read by `channel_style` in
`vidcc/common.py` over the templates. `history-doc` holds what was in the code before (same pixels, hashes, music);
channels from before get it with sound effects off. A template may also carry `thumbnail_ai` and `thumbnail.md` (the
genre's part of the thumbnail guide). Each template's `name` and `description` (Vietnamese) are what the picker shows
(`TemplatePicker` in `Channel.tsx`). The channel assistant lists them with `channel.py templates` and takes one for the
draft with `channel.py template <id>` (the human's own fields become proposals); with "Để trợ lý chọn" the kickoff
(`meta.assistant.pickTemplate`) tells it to. Music palettes: `chamber`, `bright`, `ambient` (`music.py` `PALETTES`;
a new one also goes in `sounds.ts` `PALETTES` and `AudioPanel`'s moods).

**Music library** (`musiclibrary.ts`, screen `pages/MusicLibrary.tsx`, opened from the "⋮" menu after Cài đặt ("♪ Quản lý nhạc"), `toolkit/musiclib.py`): one for the app,
`<projectsRoot>/_music/library.json` (`MusicClip`: uid, group + num = the id `BED-01`, title, mood, tags, loop, gain_db,
sets, length, lufs, suggest) + `files/<uid>.<ext>`; only the main process writes it. Importing (files, folders, drag
and drop: `webUtils.getPathForFile`) copies the files in (same content, by sha1, is skipped), then
`musiclib.py --analyze` measures them (decoded length, loudness) and, when the group is not in the name
(`GROUP-NN title`), suggests one from words in the name or the sound (rise, pulse, dynamics); a clip without a group
reaches no project until the human accepts or picks one. The screen is a virtualised table (search, filters by
set/group/mood/tag/length, sort, many-at-once edits, a player at the bottom) with sets on the side. A channel picks
sets (`ChannelConfig.musicSets`, `'*'` = all; ⚙ Kênh → Âm thanh, `MusicSets.tsx`). `syncProjectMusic` gives a project
its channel's clips as `channel/music/GROUP-NN title.ext` (hard links, a copy across drives) + `.json` (uid, mood, tags,
loop, gain_db) + `usage.json` (videos per uid, from every project's `work/audio/music.json` `uids`, this one excluded):
at creation, "Cập nhật theo kênh" and app start, rewritten only when its key changes. Files copied into
`<channel>/music/` by hand join the library at app start / when the screen opens (`absorbChannelFolders`, a set named
after the channel, which the channel then uses; `imported` keeps a deleted one from coming back).

In the project the agent writes `work/music_cues.json` (mood per plan chapter, optional clip; `by: human` kept) and sets
`audio.json` `source: "library"`; `musiclib.py pick` prefers clips less used in this video, then across earlier videos.
`music.py` builds `work/audio/music.wav` from it (`musiclib.wanted`/`render`: clips levelled to -20 LUFS, loops
crossfaded, a non-looping clip followed by a bed, chapters crossfaded, stings at chapter changes; numbers in
`style.json` `music.library`); `music.json` holds what it was built from (`uids` too). An empty library: no music.wav,
`mix.py` mixes without music. `mix.py`'s key adds the build time for a library track.

**Sound effects** (`toolkit/sfx.py`, `work/sfx.json`): procedural sounds; automatic accents computed from the plan
(muted ones listed); the human's cues (`by: human` / `locked`) never changed by the agent; `mix.py` builds the tracks
and keeps its old key when there are none. Also the channel's library (`<channel>/sfx/`, `sfxlibrary.ts`, copied to
`channel/sfx/`: `lib:<id>`; the human adds one named file, or many files / whole folders at once with
`addChannelSfxPaths`: name from the file name, `what` = their description or name + folder, same content (sha1)
skipped, at most 300 per import) and sounds fetched per project (`toolkit/sfxlib.py`, `work/sfx/`: `dl:<id>`) from
Wikimedia Commons and Freesound, only licences the channel accepts (never NC/unclear), credits via `sfx.py credits`.
Freesound goes through the app's 127.0.0.1 proxy (`freesound.ts`, `VIDCC_FREESOUND_PROXY`) that adds
`freesoundApiKey` (encrypted, blanked in the bundle).
The channel page plays a made sound on its own ("▶" next to each accent): `sfx.py --sample <name> <out.wav>` →
`<userData>/sfx-samples/<app version>/<name>.wav`, served as `vidcc://s/<name>.wav`.

The channel assistant drafts all of it: fields `title`, `production` (style guide.md), `look`, `music`, `sfx`
(`draft/style/`, merged deep).

## Remote control bots (3.6, `remote.ts`)

- `remote.ts` holds the commands, the "moi" wizard and the notes; the transports hand it the paired person's texts and
  button data (`remote.onText` / `onButton`): `telegram.ts` (long polling) and `slack.ts` (Socket Mode:
  `apps.connections.open` + WebSocket, every envelope acked at once, event ids deduped, a new socket on `disconnect`
  or system resume).
- Each is off unless `Settings.telegramEnabled` / `slackEnabled`. Tokens (`telegramBotToken`, `slackBotToken`,
  `slackAppToken`) are encrypted like `imageApiKey` and blanked in the error bundle. One paired person each, private chat / DM only
  (`<userData>/telegram.json`, `slack.json`); both can be on, notes go to both.
- On purpose they only create one `mode: "auto"` project from a Drive link (`createProject` in `index.ts`), refused
  while anything runs (`busyReason`); show status; hand over; `tieptuc` restarts a stopped, undelivered autonomous run
  (`auto.startFromQueue`, same refusals). Notes come from `auto.onRunStart` / `onRunEnd`, `agent.onLimitHit` and
  `importFailed`. The delivery note carries "☁️ Tải lên Google Drive" (`d:<projectId>`) when the project has a
  `deliverTo` folder and `google.accountFor(channel)` is signed in (`driveReady`); pressing it runs `deps.upload`
  (`uploadOutputs` in `index.ts`, the Delivery tab's upload) on final.mp4, thumbnail.jpg, title.txt, description.txt,
  chapters.txt, and the bot sends the links. Every other upload stays a human click on the PC.
- `capnhat` / the note on `updater.onUpdateReady` offer "Khởi động lại để cập nhật": confirmed, only while nothing runs
  (`deps.restartToUpdate` re-checks `busyList`, so the quit confirmation never shows); `remote-update.json` lets the
  restarted app report the result.
- Web calls use Electron's `net.fetch` (Windows proxy / VPN). `VIDCC_TELEGRAM_API` / `VIDCC_SLACK_API` override the APIs
  for testing.

## Self-update (0.4, `updater.ts`)

electron-updater with the generic provider (the repo is private: no GitHub Releases). CI bakes
`vars.VIDCC_UPDATE_URL` into `app-update.yml` and, on a `v*` tag matching `package.json`, uploads installer + blockmap
then `latest.yml` (S3-compatible). Downloads by itself; installs only on a quit (`autoInstallOnAppQuit`) or "Khởi động
lại để cập nhật" (`requestQuit(win, true)`: same confirm and stop as a quit), never mid-run. `VIDCC_UPDATE_URL` at run
time overrides the feed. Server setup and releasing: `docs/UPDATES.md`.

## Rendering

- Cache is content-based (size + head/tail sha1), so moving a project doesn't re-render. Segments are named by their
  hash (`seg_<hash>.mp4`), shot ids are start times, the hash takes only what makes pixels (`PIXEL_KEYS`), and
  re-planning keeps unchanged shots' pictures: a local change re-renders locally.
- The narration's length (= the video's) is measured by decoding it (`audio_duration`), never from a header: VBR MP3s
  without a Xing header and joined MP3s make ffmpeg and ffprobe guess from the bitrate.
- Fonts ship in `toolkit/fonts` (`scripts/fonts.mjs`, SIL OFL): Noto Serif/Sans JP Bold, Be Vietnam Pro ExtraBold,
  Noto Serif Bold. The channel's pair (`use_project_fonts`) draws both its thumbnails and its video (subtitles: sans;
  chapter cards, name tags: serif). `VIDCC_FONT_SERIF` / `VIDCC_FONT_SANS` override them.
- Sharpening (`enhance.py`): Real-ESRGAN `realesr-general-x4v3` (BSD-3, `toolkit/models/`) converted to ONNX by
  `scripts/convert_realesrgan.py`, run through OpenCV: no PyTorch, no GPU. Softness is measured from real detail (edge
  width), not pixel count. Sharpening only: no colourising, no face model.
- Project files reach the renderer through `vidcc://p/<projectId>/<path>` (Range-capable).

## Toolkit runtime

- The toolkit runs only with the app's venv (`toolkitPython()`), never the Python from Settings (that one only builds
  the venv and runs the stdlib-only hooks). Without the venv, toolkit jobs fail with `TOOLKIT_MISSING` and the agent
  does not start: what it was sent waits in `.vidcc/toolkit_wait.json` until "Cài bộ công cụ" succeeds.
- On Windows the agent also waits there for Git Bash (`gitBashProblem` in `env.ts`: Settings path, usual folders, the
  Git for Windows registry key, `git.exe` on PATH; never WSL's bash); "Kiểm tra lại" or saving the path releases it.
- Paths passed to the agent and toolkit are forward-slash (Git Bash on Windows).
- Network: every toolkit request names itself with `user_agent()` (`vidcc/common.py`: app, contact URL
  `HTTP_CONTACT` or `VIDCC_HTTP_CONTACT`, purpose); Wikimedia throttles clients without contact information.
  `fetch_assets.py` drops a host that refuses (Cloudflare 403, Retry-After > 60 s, 4 × 429, 5 × 403) for the run,
  leaves that source's queries out of `done_queries`, prints `SOURCE BLOCKED` and keeps research `running`.
  Commons download URLs and licences come from the API (`imageinfo`, 50 files a call).

Commands (each standalone, run with the venv's Python):

```bash
python toolkit/ingest.py <project> [cues|find "…"]  # check inputs, work/script.txt; compact cues; cue of a phrase
python toolkit/fetch_assets.py <project>            # fetch by work/research/queries.json (LoC, Commons, Openverse)
python toolkit/contact_sheet.py <project>           # numbered sheets to vet assets
python toolkit/assets.py <project> reject '#12' --reason "modern photo"
python toolkit/clips.py <project> contact <film_id> # preview a film; cut: clips from work/clips/specs.json
python toolkit/maps.py <project>                    # maps from work/gen/maps.json
python toolkit/enhance.py <project> scan|run|status # find soft pictures, fetch originals / AI-sharpen
python toolkit/plan.py <project>                    # shot list
python toolkit/review_shots.py <project> sheets|flag|ok|candidates|swap|status   # sheets / ok --rest: --from --to
python toolkit/render.py <project> [--still 12.5]   # render changed segments / one frame; --check: stale segments
python toolkit/music.py <project> [--mood somber]   # generated score (or the library track); --status / --if-stale
python toolkit/musiclib.py <project> list|pick|check|report   # the channel's music clips, one per chapter
python toolkit/musiclib.py --analyze <file>...          # the app's library: length, loudness, suggested group
python toolkit/sfx.py <project> sounds|add|check|search|get|credits   # --sample <name> <out.wav>: one sound alone
python toolkit/mix.py <project> [--preview 0 60]    # music + sfx under the voice, -14 LUFS
python toolkit/assemble.py <project> [--light]      # render stale segments, join, verify, music + mix; --light: 720p copy
python toolkit/title.py <project> rules|set|pick|check
python toolkit/state.py <project> stage render running --progress 0.4
python toolkit/channel.py <assistant dir> show|set|keep|preview|check
```

## Testing without Windows

Agent machinery: `npm run test:agent` (`scripts/agent-replay/`) loads `src/main/agent.ts` in plain Node (rolldown
transpiles, `electron` is a stub) against a fake Claude Code that replays scripted stream-json turns: a full turn,
subagent, rate-limit and retry events, the plan's limit and "Tiếp tục ngay", a lost session, compaction at a stage
boundary, a CLI that dies before taking a message, an older CLI, resuming after the app closed. It compares the feed,
usage.json, agent_run.json, session.json, limits.json, the CLI's arguments and stdin and the UI pushes with
`expected.json`; the same for Codex projects against a fake `codex app-server` (`fake-codex.mjs`, `run-codex.mjs`,
`expected-codex.json`). `--update` only for an intended change. Run it after any change to `agent.ts`, `backend.ts`, a
driver or `usage.ts`. `npm run test:guard` runs guard.py on Claude- and Codex-shaped tool calls (Linux and Windows
paths) that must be blocked or let through.

Build a 5-minute fixture project and run the toolkit chain; drive the UI with Playwright
`_electron.launch({ args: ['.', '--no-sandbox'] })` under `xvfb-run` (launch with `'.'`, or userData lands in
`~/.config/Electron`). Agent smoke test: one stream-json line into `claude -p … --model haiku`. Thumbnails:
`skills/yt-thumbnail/tests/golden.py` with the venv.
