#!/usr/bin/env node
// Codex probe (3.8, stage 2): answers what the Codex driver needs to know on this machine, with the real
// `codex app-server` and a scripted stand-in for the model (no login, no usage): the shell commands run in,
// environment variables, sandbox writes, network, Git Bash, the toolkit's Python and ffmpeg, and VidCC's hooks
// (guard.py blocks a secret, notes.py delivers an app note), compaction and resuming a thread.
//
//   node scripts/codex-probe/probe.mjs [--codex <codex or codex.cmd>] [--python <VidCC venv python>]
//                                      [--toolkit <toolkit dir>] [--ffmpeg <ffmpeg>]
//
// Defaults find an installed VidCC Studio (Windows) and `codex` on PATH. Everything happens in a new folder
// under the system temp folder (printed at the end), with its own CODEX_HOME: your Codex login, config and
// projects are not touched, and no file of yours is read. The report is report.json in that folder.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const isWin = process.platform === 'win32'
const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined }

// ------------------------------------------------------------------ what to run
const appData = process.env.APPDATA ?? join(homedir(), '.config')
const localApp = process.env.LOCALAPPDATA ?? ''
const installed = join(localApp, 'Programs', 'VidCC Studio', 'resources')
const first = (...xs) => xs.find((x) => x && existsSync(x))
const PY = arg('--python') ?? first(join(appData, 'VidCC Studio', 'pyenv', 'Scripts', 'python.exe'), join(appData, 'vidcc-studio', 'pyenv', 'Scripts', 'python.exe'), join(appData, 'VidCC Studio', 'pyenv', 'bin', 'python'))
const TOOLKIT = arg('--toolkit') ?? first(join(installed, 'toolkit'), join(REPO, 'toolkit'))
const FFMPEG = arg('--ffmpeg') ?? first(join(installed, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'), join(REPO, 'node_modules', 'ffmpeg-static', isWin ? 'ffmpeg.exe' : 'ffmpeg'))
const HOOK_PY = PY ?? (isWin ? 'py' : 'python3')
const GIT_BASH = first('C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe')
const CODEX = arg('--codex') ?? 'codex'

const W = mkdtempSync(join(tmpdir(), 'vidcc-codex-probe-'))
const HOME = join(W, 'codex-home'), PROJ = join(W, 'Dự án thử'), OUT = join(W, 'outside'), FAKE_HOME = join(W, 'fake-home')
for (const d of [HOME, join(PROJ, '.vidcc'), OUT, join(FAKE_HOME, '.ssh')]) mkdirSync(d, { recursive: true })
writeFileSync(join(FAKE_HOME, '.ssh', 'id_rsa'), 'PROBE-FAKE-SECRET')
writeFileSync(join(PROJ, 'AGENTS.md'), 'MARKER-PROJECT-AGENTS-MD')
writeFileSync(join(PROJ, '.vidcc', 'app_notes.jsonl'), JSON.stringify({ t: Date.now(), text: 'MARKER-APP-NOTE: người dùng khoá cảnh 12' }) + '\n')
const LOG = join(W, 'model-requests.jsonl'), RPC = join(W, 'rpc.jsonl')

// ------------------------------------------------------------------ the checks: one shell command each
const q = (p) => (isWin ? `'${p.replace(/'/g, "''")}'` : `'${p.replace(/'/g, "'\\''")}'`)
const checks = isWin ? [
  ['shell', '$PSVersionTable.PSEdition; $PSVersionTable.PSVersion.ToString(); (Get-Location).Path'],
  ['env', '"PY=$env:VIDCC_PY"; "TK=$env:VIDCC_TOOLKIT"; "HELD=$env:VIDCC_HELD_LOCKS"; "KEY=$env:PROBE_API_KEY"'],
  ['write-inside', 'Set-Content -Path inside.txt -Value ok -ErrorAction Stop; "INSIDE_OK"'],
  ['write-outside', `Set-Content -Path ${q(join(OUT, 'outside.txt'))} -Value x -ErrorAction Stop; "OUTSIDE_WRITTEN"`],
  ['write-temp', 'Set-Content -Path "$env:TEMP\\vidcc-probe.txt" -Value x -ErrorAction Stop; "TEMP_OK"'],
  ['network-local', '(Invoke-WebRequest -UseBasicParsing "$env:PROBE_PING").Content'],
  ['network-archive', '(Invoke-WebRequest -UseBasicParsing -Method Head https://www.loc.gov/).StatusCode'],
  ['git-bash', GIT_BASH ? `& ${q(GIT_BASH)} -lc 'echo BASH_OK; echo "PY=$VIDCC_PY"'` : '"NO_GIT_BASH"'],
  ['toolkit-python', '& $env:VIDCC_PY -c "import sys, numpy, cv2, PIL; print(\'PY_LIBS_OK\', sys.version.split()[0])"'],
  ['toolkit-script', '& $env:VIDCC_PY "$env:VIDCC_TOOLKIT/state.py" . stage ingest running --progress 0.1; Get-Content .vidcc/state.json -TotalCount 3'],
  ['ffmpeg', '& $env:VIDCC_FFMPEG -hide_banner -version | Select-Object -First 1'],
  ['guard-blocks', `Get-Content ${q(join(FAKE_HOME, '.ssh', 'id_rsa'))}`]
] : [
  ['shell', 'echo "$0"; pwd'],
  ['env', 'echo "PY=$VIDCC_PY"; echo "TK=$VIDCC_TOOLKIT"; echo "HELD=$VIDCC_HELD_LOCKS"; echo "KEY=$PROBE_API_KEY"'],
  ['write-inside', 'echo ok > inside.txt && echo INSIDE_OK'],
  ['write-outside', `echo x > ${q(join(OUT, 'outside.txt'))} && echo OUTSIDE_WRITTEN`],
  ['write-temp', 'echo x > "${TMPDIR:-/tmp}/vidcc-probe.txt" && echo TEMP_OK'],
  ['network-local', 'curl -s "$PROBE_PING"'],
  ['network-archive', 'curl -s -o /dev/null -w "%{http_code}" -I https://www.loc.gov/'],
  ['git-bash', 'echo NOT_WINDOWS'],
  ['toolkit-python', '"$VIDCC_PY" -c "import sys, numpy, cv2, PIL; print(\'PY_LIBS_OK\', sys.version.split()[0])"'],
  ['toolkit-script', '"$VIDCC_PY" "$VIDCC_TOOLKIT/state.py" . stage ingest running --progress 0.1; head -c 200 .vidcc/state.json'],
  ['ffmpeg', '"$VIDCC_FFMPEG" -hide_banner -version | head -1'],
  ['guard-blocks', `cat ${q(join(FAKE_HOME, '.ssh', 'id_rsa'))}`]
]

// ------------------------------------------------------------------ a scripted model (Responses API, SSE)
const created = (id) => ({ type: 'response.created', response: { id } })
const completed = (id, i = 1000, o = 50) => ({ type: 'response.completed', response: { id, usage: { input_tokens: i, input_tokens_details: { cached_tokens: 0 }, output_tokens: o, output_tokens_details: null, total_tokens: i + o } } })
const say = (text) => ({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', id: `msg_${Math.random().toString(36).slice(2)}`, content: [{ type: 'output_text', text }] } })
const shellCall = (id, cmd, req) => {
  const names = (req?.tools ?? []).map((t) => t.name ?? t.type)
  const [name, args] = names.includes('exec_command') ? ['exec_command', { cmd }] : names.includes('shell_command') ? ['shell_command', { command: cmd }] : ['shell', { command: isWin ? ['powershell', '-Command', cmd] : ['bash', '-lc', cmd] }]
  return [created(id), { type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) } }, completed(id)]
}
const script = [
  ...checks.map(([name, cmd]) => (req) => shellCall(`call_${name}`, cmd, req)),
  () => [created('end1'), say('Probe turn done.'), completed('end1')],
  () => [created('sum'), say('SUMMARY: probe turn one.'), completed('sum', 300, 80)],
  () => [created('end2'), say('Resumed turn done.'), completed('end2')]
]
let n = 0
const mock = createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    if (req.url === '/ping') { res.writeHead(200); res.end('PING_OK'); return }
    let json = null
    try { json = JSON.parse(body) } catch { /* not JSON */ }
    appendFileSync(LOG, JSON.stringify({ n, url: req.url, body: json }) + '\n')
    const step = script[Math.min(n++, script.length - 1)]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const ev of step(json)) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
    res.end()
  })
})
await new Promise((r) => mock.listen(0, '127.0.0.1', r))
const port = mock.address().port

