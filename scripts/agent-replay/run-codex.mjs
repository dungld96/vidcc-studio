// Drives src/main/agent.ts (from $VIDCC_SRC) with Codex projects against fake-codex.mjs through fixed scenarios and
// prints everything it leaves behind, normalised (no times, pids, random ids). Run it through check.mjs.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const H = process.env.VIDCC_HARNESS_WORK   // scripts and logs of the fake CLI
const SRC = process.env.VIDCC_SRC
const DATA = process.env.VIDCC_HARNESS_DATA
rmSync(DATA, { recursive: true, force: true })
const UD = join(DATA, 'userData'), ROOT = join(DATA, 'projects')
// the venv's python runs the real one: the driver runs guard.py --selftest before each session (codexGuardProblem)
mkdirSync(join(UD, 'pyenv', 'bin'), { recursive: true }); writeFileSync(join(UD, 'pyenv', 'bin', 'python'), `#!/bin/sh\nexec ${process.env.PYTHON ?? 'python3'} "$@"\n`, { mode: 0o755 })
mkdirSync(join(UD, 'codex'), { recursive: true }); writeFileSync(join(UD, 'codex', 'auth.json'), '{}')   // signed in
mkdirSync(ROOT, { recursive: true })
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ codexPath: join(HERE, 'fake-codex.mjs'), projectsRoot: ROOT, codexEnabled: true, agentKind: 'codex', codexModel: 'gpt-fake' }))

const RESET = 4102444800
const n = (method, params) => ({ method, params: { threadId: '$THREAD', turnId: '$TURN', ...params } })
const TS = n('turn/started', { turn: { id: '$TURN', status: 'inProgress' } })
const TU = (i, c, o, thread = '$THREAD') => ({ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: '$TURN', tokenUsage: {
  total: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
  last: { totalTokens: i + o, inputTokens: i, cachedInputTokens: c, cacheWriteInputTokens: 0, outputTokens: o, reasoningOutputTokens: 0 }, modelContextWindow: 258400 } } })
const MSG = (text) => n('item/completed', { item: { type: 'agentMessage', id: `msg-${text.length}`, text } })
const CMD = (id, command, output, exitCode = 0) => [
  n('item/started', { item: { type: 'commandExecution', id, command, status: 'inProgress' } }),
  n('item/completed', { item: { type: 'commandExecution', id, command, status: exitCode ? 'failed' : 'completed', aggregatedOutput: output, exitCode } })]
const TC = (status = 'completed', error = null) => n('turn/completed', { turn: { id: '$TURN', status, error, durationMs: 4000 } })
const RL = (pct, reached = null) => ({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: pct, windowDurationMins: 300, resetsAt: RESET },
  secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: RESET + 86400 }, rateLimitReachedType: reached } } })

