// Keeps the production agent away from credentials (H5). The agent runs with unrestricted Bash
// and reads web pages, so a prompt injection could ask it to read the app's settings, the
// Google token or ~/.claude. Two layers for Claude Code, both passed with --settings:
//  - Claude Code's own deny rules for Read/Edit (they also cover Grep/Glob/Write);
//  - toolkit/guard.py as a PreToolUse hook on Bash and the file tools (best-effort text check:
//    Bash cannot be fenced by path rules).
// Codex (3.8) has no deny rules: guard.py is its PreToolUse hook (codexHooks, in the thread's config),
// with the channel's files passed as --readonly, and its sandbox limits where commands write.
// Neither is a sandbox; the README says so. The agent never needs any of these files.
import { app } from 'electron'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { pythonCommand, toolkitDir, toolkitPython, toolkitReady, venvDir } from './env'
import { getSettings } from './settings'

const HOME_SECRETS = ['.claude', '.claude.json', '.codex', '.ssh', '.aws', '.gnupg', '.config/gcloud', '.netrc', '.git-credentials', '.docker/config.json', '.kube']

/** Claude Code permission path form: C:\Users\x -> //c/Users/x, /home/x -> //home/x. */
function rulePath(p: string): string {
  const s = p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`)
  return '/' + s.replace(/^\/+/, '/')
}

/** Files the agent may read but never edit, as globs under the projects root (`root` in the agent's path form). */
function readonlyGlobs(root: string): string[] {
  return [`${root}/*/channel.json`, `${root}/*/clips/**`, `${root}/*/thumbnail/**`, `${root}/*/style/**`, `${root}/*/sfx/**`, `${root}/*/music/**`, `${root}/_music/**`,
    `${root}/*/*/channel/**`,   // and the project's copy of the channel's thumbnail profile
    // the channel assistant changes its draft only through channel.py (sources, the human's fields); human.json is the app's
    `${root}/*/assistant/draft/**`, `${root}/*/assistant/human.json`]
}

/** guard.py's arguments, the same for both agents. */
function guardArgs(): string[] {
  return [join(toolkitDir(), 'guard.py'), '--home', homedir(), '--appdata', app.getPath('appData'), '--protect', app.getPath('userData'), '--allow', venvDir()]
}

/** The Python that runs the hooks: they need only the standard library, so the one from Settings will do before the venv exists. */
function hookPython(): [string, string[]] {
  return toolkitReady() ? [toolkitPython(), []] : pythonCommand(getSettings().pythonPath)
}

/** How a hook command starts on Windows. Codex runs the command string through the session's shell: PowerShell
 * (`-NoProfile -Command`) in current versions, cmd.exe (`/C "…"`) in older ones. PowerShell reads a line that starts
 * with a quoted string as an expression: `"C:\…\python.exe" "guard.py"` is a ParserError (exit 1, which Codex shows
 * as "hook exited with code 1" and, with onFailure block, blocks every call). So the program is a bare name, with its
 * folder put first on the PATH Codex runs with (codexHookEnv); the arguments stay quoted, which both shells read. */
function hookLaunch(): { program: string; pre: string[]; dir: string | null } {
  const [py, pre] = hookPython()
  if (process.platform === 'win32' && /[\\/]/.test(py)) return { program: basename(py), pre, dir: dirname(py) }
  return { program: py, pre, dir: null }
}

const hookQuote = (a: string) => (process.platform === 'win32' ? `"${a}"` : `'${a.replace(/'/g, `'\\''`)}'`)
const hookCmd = (...args: string[]) => {
  const { program, pre } = hookLaunch()
  // on Windows the program is always bare (a launcher like `py` too); elsewhere quoted as the rest
  return [process.platform === 'win32' ? program : hookQuote(program), ...[...pre, ...args].map(hookQuote)].join(' ')
}
const codexGuardArgs = () => [...guardArgs(), ...readonlyGlobs(getSettings().projectsRoot.replace(/\\/g, '/')).flatMap((g) => ['--readonly', g])]

/** The PATH Codex must run with for codexHooks' commands (the hook Python's folder first), given the environment it
 * starts from; {} when nothing changes. On Windows the key keeps the spelling it has there (Path). */
export function codexHookEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { dir } = hookLaunch()
  if (!dir) return {}
  const key = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') ?? 'Path'
  return { [key]: `${dir}${delimiter}${base[key] ?? ''}` }
}

/** Codex's hooks (3.8), for the thread's config: command strings run by the session's shell (see hookLaunch).
 * guard.py blocks: a failure to run it blocks too (Codex's default is to go on). */