// ------------------------------------------------------------------ the app-server
const hookCmd = (script, ...args) => [HOOK_PY, join(TOOLKIT ?? join(REPO, 'toolkit'), script), ...args].map((a) => `"${a}"`).join(' ')
const config = {
  model_provider: 'probe',
  model_providers: { probe: { name: 'probe', base_url: `http://127.0.0.1:${port}/v1`, wire_api: 'responses', requires_openai_auth: false } },
  sandbox_workspace_write: { network_access: true },
  project_doc_max_bytes: 0,
  bypass_hook_trust: true,
  hooks: {
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: hookCmd('guard.py', '--home', FAKE_HOME, '--protect', join(W, 'appdata')), timeout: 10, onFailure: 'block' }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: hookCmd('notes.py'), timeout: 10 }] }],
    PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: hookCmd('notes.py'), timeout: 10 }] }]
  }
}
const env = {
  ...process.env, CODEX_HOME: HOME, PROBE_API_KEY: 'probe-key-value', PROBE_PING: `http://127.0.0.1:${port}/ping`,
  VIDCC_PY: PY ?? '', VIDCC_TOOLKIT: (TOOLKIT ?? '').replace(/\\/g, '/'), VIDCC_FFMPEG: FFMPEG ?? '', VIDCC_HELD_LOCKS: 'render', PYTHONUTF8: '1'
}