// One project per scenario; each is a list of turns, one per turn/start or thread/compact/start it receives.
//  c1 a full turn (command, a blocked command, a subagent, rate limits, a retry), a message sent during it that
//     becomes the next turn, an interrupt, a stop        c2 the plan refuses the turn (limit wait), "Tiếp tục ngay"
//  c3 the thread to resume is gone: a fresh session      c4 a stage done with a large context: the app compacts
//  c5 the app was closed mid-turn: the thread resumes    c6 started before but no thread id: a fresh session
//  c7 Codex refuses to start a turn: it ends as a failed turn (the app does not wait for it)
const scripts = {
  c1: [
    [TS, TU(1200, 200, 40), MSG('Bắt đầu'), { $sleep: 300 }, ...CMD('cmd-1', 'ls work', '@@vidcc {"p":1}\nplan.json'),
      n('hook/completed', { run: { eventName: 'preToolUse', status: 'blocked', entries: [{ kind: 'feedback', text: 'Blocked by VidCC Studio: ~/.codex' }] } }),
      ...CMD('cmd-2', 'python x.py', 'Traceback', 1),
      n('item/started', { item: { type: 'collabAgentToolCall', id: 'sa-1', tool: 'spawnAgent', prompt: 'review the assets sheets', receiverThreadIds: ['sub-1'], startedAtMs: 1000 } }),
      TU(3000, 0, 300, 'sub-1'), { method: 'item/completed', params: { threadId: 'sub-1', item: { type: 'agentMessage', id: 'x', text: 'inside the subagent' } } },
      n('item/completed', { item: { type: 'collabAgentToolCall', id: 'sa-1', tool: 'wait', status: 'completed', receiverThreadIds: ['sub-1'], completedAtMs: 46000 } }),
      n('error', { error: { message: 'Rate limited, retrying', codexErrorInfo: 'rateLimitExceeded' }, willRetry: true }),
      RL(20), n('item/started', { item: { type: 'imageView', id: 'img', path: 'work/sheet_01.jpg' } }), n('item/completed', { item: { type: 'imageView', id: 'img', path: 'work/sheet_01.jpg' } }),
      TU(1500, 1200, 60), MSG('Xong lượt một.'), { $sleep: 80 }, TC()],
    [TS, { $sleep: 300 }, TU(900, 800, 20), MSG('Lượt hai (tin nhắn gửi trong lúc chạy).'), TC()],
    [TS, TU(500, 0, 10), { $sleep: 300 }, TC('interrupted')]
  ],
  c2: [
    [TS, TU(100, 0, 5), RL(100, 'rateLimitReached'), TC('failed', { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' })],
    [TS, MSG('Tiếp tục sau hạn mức.'), TU(300, 0, 10), TC()]
  ],
  c3: [[TS, MSG('Phiên mới.'), TU(300, 0, 10), TC()]],
  c4: [
    [TS, { $write: '.vidcc/state.json', json: { stages: { ingest: { status: 'done' }, analyze: { status: 'running' } } } }, TU(70000, 0, 100), MSG('lớn'), TC()],
    [TS, TU(500, 0, 100), n('item/completed', { item: { type: 'contextCompaction', id: 'cc' } }), TC()]
  ],
  c5: [[TS, MSG('Làm tiếp sau khi app đóng.'), TU(300, 0, 10), TC()]],
  c6: [[TS, MSG('Phiên mới (không có thread).'), TU(300, 0, 10), TC()]],
  c7: [[TS, MSG('Sau lần bị từ chối.'), TU(300, 0, 10), TC()]]
}
for (const [id, s] of Object.entries(scripts)) {
  const dir = join(ROOT, id)
  mkdirSync(join(dir, '.vidcc'), { recursive: true })
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ id, name: `Dự án ${id}`, brief: 'Làm video', createdAt: 1, mode: 'guided', agentKind: 'codex' }))
  writeFileSync(join(H, `script-${id}.json`), JSON.stringify(s))
  rmSync(join(H, `log-${id}.jsonl`), { force: true }); rmSync(join(H, `log-${id}.jsonl.pos`), { force: true })
}
writeFileSync(join(ROOT, 'c3', '.vidcc', 'session.json'), JSON.stringify({ sessionId: 'old', started: true, backend: 'codex', threadId: 'gone' }))
writeFileSync(join(ROOT, 'c5', '.vidcc', 'session.json'), JSON.stringify({ sessionId: 'c5sess', started: true, backend: 'codex', threadId: 'thread-old' }))
writeFileSync(join(ROOT, 'c5', '.vidcc', 'agent_run.json'), JSON.stringify({ inTurn: true, queued: ['tin chờ'], pid: 999999, sessionId: 'c5sess' }))
writeFileSync(join(ROOT, 'c6', '.vidcc', 'session.json'), JSON.stringify({ sessionId: 'c6sess', started: true, backend: 'codex' }))

const agent = await import(join(SRC, 'src/main/agent.ts'))
const ends = []
agent.onTurnEnd((id) => ends.push(id))
const limits = []
agent.onLimitHit((id, until) => limits.push([id, until]))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(f, what, ms = 8000) {
  const t0 = Date.now()
  while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await sleep(10) }
}
const use$ = (id) => { process.env.FAKE_SCRIPT = join(H, `script-${id}.json`); process.env.FAKE_LOG = join(H, `log-${id}.jsonl`) }
const endsOf = (id) => ends.filter((x) => x === id).length
const feed = (id) => readFileSync(join(ROOT, id, '.vidcc', 'events.jsonl'), 'utf-8')

