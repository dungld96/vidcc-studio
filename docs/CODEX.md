# Codex as the project's agent (3.8)

What the Codex driver (`src/main/codex.ts`, stage 3) is built on, found in stage 2. Tested with **codex-cli 0.177.4**: its source (tag
`rust-v0.177.4`), the app-server protocol it generates (`codex app-server generate-ts`), and the real `codex
app-server` run against a scripted stand-in for the model (`scripts/codex-probe/probe.mjs`). Items marked
**Windows** are still to be confirmed on a Windows machine with the probe.

## Process and protocol

- `codex app-server`: JSON-RPC over stdio, one JSON object per line. `initialize` (`clientInfo`,
  `capabilities: { experimentalApi: true }`), then the `initialized` notification.
- `thread/start { cwd, model, approvalPolicy: 'never', sandbox: 'workspace-write', developerInstructions, config }`
  → `result.thread.id` (keep it in `session.json` like Claude's session id). `config` takes any config.toml key
  (dotted or nested) for this thread only.
- `turn/start { threadId, input: [{ type: 'text', text, text_elements: [] }] }`; a message during a turn:
  `turn/steer`; interrupt: `turn/interrupt`; compaction: `thread/compact/start { threadId }`.
- `thread/resume { threadId, model, cwd, approvalPolicy, sandbox, developerInstructions, config }` after a restart.
  Pass `model` again: without it the thread resumes on the default model. An unknown thread answers error `-32600`
  "no rollout found for thread id …": the driver's `resumeLost`.
- The server may send requests (approvals); with `approvalPolicy: 'never'` none came. Answer any with a decline.

## Events → AgentEvent

| Codex notification | AgentEvent |
| --- | --- |
| `turn/started` | `turnStarted` |
| `item/completed` `agentMessage` (`text`) | `text` |
| `item/started` `commandExecution` (`command`) / `fileChange` | `toolUse` |
| `item/completed` `commandExecution` (`aggregatedOutput`, `exitCode`, `status`) | `toolResult` |
| `item/*` `collabAgentToolCall`, `subAgentActivity` | subagent activity (`subagentDone` when it ends) |
| `item/completed` `contextCompaction` | `compacted` |
| `thread/tokenUsage/updated` (`last`: the latest model call, `total`: the thread so far, `modelContextWindow`) | `modelCall` (ctx = `last.inputTokens`); the turn's use = sum of `last` during the turn |
| `account/rateLimits/updated` (`primary`/`secondary`: `usedPercent`, `windowDurationMins`, `resetsAt`; `rateLimitReachedType`) | `rateLimit` (ChatGPT plan windows, kept in `limits-codex.json`) |
| `turn/completed` (`turn.status`: completed, interrupted, failed; `turn.error.codexErrorInfo`) | `turnEnded`; `usageLimitExceeded` / `rateLimitExceeded` = `limited` |

A compaction started with `thread/compact/start` ends with its own `turn/completed`, like Claude's `/compact`.

## Instructions

- `developerInstructions` reaches the model (verified): the playbook goes there, no file in the project.
- `AGENTS.md` in `CODEX_HOME` and in the project folder are loaded as well. `config.project_doc_max_bytes = 0`
  stops the project's (verified); the app never writes one in its own `CODEX_HOME`. `thread/start`'s
  `result.instructionSources` lists what was loaded: warn when it is not empty.

## Hooks (guard.py, notes.py)

- Hooks go in the thread's `config.hooks` (same events as Claude Code: `PreToolUse`, `PostToolUse`,
  `UserPromptSubmit`, …) with `config.bypass_hook_trust = true`: hooks that are not "trusted" (by hash, a human's
  review) do not run otherwise. Codex then warns "dangerously-bypass-hook-trust": only the app's hooks are there.
- Hook input has Claude Code's shape (`session_id`, `cwd`, `hook_event_name`, `tool_name`, `tool_input`, `agent_id`
  for a subagent's calls): **`notes.py` works unchanged** (verified: the app note reached the model), and
  **`guard.py` blocks** (verified: exit 2, its message reached the model, the secret did not).
- Codex's tools: the shell is `tool_name: "Bash"`, `tool_input.command`; edits are `apply_patch` with the patch in
  `tool_input.command` (matcher aliases `Write`, `Edit`); subagents `spawn_agent` (alias `Agent`). There is no
  Read/Grep tool: reading files goes through the shell, which guard.py already checks.