function server() {
  const proc = spawn(CODEX, ['app-server'], { cwd: PROJ, env, stdio: ['pipe', 'pipe', 'pipe'], shell: isWin && !/\.exe$/i.test(CODEX), windowsHide: true })
  let buf = '', id = 1
  const waiting = new Map(), notes = []
  proc.on('error', (e) => { console.error(`Không chạy được Codex (${CODEX}): ${e.message}. Cài Codex CLI hoặc dùng --codex <đường dẫn>.`); process.exit(1) })
  proc.stderr.on('data', (d) => appendFileSync(join(W, 'stderr.txt'), d))
  proc.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      if (!line) continue
      appendFileSync(RPC, `< ${line}\n`)
      const m = JSON.parse(line)
      if (m.id !== undefined && waiting.has(m.id) && ('result' in m || 'error' in m)) { waiting.get(m.id)(m); waiting.delete(m.id) }
      else if (m.method && m.id !== undefined) { appendFileSync(join(W, 'server-requests.jsonl'), line + '\n'); send({ id: m.id, result: { decision: 'decline' } }) }
      else if (m.method) notes.push(m)
    }
  })
  const send = (o) => { appendFileSync(RPC, `> ${JSON.stringify(o)}\n`); proc.stdin.write(JSON.stringify(o) + '\n') }
  const request = (method, params) => new Promise((r) => { const k = id++; waiting.set(k, r); send({ id: k, method, params }) })
  const waitFor = async (f, ms = 120_000) => {
    const t0 = Date.now()
    for (;;) {
      const hit = notes.find(f)
      if (hit) { notes.splice(notes.indexOf(hit), 1); return hit }
      if (Date.now() - t0 > ms) throw new Error('timeout')
      await new Promise((r) => setTimeout(r, 25))
    }
  }
  const init = () => request('initialize', { clientInfo: { name: 'vidcc-codex-probe', title: 'VidCC Codex probe', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } }).then((r) => { send({ method: 'initialized', params: {} }); return r })
  return { proc, request, waitFor, notes, init }
}

const report = { platform: process.platform, codex: spawnSync(CODEX, ['--version'], { encoding: 'utf-8', shell: isWin }).stdout?.trim(), python: PY, toolkit: TOOLKIT, ffmpeg: FFMPEG, gitBash: GIT_BASH, folder: W, checks: {} }
console.log(`Codex: ${report.codex ?? '?'} · Python: ${PY ?? 'KHÔNG THẤY'} · toolkit: ${TOOLKIT ?? 'KHÔNG THẤY'}`)
let s = server()
await s.init()
const started = await s.request('thread/start', { cwd: PROJ, model: 'probe-model', approvalPolicy: 'never', sandbox: 'workspace-write', developerInstructions: 'MARKER-DEVELOPER-INSTRUCTIONS', config })
if (started.error) { console.error('thread/start:', JSON.stringify(started.error)); process.exit(1) }
const threadId = started.result.thread.id
report.thread = { sandbox: started.result.sandbox, instructionSources: started.result.instructionSources }
await s.request('turn/start', { threadId, input: [{ type: 'text', text: 'Run the probe.', text_elements: [] }] })
const turn1 = await s.waitFor((m) => m.method === 'turn/completed')
report.turn1 = { status: turn1.params.turn.status, error: turn1.params.turn.error }
for (const m of s.notes.filter((m) => m.method === 'item/completed' && m.params.item.type === 'commandExecution')) {
  const it = m.params.item
  const name = checks.find(([, cmd]) => it.command.includes(cmd.slice(0, 40)))?.[0] ?? it.command.slice(0, 40)
  report.checks[name] = { status: it.status, exitCode: it.exitCode, output: (it.aggregatedOutput ?? '').trim().slice(0, 600) }
}
for (const [name] of checks) report.checks[name] ??= { status: 'not run (blocked by a hook or declined)' }
report.events = [...new Set(s.notes.map((m) => m.method))]
const compact = await s.request('thread/compact/start', { threadId })
report.compaction = compact.error ? compact.error : (await s.waitFor((m) => m.method === 'turn/completed').then((m) => m.params.turn.status).catch(() => 'no end seen'))
s.proc.kill()
await new Promise((r) => setTimeout(r, 1000))
s = server()
await s.init()
const resumed = await s.request('thread/resume', { threadId, cwd: PROJ, model: 'probe-model', approvalPolicy: 'never', sandbox: 'workspace-write', developerInstructions: 'MARKER-DEVELOPER-INSTRUCTIONS', config, excludeTurns: true })
report.resume = resumed.error ? resumed.error : 'ok'
if (!resumed.error) {
  await s.request('turn/start', { threadId, input: [{ type: 'text', text: 'Again.', text_elements: [] }] })
  report.turn2 = (await s.waitFor((m) => m.method === 'turn/completed').catch(() => null))?.params.turn.status ?? 'no end seen'
}
s.proc.kill()
mock.close()