use$('c1')
agent.sendMessage('c1', 'Bắt đầu đi')
await waitFor(() => feed('c1').includes('"type":"assistant","text":"Bắt đầu"'), 'c1 turn 1 running')
agent.notifyAgent('c1', 'Người dùng khoá cảnh 12')
agent.sendMessage('c1', 'Tin nhắn trong lúc chạy')
await waitFor(() => feed('c1').split('Phiên Codex sẵn sàng').length === 3, 'c1 turn 2 started')
agent.sendMessage('c1', 'Lượt ba')
await waitFor(() => feed('c1').split('Phiên Codex sẵn sàng').length === 4, 'c1 turn 3 started')
agent.interrupt('c1')
await waitFor(() => endsOf('c1') === 2, 'c1 turn 3 interrupted')
await agent.stop('c1', 500)

use$('c2')
agent.sendMessage('c2', 'Làm đi')
await waitFor(() => agent.agentStatus('c2') === 'limited' && agent.limitWaitOf('c2'), 'c2 limited')
await sleep(50)
const c2wait = { ...agent.limitWaitOf('c2'), since: 0 }
agent.resumeNow('c2')
await waitFor(() => endsOf('c2') === 1, 'c2 after limit')
await agent.stop('c2', 500)

use$('c3')
agent.sendMessage('c3', 'Làm tiếp')
await waitFor(() => endsOf('c3') === 1, 'c3 fresh session')
await agent.stop('c3', 500)

use$('c4')
agent.sendMessage('c4', 'Làm đi')
await waitFor(() => endsOf('c4') === 1, 'c4 compaction')
await agent.stop('c4', 500)

use$('c5')
const stopped = await agent.stopOrphans(['c5'])
const resumed = await agent.resumeInterrupted(['c5'], stopped)
await waitFor(() => endsOf('c5') === 1, 'c5 resume')
await agent.stop('c5', 500)

use$('c6')
agent.sendMessage('c6', 'Làm đi')
await waitFor(() => endsOf('c6') === 1, 'c6 fresh session')
await agent.stop('c6', 500)

use$('c7')
agent.sendMessage('c7', 'REFUSE this one')
await waitFor(() => endsOf('c7') === 1, 'c7 refused turn ends')
const c7status = agent.agentStatus('c7')
agent.sendMessage('c7', 'Thử lại')
await waitFor(() => endsOf('c7') === 2, 'c7 next turn')
await agent.stopAll()

// ------------------------------------------------------------------ what it left behind, normalised
const ids = new Map()
const norm = (v) => {
  let s = JSON.stringify(v)
  s = s.split(DATA).join('<DATA>').split(H).join('<WORK>').split(SRC).join('<SRC>')
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => { if (!ids.has(u)) ids.set(u, `SID${ids.size + 1}`); return ids.get(u) })
  s = s.replace(/\d\d:\d\d:\d\d \d+\/\d+\/\d{4}/g, '<TIME>')
  s = s.replace(/"version":"[^"]*"/g, '"version":"<v>"')
  return JSON.parse(s, (k, x) => (['t', 'at', 'pid', 'updatedAt', 'since', 'limitWaitMs'].includes(k) ? undefined : x))
}
const read = (f) => { try { return f.endsWith('.jsonl') ? readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(readFileSync(f, 'utf-8')) } catch { return null } }
const out = { ends, limits, c2wait, c7status, resumed, stopped: [...stopped], pushes: globalThis.__pushes, projects: {} }
for (const id of Object.keys(scripts)) {
  const v = join(ROOT, id, '.vidcc')
  out.projects[id] = Object.fromEntries(['events.jsonl', 'usage.json', 'agent_run.json', 'session.json'].map((f) => [f, read(join(v, f))]))
  out.projects[id].cli = read(join(H, `log-${id}.jsonl`))
}
out.limitsCodex = read(join(UD, 'limits-codex.json'))
out.limitsClaude = read(join(UD, 'limits.json'))
out.codexHome = { config: readFileSync(join(UD, 'codex', 'config.toml'), 'utf-8') }
process.stdout.write(JSON.stringify(norm(out), null, 1) + '\n')
process.exit(0)
