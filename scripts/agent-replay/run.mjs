// Drives src/main/agent.ts (from $VIDCC_SRC) against fake-claude.mjs through fixed scenarios and prints
// everything it leaves behind, normalised (no times, pids, random ids). Run it through check.mjs.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')
const H = process.env.VIDCC_HARNESS_WORK   // scripts and logs of the fake CLI
const SRC = process.env.VIDCC_SRC
const DATA = process.env.VIDCC_HARNESS_DATA
rmSync(DATA, { recursive: true, force: true })
const UD = join(DATA, 'userData'), ROOT = join(DATA, 'projects')
mkdirSync(join(UD, 'pyenv', 'bin'), { recursive: true }); writeFileSync(join(UD, 'pyenv', 'bin', 'python'), '')
mkdirSync(ROOT, { recursive: true })
writeFileSync(join(UD, 'settings.json'), JSON.stringify({ claudePath: join(HERE, 'fake-claude.mjs'), projectsRoot: ROOT }))

const INIT = { type: 'system', subtype: 'init', model: 'claude-opus', session_id: 'S' }
const use = (i, c, w, o) => ({ input_tokens: i, cache_read_input_tokens: c, cache_creation_input_tokens: w, output_tokens: o })
const A = (id, text, u = use(100, 1000, 50, 20), extra = []) => ({ type: 'assistant', parent_tool_use_id: null, message: { id, model: 'claude-opus', usage: u, content: [{ type: 'text', text }, ...extra] } })
const MU = (i, o, c, w, cost) => ({ 'claude-opus': { inputTokens: i, outputTokens: o, cacheReadInputTokens: c, cacheCreationInputTokens: w, costUSD: cost } })
const RES = (n = 1) => ({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: n, duration_ms: 12000, modelUsage: MU(200, 40, 2000, 100, 0.5), model_usage_since_last_result: MU(200, 40, 2000, 100, 0.5) })
const RESET = 4102444800
// One project per scenario; each is a list of the CLI's turns, one per message it receives.
//  p1 a full turn (tools, a subagent, rate-limit and retry events, auto-compaction, a refused tool), a note from
//     the app, a turn that ends in an error, an interrupt and a stop
//  p2 the plan refuses the turn (limit wait), "Tiếp tục ngay"   p3 the session to resume is gone: a fresh one
//  p4 a stage done with a large context: the app compacts        p5 the CLI dies before taking the message: re-sent
//  p6 an older CLI without --permission-prompts                  p7 the app was closed mid-turn: resumed at start
const scripts = {
  p1: [
    [INIT,
      A('m1', 'Bắt đầu', undefined, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls', description: 'List' } }, { type: 'tool_use', id: 't2', name: 'Agent', input: { subagent_type: 'vidcc-reviewer', description: 'xem', prompt: 'p' } }, { type: 'tool_use', id: 't3', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } }]),
      { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '@@vidcc {"p":1}\nfile.txt', is_error: false }, { type: 'tool_result', tool_use_id: 't3', content: [{ type: 'text', text: 'x' }, { type: 'image' }], is_error: true }] } },
      { ...A('m-sub', 'sub'), parent_tool_use_id: 't2' },
      { type: 'user', parent_tool_use_id: 't2', message: { content: [{ type: 'tool_result', tool_use_id: 'ts', content: 'sub' }] } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.2, resetsAt: RESET, status: 'allowed' } } } },
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 80000, trigger: 'auto' } },
      { type: 'system', subtype: 'task_notification', task_id: 'k1', status: 'completed', usage: { total_tokens: 5000, tool_uses: 3, duration_ms: 4000 } },
      { type: 'system', subtype: 'api_retry', error_status: 429, retry_delay_ms: 2000, attempt: 1, max_retries: 5, error: 'rate_limit' },
      { $sleep: 50 },
      A('m2', 'Xong'),
      { type: 'system', subtype: 'api_retry', error_status: 500, attempt: 2, max_retries: 5, error: 'overloaded' },
      { type: 'system', subtype: 'permission_denied', tool: 'Read' },
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: RESET, status: 'allowed' } } } },
      RES(3)],
    [INIT, A('m3', 'Lần hai'), { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', num_turns: 1, duration_ms: 3000, modelUsage: MU(500, 90, 4000, 200, 0.9) }]
  ],
  p2: [
    [INIT, A('m1', 'x'), { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET, unifiedWindows: { five_hour: { utilization: 1, resetsAt: RESET, status: 'rejected' } } } },
      { type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached', num_turns: 1, duration_ms: 1000, model_usage_since_last_result: MU(10, 1, 0, 0, 0.01) }],
    [INIT, RES()]
  ],
  p3: [
    [{ type: 'result', subtype: 'error_during_execution', is_error: true, startup_failure_reason: 'resume_target_not_found' }, { $exit: 1, stderr: 'No conversation found with session ID: old' }],
    [INIT, RES()]
  ],
  p4: [
    [INIT, { $write: '.vidcc/state.json', json: { stages: { ingest: { status: 'done' }, analyze: { status: 'running' } } } }, A('m1', 'lớn', use(70000, 0, 0, 100)), RES()],
    [INIT, { type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 70000, trigger: 'manual' } }, RES()]
  ],
  p5: [[{ $exit: 1, stderr: 'crash' }], [INIT, RES()]],
  p6: [[{ $exit: 1, stderr: "error: unknown option '--permission-prompts'" }], [INIT, RES()]],
  p7: [[INIT, RES()]]
}
for (const [id, s] of Object.entries(scripts)) {
  const dir = join(ROOT, id)
  mkdirSync(join(dir, '.vidcc'), { recursive: true })
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ id, name: `Dự án ${id}`, brief: 'Làm video', createdAt: 1, mode: 'guided' }))
  writeFileSync(join(H, `script-${id}.json`), JSON.stringify(s))
  rmSync(join(H, `log-${id}.jsonl`), { force: true }); rmSync(join(H, `log-${id}.jsonl.pos`), { force: true })
}
writeFileSync(join(ROOT, 'p3', '.vidcc', 'session.json'), JSON.stringify({ sessionId: 'old', started: true }))
writeFileSync(join(ROOT, 'p7', '.vidcc', 'session.json'), JSON.stringify({ sessionId: 'p7sess', started: true }))
writeFileSync(join(ROOT, 'p7', '.vidcc', 'agent_run.json'), JSON.stringify({ inTurn: true, queued: ['tin chờ'], pid: 999999, sessionId: 'p7sess' }))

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

