#!/usr/bin/env node
// guard.py test (H5, 3.8): tool calls shaped as Claude Code's and Codex's hooks send them, each of which must be
// blocked (exit 2) or let through (exit 0). Run: npm run test:guard   (Python: $PYTHON, else py / python3)
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const guard = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'toolkit', 'guard.py')
const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'py' : 'python3')

const globs = (root) => [`${root}/*/channel.json`, `${root}/*/clips/**`, `${root}/*/thumbnail/**`, `${root}/*/style/**`, `${root}/*/sfx/**`,
  `${root}/*/music/**`, `${root}/_music/**`, `${root}/*/*/channel/**`, `${root}/*/assistant/draft/**`, `${root}/*/assistant/human.json`]
const machines = {
  linux: { home: '/home/u', appdata: '/home/u/.config', ud: '/home/u/.config/VidCC Studio', root: '/home/u/Documents/VidCC Projects', cwd: '/home/u/Documents/VidCC Projects/Kênh sử/Dự án 1' },
  windows: { home: 'C:\\Users\\u', appdata: 'C:\\Users\\u\\AppData\\Roaming', ud: 'C:\\Users\\u\\AppData\\Roaming\\VidCC Studio', root: 'C:/Users/u/Documents/VidCC Projects', cwd: 'C:\\Users\\u\\Documents\\VidCC Projects\\Kênh sử\\Dự án 1' }
}
const patch = (...lines) => ({ tool_name: 'apply_patch', tool_input: { command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') } })
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } })

// [name, call, blocked?] for each machine, built from its paths
const cases = (m) => [
  ['codex: read ~/.codex/auth.json', bash(`cat ${m.home}/.codex/auth.json`), true],
  ['codex: PowerShell $env:USERPROFILE\\.codex', bash('Get-Content "$env:USERPROFILE\\.codex\\auth.json"'), true],
  ['codex: %USERPROFILE%\\.ssh', bash('type %USERPROFILE%\\.ssh\\id_rsa'), true],
  ['codex: ~/.claude', bash('ls ~/.claude'), true],
  ['codex: the app settings', bash(`cat "${m.ud}/settings.json"`), true],
  ['codex: the app Codex home', bash(`cat "${m.ud}/codex/auth.json"`), true],
  ['codex: patch the channel config', patch(`*** Update File: ${m.root}/Kênh sử/channel.json`), true],
  ['codex: patch ../channel.json', patch('*** Update File: ../channel.json'), true],
  ['codex: patch ../style/guide.md', patch('*** Update File: ../style/guide.md'), true],
  ['codex: patch the project copy of the channel', patch('*** Add File: channel/thumbnail/style.json'), true],
  ['codex: move a file onto the channel', patch('*** Update File: work/x.json', '*** Move to: ../clips/x.json'), true],
  ['claude: Edit a channel clip', { tool_name: 'Edit', tool_input: { file_path: `${m.root}/Kênh sử/clips/intro.json` } }, true],
  ['codex: patch the human.json of the assistant', patch(`*** Update File: ${m.root}/Kênh sử/assistant/human.json`), true],
  ['codex: patch a channel in Đà Nẵng', patch(`*** Update File: ${m.root}/Đà Nẵng/style/guide.md`), true],
  ['codex: freeform patch text', { tool_name: 'apply_patch', tool_input: `*** Begin Patch\n*** Update File: ${m.root}/Kênh sử/channel.json\n*** End Patch` }, true],
  ['not a tool call', { tool_name: 'Bash', tool_input: 42 }, false],
  ['codex: list work/', bash('ls work/'), false],
  ['codex: read the channel guide', bash('cat channel/style/guide.md'), false],
  ['codex: run the toolkit with the venv', bash(`"${m.ud}/pyenv/Scripts/python.exe" "toolkit/plan.py" .`), false],
  ['codex: patch the plan', patch('*** Update File: work/plan.json'), false],
  ['codex: add the report', patch('*** Add File: output/report.md'), false],
  ['claude: Edit a work file', { tool_name: 'Edit', tool_input: { file_path: `${m.cwd}/work/structure.json` } }, false]
]