export function codexHooks(): Record<string, unknown> {
  const guard = hookCmd(...codexGuardArgs())
  const notes = { type: 'command', command: hookCmd(join(toolkitDir(), 'notes.py')), timeout: 10 }
  return {
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: guard, timeout: 10, onFailure: 'block' }] }],
    UserPromptSubmit: [{ hooks: [notes] }],
    PostToolUse: [{ matcher: '*', hooks: [notes] }]
  }
}

/** The shells Codex may run a hook with, as it does: [label, program, args]. On Windows both, since the version
 * decides (PowerShell now, cmd.exe before); PowerShell's -Command gets Codex's trailer that keeps the exit code. */
function hookShells(command: string): [string, string, string[], boolean][] {
  if (process.platform !== 'win32') return [['sh', process.env.SHELL || '/bin/sh', ['-c', command], false]]
  const ps = `${command}\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1`
  return [
    ['PowerShell', 'powershell.exe', ['-NoProfile', '-Command', ps], false],
    ['cmd.exe', process.env.ComSpec || 'cmd.exe', ['/C', `"${command}"`], true]
  ]
}

let guardChecked = ''
/** Run Codex's guard hook the way Codex does, with --selftest, before a session: when it cannot run, Codex blocks every
 * tool call with only "hook exited with code 1" (it drops the hook's output), so the human gets the real error here.
 * Null when the hook runs (remembered for the same command until the app restarts). */
export function codexGuardProblem(): string | null {
  const command = hookCmd(...codexGuardArgs(), '--selftest')
  if (guardChecked === command) return null
  const env = { ...process.env, ...codexHookEnv(process.env) }
  for (const [label, program, args, verbatim] of hookShells(command)) {
    const r = spawnSync(program, args, { env, windowsVerbatimArguments: verbatim, windowsHide: true, encoding: 'utf-8', timeout: 30000, input: '' })
    if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT' && label === 'PowerShell') continue   // no Windows PowerShell: Codex cannot use it either
    if (r.status === 0 && r.stdout.includes('guard.py ok')) continue
    const out = `${r.error?.message ?? ''} ${r.stderr ?? ''} ${r.stdout ?? ''}`.replace(/\s+/g, ' ').trim().slice(0, 400)
    return `Hook bảo vệ (guard.py) của Codex không chạy được qua ${label} trên máy này (mã thoát ${r.status ?? 'không có'}${out ? `: ${out}` : ''}), ` +
      'nên Codex sẽ chặn mọi lệnh của agent. Kiểm tra bộ công cụ Python trong Cài đặt (“Cài bộ công cụ”), rồi khởi động lại agent; nếu vẫn lỗi, gửi Gói lỗi.'
  }
  guardChecked = command
  return null
}

export function agentSettingsFile(): string {
  const userData = app.getPath('userData')
  const home = homedir()
  const deny: string[] = []
  for (const dir of [userData, ...HOME_SECRETS.map((s) => join(home, s))]) {
    for (const tool of ['Read', 'Edit']) {
      deny.push(`${tool}(${rulePath(dir)})`, `${tool}(${rulePath(dir)}/**)`)
    }
  }
  // 3.5: the agent works inside its project; the channel's own files (one level up) are the human's
  deny.push(...readonlyGlobs(rulePath(getSettings().projectsRoot)).map((g) => `Edit(${g})`))
  const settings = {
    permissions: { deny },
    hooks: {
      PreToolUse: [{
        matcher: 'Bash|Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep',
        hooks: [{
          type: 'command',
          // exec form (command + args): no shell, so paths with spaces need no quoting
          command: '',
          args: guardArgs(),
          timeout: 10
        }]
      }]
    }
  }
  // guard.py / notes.py need only the standard library: the Python from Settings will do before the venv exists
  const [py, pre] = hookPython()
  settings.hooks.PreToolUse[0].hooks[0].command = py
  settings.hooks.PreToolUse[0].hooks[0].args.unshift(...pre)
  // H9: what the human did in the app reaches the agent as context of the turn in progress
  // (next prompt or next tool result), never as an extra turn. See toolkit/notes.py.
  const notes = { type: 'command', command: py, args: [...pre, join(toolkitDir(), 'notes.py')], timeout: 10 }
  Object.assign(settings.hooks, {
    UserPromptSubmit: [{ hooks: [notes] }],
    PostToolUse: [{ matcher: '*', hooks: [notes] }]
  })
  const file = join(userData, 'agent-settings.json')
  writeFileSync(file, JSON.stringify(settings, null, 1), 'utf-8')
  return file
}