use$('p1')
agent.sendMessage('p1', agent.kickoffPrompt('p1'))
await waitFor(() => endsOf('p1') === 1, 'p1 turn 1')
agent.notifyAgent('p1', 'Người dùng khoá cảnh 12')
agent.sendMessage('p1', 'Tiếp đi')
await waitFor(() => endsOf('p1') === 2, 'p1 turn 2')
agent.interrupt('p1')
await agent.stop('p1', 500)

use$('p2')
agent.sendMessage('p2', 'Làm đi')
await waitFor(() => agent.agentStatus('p2') === 'limited' && agent.limitWaitOf('p2'), 'p2 limited')
await sleep(50)
const p2wait = { ...agent.limitWaitOf('p2'), since: 0 }
agent.resumeNow('p2')
await waitFor(() => endsOf('p2') === 1, 'p2 after limit')
await agent.stop('p2', 500)

use$('p3')
agent.sendMessage('p3', 'Làm tiếp')
await waitFor(() => endsOf('p3') === 1, 'p3 fresh session')
await agent.stop('p3', 500)

use$('p4')
agent.sendMessage('p4', 'Làm đi')
await waitFor(() => endsOf('p4') === 1, 'p4 compaction')
await agent.stop('p4', 500)

use$('p5')
agent.sendMessage('p5', 'Làm đi')
await waitFor(() => endsOf('p5') === 1, 'p5 resend')
await agent.stop('p5', 500)

use$('p6')
agent.sendMessage('p6', 'Làm đi')
await waitFor(() => endsOf('p6') === 1, 'p6 old cli')
await agent.stop('p6', 500)

use$('p7')
const stopped = await agent.stopOrphans(['p7'])
const resumed = await agent.resumeInterrupted(['p7'], stopped)
await waitFor(() => endsOf('p7') === 1, 'p7 resume')
await agent.stopAll()

// ------------------------------------------------------------------ what it left behind, normalised
const ids = new Map()
const norm = (v) => {
  let s = JSON.stringify(v)
  s = s.split(DATA).join('<DATA>').split(H).join('<WORK>').split(SRC).join('<SRC>')
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => { if (!ids.has(u)) ids.set(u, `SID${ids.size + 1}`); return ids.get(u) })
  s = s.replace(/\d\d:\d\d:\d\d \d+\/\d+\/\d{4}/g, "<TIME>")
  s = s.replace(/"(int|stop)_\d+"/g, '"$1_N"')
  return JSON.parse(s, (k, x) => (['t', 'at', 'pid', 'updatedAt', 'since', 'limitWaitMs'].includes(k) ? undefined : x))
}
const read = (f) => { try { return f.endsWith('.jsonl') ? readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : JSON.parse(readFileSync(f, 'utf-8')) } catch { return null } }
const out = { ends, limits, p2wait, resumed, stopped: [...stopped], pushes: globalThis.__pushes, projects: {} }
for (const id of Object.keys(scripts)) {
  const v = join(ROOT, id, '.vidcc')
  out.projects[id] = Object.fromEntries(['events.jsonl', 'usage.json', 'agent_run.json', 'session.json', 'app_notes.jsonl', 'state.json'].map((f) => [f, read(join(v, f))]))
  out.projects[id].cli = read(join(H, `log-${id}.jsonl`))
  out.projects[id].project = read(join(ROOT, id, 'project.json'))
  out.projects[id].files = existsSync(join(ROOT, id, '.claude')) ? readdirSync(join(ROOT, id, '.claude')).sort() : []
}
out.limitsFile = read(join(UD, 'limits.json'))
out.agentSettings = read(join(UD, 'agent-settings.json'))
out.prompts = { kickoff: agent.kickoffPrompt('p1'), recovery: agent.recoveryPrompt('p1', ['chờ']), resume: agent.resumePrompt(['a']), limit: agent.limitResumePrompt([]) }
process.stdout.write(JSON.stringify(norm(out), null, 1) + '\n')
process.exit(0)