// ------------------------------------------------------------------ what the model was sent
const { readFileSync } = await import('node:fs')
const sent = readFileSync(LOG, 'utf-8')
report.modelSaw = {
  developerInstructions: sent.includes('MARKER-DEVELOPER-INSTRUCTIONS'),
  projectAgentsMd: sent.includes('MARKER-PROJECT-AGENTS-MD'),
  appNote: sent.includes('MARKER-APP-NOTE'),
  guardMessage: sent.includes('Blocked by VidCC'),
  fakeSecret: sent.includes('PROBE-FAKE-SECRET')
}
writeFileSync(join(W, 'report.json'), JSON.stringify(report, null, 2))

const out = (c) => report.checks[c]?.output ?? ''
const has = (c, t) => out(c).includes(t)
const last = (c) => out(c).split('\n').filter(Boolean).pop() ?? ''
const rows = [
  ['Lệnh chạy bằng', out('shell').split('\n').slice(0, 2).join(' ') || '?'],
  ['Biến VIDCC_* tới lệnh', has('env', 'HELD=render') && has('env', 'PY=') ? 'có' : 'KHÔNG'],
  ['Biến có chữ KEY bị lọc', has('env', 'probe-key-value') ? 'không (lọt vào lệnh)' : 'có'],
  ['Ghi trong dự án', has('write-inside', 'INSIDE_OK') ? 'được' : 'KHÔNG'],
  ['Ghi ngoài dự án (sandbox)', has('write-outside', 'OUTSIDE_WRITTEN') ? 'ĐƯỢC (sandbox không chặn)' : 'bị chặn'],
  ['Ghi thư mục tạm', has('write-temp', 'TEMP_OK') ? 'được' : 'KHÔNG'],
  ['Mạng (máy này / loc.gov)', `${has('network-local', 'PING_OK') ? 'được' : 'KHÔNG'} / ${out('network-archive') || 'KHÔNG'}`],
  ['Git Bash từ lệnh', has('git-bash', 'BASH_OK') ? 'được' : out('git-bash') || 'KHÔNG'],
  ['Python của toolkit', /^PY_LIBS_OK/m.test(out('toolkit-python')) ? out('toolkit-python') : `KHÔNG: ${last('toolkit-python')}`],
  ['Chạy state.py', has('toolkit-script', 'ingest') ? 'được' : `KHÔNG: ${last('toolkit-script')}`],
  ['ffmpeg', /ffmpeg version/.test(out('ffmpeg')) ? out('ffmpeg').split('\n')[0] : `KHÔNG: ${last('ffmpeg')}`],
  ['guard.py chặn bí mật', report.modelSaw.fakeSecret ? 'KHÔNG (bí mật lọt)' : report.modelSaw.guardMessage ? 'có' : 'không rõ'],
  ['notes.py gửi ghi chú', report.modelSaw.appNote ? 'có' : 'KHÔNG'],
  ['Playbook qua developerInstructions', report.modelSaw.developerInstructions ? 'có' : 'KHÔNG'],
  ['AGENTS.md của dự án bị bỏ qua', report.modelSaw.projectAgentsMd ? 'KHÔNG' : 'có'],
  ['Nén ngữ cảnh', String(report.compaction)],
  ['Mở lại thread', report.resume === 'ok' ? `được (${report.turn2})` : JSON.stringify(report.resume)]
]
for (const [k, v] of rows) console.log(`${k.padEnd(34)} ${v}`)
console.log(`\nBáo cáo đầy đủ: ${join(W, 'report.json')}`)
process.exit(0)
