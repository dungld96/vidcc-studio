// Keeps the production agent away from credentials (H5). The agent runs with unrestricted Bash
// and reads web pages, so a prompt injection could ask it to read the app's settings, the
// Google token or ~/.claude. Two layers, both passed with --settings:
//  - Claude Code's own deny rules for Read/Edit (they also cover Grep/Glob/Write);
//  - toolkit/guard.py as a PreToolUse hook on Bash and the file tools (best-effort text check:
//    Bash cannot be fenced by path rules).
// Neither is a sandbox; the README says so. The agent never needs any of these files.
import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pythonCommand, toolkitDir, toolkitPython, toolkitReady, venvDir } from './env'
import { getSettings } from './settings'

const HOME_SECRETS = ['.claude', '.claude.json', '.ssh', '.aws', '.gnupg', '.config/gcloud', '.netrc', '.git-credentials', '.docker/config.json', '.kube']

/** Claude Code permission path form: C:\Users\x -> //c/Users/x, /home/x -> //home/x. */
function rulePath(p: string): string {
  const s = p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`)
  return '/' + s.replace(/^\/+/, '/')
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
  const root = rulePath(getSettings().projectsRoot)
  deny.push(`Edit(${root}/*/channel.json)`, `Edit(${root}/*/clips/**)`, `Edit(${root}/*/thumbnail/**)`, `Edit(${root}/*/style/**)`, `Edit(${root}/*/sfx/**)`, `Edit(${root}/*/music/**)`, `Edit(${root}/_music/**)`,
    `Edit(${root}/*/*/channel/**)`,   // and the project's copy of the channel's thumbnail profile
    // the channel assistant changes its draft only through channel.py (sources, the human's fields); human.json is the app's
    `Edit(${root}/*/assistant/draft/**)`, `Edit(${root}/*/assistant/human.json)`)
  const settings = {
    permissions: { deny },
    hooks: {
      PreToolUse: [{
        matcher: 'Bash|Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep',
        hooks: [{
          type: 'command',
          // exec form (command + args): no shell, so paths with spaces need no quoting
          command: '',
          args: [join(toolkitDir(), 'guard.py'), '--home', home, '--appdata', app.getPath('appData'),
            '--protect', userData, '--allow', venvDir()],
          timeout: 10
        }]
      }]
    }
  }
  // guard.py / notes.py need only the standard library: the Python from Settings will do before the venv exists
  const [py, pre] = toolkitReady() ? [toolkitPython(), [] as string[]] : pythonCommand(getSettings().pythonPath)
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