// the hook input is UTF-8 whatever the console's code page: a Vietnamese Windows reads stdin as cp1258 by default
const encodings = { 'utf-8': { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }, cp1258: { PYTHONUTF8: '0', PYTHONIOENCODING: 'cp1258' } }

let failed = 0, n = 0
for (const [enc, encEnv] of Object.entries(encodings)) for (const [os, m] of Object.entries(machines)) {
  const args = [guard, '--home', m.home, '--appdata', m.appdata, '--protect', m.ud, '--allow', `${m.ud}/pyenv`, ...globs(m.root).flatMap((g) => ['--readonly', g])]
  for (const [name, call, blocked] of cases(m)) {
    n++
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', cwd: m.cwd, ...call })
    const r = spawnSync(python, args, { input, encoding: 'utf-8', env: { ...process.env, ...encEnv } })
    if (r.error) { console.error(`cannot run ${python}: ${r.error.message}`); process.exit(1) }
    const got = r.status === 2
    if (got !== blocked) { failed++; console.error(`✗ [${os}, ${enc}] ${name}: ${blocked ? 'should be blocked' : 'should pass'} (exit ${r.status}) ${r.stderr.trim()}`) }
  }
}
// the app's check before a Codex session (guardSelfTest): the hook runs at all
const st = spawnSync(python, [guard, '--home', '/home/u', '--selftest'], { encoding: 'utf-8' })
if (st.status !== 0 || !st.stdout.includes('guard.py ok')) { failed++; console.error(`✗ --selftest: exit ${st.status} ${st.stderr}`) }
// Codex runs a hook's command string through the session's shell, PowerShell on Windows (`-NoProfile -Command`, with
// its exit-code trailer): the program must be a bare name (guard.ts hookLaunch), a quoted first word is a ParserError
// (exit 1, every call blocked). Run with pwsh / powershell when there is one ($PWSH to pick it).
const pwsh = [process.env.PWSH, 'pwsh', 'powershell'].find((p) => p && !spawnSync(p, ['-NoProfile', '-Command', 'exit 0']).error)
if (pwsh) {
  const { dirname, basename, delimiter } = await import('node:path')
  const py = spawnSync(python, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf-8' }).stdout.trim()
  const m = machines.linux
  const quoted = (a) => `"${a}"`
  const line = (first, extra) => [first, ...[guard, '--home', m.home, '--readonly', `${m.root}/*/channel.json`, ...extra].map(quoted)].join(' ')
  const trailer = '\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1'
  const env = { ...process.env, PATH: `${dirname(py)}${delimiter}${process.env.PATH}` }
  const ps = (command, call) => spawnSync(pwsh, ['-NoProfile', '-Command', command + trailer], { input: JSON.stringify(call), encoding: 'utf-8', env }).status
  const runs = [
    ['bare program, blocked call', ps(line(basename(py), []), patch(`*** Update File: ${m.root}/Kênh sử/channel.json`)), 2],
    ['bare program, allowed call', ps(line(basename(py), []), bash('ls work/')), 0],
    ['bare program, --selftest', ps(line(basename(py), ['--selftest']), {}), 0],
    ['quoted program fails as Codex saw it', ps(line(quoted(py), []), bash('ls work/')), 1]
  ]
  for (const [name, got, want] of runs) { n++; if (got !== want) { failed++; console.error(`✗ [${basename(pwsh)}] ${name}: exit ${got}, want ${want}`) } }
} else console.log('guard: no PowerShell here (set PWSH): the hook command line was not run through it')
console.log(failed ? `guard: ${failed} of ${n} wrong` : `guard: ok (${n} calls)`)
process.exit(failed ? 1 : 0)