- A hook is a command **string**, run through the session's shell: on Windows **PowerShell**
  (`powershell -NoProfile -Command "<command>\nif ($?) { exit 0 } …"`) in current Codex, `cmd.exe /C "…"` in 0.177.4;
  `sh -c` elsewhere. PowerShell reads a line starting with a quoted string as an expression, so
  `"C:\…\python.exe" "guard.py" …` is a ParserError: exit 1 before Python starts, every tool call blocked (seen on
  Windows with 1.5.0/1.5.1). The app writes the program as a bare name (`python.exe`, `py`) and puts its folder first on
  the app-server's PATH (`hookLaunch` / `codexHookEnv` in `guard.ts`); the arguments stay double-quoted, which both
  shells read (a `$` in a path would still expand in PowerShell). So the agent's own `python` is the venv's too.
  `npm run test:guard` runs that command line through PowerShell when there is one (`PWSH=…`).
  `commandWindows` overrides it on Windows. Failure policy defaults to continue: guard.py needs `onFailure: 'block'`.
- Only exit 2 carries the hook's stderr to the model and the feed; for any other code Codex says just "hook exited
  with code N" (and, with `onFailure: 'block'`, blocks the call). So guard.py turns its own errors into exit 2 with
  the traceback, and before each session the app runs the guard command the way Codex does, with `--selftest`
  (`codexGuardProblem` in `guard.ts`, through PowerShell and cmd.exe on Windows), to show why it cannot start.
- The hook input is UTF-8; Python on Windows reads stdin with the console's code page (cp1252/cp1258), so guard.py
  reads the bytes and decodes them itself. `tool_input` is any JSON value (an MCP tool's arguments), not always an
  object.

## Sandbox, environment, shell

- **Windows needs Codex's Windows sandbox on.** With it off (`windows.sandbox` unset, the default), Codex treats
  workspace-write as a policy it cannot enforce and, with `approvalPolicy: 'never'`, refuses every command:
  `` `<command>` rejected: blocked by policy `` (`exec_policy.rs`, seen on Windows after 1.5.2). The thread's config
  sets `windows.sandbox = 'unelevated'` (restricted token: no admin, no `windowsSandbox/setupStart`, readiness
  `ready`); `elevated` needs a one-time admin setup. The driver says once in the feed when a command comes back
  "blocked by policy". **Windows**: confirm the unelevated sandbox writes the project, reads the venv and ffmpeg,
  and reaches the network.

- `sandbox: 'workspace-write'` + `config.sandbox_workspace_write.network_access = true` (the toolkit downloads).
  The thread reports `workspaceWrite` with the project as its root and the temp folder writable. **Windows**:
  whether writes outside the project are refused (the test container has no sandbox), and which
  `windows.sandbox` mode (`elevated`, `unelevated`) works without a prompt.
- Every variable of the app-server's environment reached commands, `VIDCC_*` included, and so did a name with
  `KEY` in it (the default exclusions did not apply): give the agent only what it needs
  (`shell_environment_policy`) or keep secrets out of the app-server's environment.
- **The shell on Windows is always PowerShell** (`CODEX_POWERSHELL_PATH` only picks which one); Git Bash cannot be
  chosen. The playbook's Bash lines (`"$VIDCC_PY" "$VIDCC_TOOLKIT/plan.py" .`) need a PowerShell form
  (`& $env:VIDCC_PY "$env:VIDCC_TOOLKIT/plan.py" .`) or a `vidcc <script> …` launcher on PATH that both shells run
  the same way. **Windows**: whether calling Git Bash from PowerShell is a usable fallback.

## Login and CODEX_HOME

- The app runs Codex with its own `CODEX_HOME` (under userData, not under the temp folder, which Codex refuses for
  its helper binaries): the user's own `~/.codex` config, hooks, AGENTS.md and skills stay out.
- Credentials are stored per `CODEX_HOME`, so the user signs in once for the app: `account/login/start
  { type: 'chatgpt' }` → `authUrl` to open in the browser (or `chatgptDeviceCode` → `verificationUrl` + `userCode`),
  then `account/login/completed`. No API key. userData is already protected by guard.py; add `.codex` to
  `HOME_SECRETS` (guard.py, guard.ts) for the user's own login.

## Skills and subagents

- Skills: `.agents/skills/<name>/SKILL.md` in the project, or `skills/extraRoots/set` to point at the app's
  `skills/` without copying. Same SKILL.md format.
- Subagents: `<CODEX_HOME>/agents/<name>.toml` with `name`, `description`, `model`, `model_reasoning_effort`,
  `developer_instructions`; started with `spawn_agent` (feature `multi_agent`, on by default). Generate it from
  `playbook/agents/vidcc-reviewer.md`. Not run yet.

## The probe

`node scripts/codex-probe/probe.mjs` on the machine to check (needs `codex` on PATH and, for the toolkit checks, an
installed VidCC Studio; `--codex`, `--python`, `--toolkit`, `--ffmpeg` override what it finds). It needs no login
and uses no plan: the model is a local script. It prints one line per check and writes `report.json` in its own
temp folder, which holds no file of the user's.
