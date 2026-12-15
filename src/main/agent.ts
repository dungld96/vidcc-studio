// The project's agent: one long-lived process of its coding-agent CLI per project (the driver,
// backend.ts / claude.ts, starts it and reads it), user messages written to its stdin, every
// event recorded in the activity feed. Here lives what does not depend on the CLI: the session,
// the queue of messages, recovery after a crash, the plan's usage limit, compaction, usage files.
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentKind, AgentStatus, FeedEvent, LimitWait, ProjectMeta } from '@shared/types'
import { push } from './bus'
import { commandLine, descendants, killPids, spawnTree } from './proctree'
import { posix, quoteArg, toolEnv, toolkitReady } from './env'
import { agentKindOf, createDriver, newProjectAgent, type AgentDriver, type AgentEvent, type DriverIO, type ModelCall } from './backend'
import { projectDir, readJson, readMeta, settleStages, writeJson } from './projects'
import { pidAlive } from './locks'
import { addCompaction, addLimitUse, addLimitWait, addTurn, currentStage, emptySplit, noteLimits, resetTime, stagesDone, type RateInfo, type TurnSplit } from './usage'

interface Session {
  proc: ChildProcess | null
  /** the project's CLI (its agent never changes once the project has started) */
  driver: AgentDriver
  /** what the CLI needs to find its session again, kept in .vidcc/session.json (Codex: the thread id) */
  sessionData: Record<string, unknown>
  status: AgentStatus
  buf: string
  sessionId: string
  stderr: string
  /** Messages written to the CLI that no turn has picked up yet: if the process dies
   * first, the human's are sent again once (H1). [APP] notes are never re-sent. */
  unconfirmed: Pending[]
  /** The human pressed "Tắt agent": the exit is wanted, nothing is re-sent. */
  closing: boolean
  /** --resume found no such session (folder moved, cleaned up after ~30 days, other machine). */
  resumeLost: boolean
  /** A turn is running (from its system/init to its result). */
  inTurn: boolean
  /** The app is quitting: what .vidcc/agent_run.json says now is what the next start resumes. */
  quitting: boolean
  /** This turn was refused by the plan's usage limit (a rate_limit_event with status "rejected"). */
  limitHit: RateInfo | null
  /** This turn's model calls (message id → stage, weight, model), to share its usage out by stage. */
  calls: Map<string, { stage: string; w: number; model: string }>
  /** The main conversation's context at its latest model call (input + cache tokens). */
  ctx: number
  /** A /compact the app sent is running: its result is not a turn of the agent's. */
  compacting: boolean
  /** Stages done when the context was last compacted (or the process started). */
  compactedDone: number
}

interface Pending { text: string; app: boolean; retried: boolean }

const sessions = new Map<string, Session>()

const turnEndListeners: ((id: string) => void)[] = []
/** Called after a turn ends (idle or error, not a limit wait) or the CLI exits on its own. */
export function onTurnEnd(cb: (id: string) => void): void { turnEndListeners.push(cb) }
function turnEnded(id: string): void {
  setTimeout(() => { for (const cb of turnEndListeners) { try { cb(id) } catch (e) { console.error(e) } } }, 0)
}

/** The agent's process is running for the project (whatever its turn is doing). */
export function agentAlive(id: string): boolean {
  return !!sessions.get(id)?.proc
}

export function agentStatus(id: string): AgentStatus {
  const st = sessions.get(id)?.status ?? 'stopped'
  return waits.has(id) && st !== 'working' && st !== 'starting' ? 'limited' : st
}

function setStatus(id: string, s: Session, status: AgentStatus) {
  s.status = status
  push({ kind: 'agent-status', projectId: id, status })
}

// ------------------------------------------------------------------ feed persistence
export function record(id: string, ev: Omit<FeedEvent, 't'> & { t?: number }): void {
  const full: FeedEvent = { t: ev.t ?? Date.now(), ...ev } as FeedEvent
  try {
    appendFileSync(join(projectDir(id), '.vidcc', 'events.jsonl'), JSON.stringify(full) + '\n', 'utf-8')
  } catch {
    /* project folder gone */
  }
  push({ kind: 'feed', projectId: id, event: full })
}

export function history(id: string, limit = 1500): FeedEvent[] {
  const f = join(projectDir(id), '.vidcc', 'events.jsonl')
  if (!existsSync(f)) return []
  const lines = readFileSync(f, 'utf-8').split('\n').filter(Boolean)
  return lines.slice(-limit).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

// ------------------------------------------------------------------ process
/** The agent a project runs (3.8): fixed once its agent has started (.vidcc/session.json exists); until then the one
 * chosen in Settings now, so a project made before the human switched agents, or queued for an autonomous run, starts
 * with the current choice. An A/B copy (scripts/ab/pair.mjs, `ab`) keeps the agent it was made for. */
export function agentFor(dir: string, meta: ProjectMeta | null): AgentKind {
  if (!meta || (meta as { ab?: unknown }).ab || existsSync(join(dir, '.vidcc', 'session.json'))) return agentKindOf(meta)
  return newProjectAgent()
}

/** agentFor, written to project.json when it changed: the agent is about to start. */
function fixAgent(id: string): AgentKind {
  const dir = projectDir(id)
  const meta = readMeta(dir)
  const kind = agentFor(dir, meta)
  if (meta && agentKindOf(meta) !== kind) {
    writeJson(join(dir, 'project.json'), { ...meta, agentKind: kind })
    push({ kind: 'projects-changed' })
  }
  return kind
}

/** The project's driver: its session's, else a new one for the project's agent (labels, before any start). */
function driverOf(id: string): AgentDriver {
  const s = sessions.get(id)
  if (s) return s.driver
  const dir = projectDir(id)
  return createDriver(agentFor(dir, readMeta(dir)))
}

/** .vidcc/session.json: the session id, whether a turn ever started there, which agent it belongs to, and what that
 * agent needs to find it again. */
function saveSession(dir: string, s: Session, started: boolean): void {
  writeJson(join(dir, '.vidcc', 'session.json'), { ...s.sessionData, sessionId: s.sessionId, started, backend: s.driver.kind })
}

/** The running process as the driver sees it. `kill` ends it with everything it started: `codex` is often an npm
 * shim (codex.cmd on Windows) whose real process would outlive the shim and keep its pipes, so 'close' never came. */
function ioOf(s: Session): DriverIO {
  return {
    write: (obj) => write(s, obj),
    kill: () => { const p = s.proc; if (p?.pid) void killPids([p.pid, ...descendants(p.pid)], p.pid) }
  }
}

function ensureProcess(id: string): Session {
  let s = sessions.get(id)
  if (s?.proc) return s
  const dir = projectDir(id)
  const saved = readJson<{ sessionId?: string; started?: boolean; backend?: string } & Record<string, unknown>>(join(dir, '.vidcc', 'session.json'), {})
  const kind = fixAgent(id)
  if (s && s.driver.kind !== kind) { sessions.delete(id); s = undefined }   // never started: Settings changed since
  if (!s) {
    const { sessionId: _id, started: _started, backend: _backend, ...data } = saved
    s = {
      proc: null, driver: createDriver(kind), sessionData: data, status: 'stopped', buf: '', sessionId: saved.sessionId || randomUUID(), stderr: '',
      unconfirmed: [], closing: false, resumeLost: false, inTurn: false, quitting: false, limitHit: null,
      calls: new Map(), ctx: 0, compacting: false, compactedDone: 0
    }
    sessions.set(id, s)
  }
  const resume = !!saved.started
  s.driver.prepare(dir, (text) => record(id, { type: 'system', text }))
  const { cmd, args, shell, env } = s.driver.spawn(dir, s.sessionId, resume)
  setStatus(id, s, 'starting')
  const proc = spawnTree(cmd, shell ? args.map(quoteArg) : args, {
    cwd: dir, env: { ...toolEnv(), ...env, VIDCC_MODE: readMeta(dir)?.mode ?? 'guided' }, windowsHide: true, shell, stdio: ['pipe', 'pipe', 'pipe']
  })
  s.proc = proc
  s.inTurn = false
  s.calls.clear()
  s.ctx = 0
  s.compacting = false
  s.compactedDone = stagesDone(dir)
  saveRun(id, s)
  s.buf = ''
  s.stderr = ''
  proc.stdout!.setEncoding('utf-8')
  proc.stdout!.on('data', (chunk: string) => {
    s!.buf += chunk
    let nl: number
    while ((nl = s!.buf.indexOf('\n')) >= 0) {
      const line = s!.buf.slice(0, nl).trim()
      s!.buf = s!.buf.slice(nl + 1)
      if (line) handleLine(id, s!, line)
    }
  })
  proc.stderr!.setEncoding('utf-8')
  proc.stderr!.on('data', (d: string) => { s!.stderr = (s!.stderr + d).slice(-4000) })
  // The CLI stopped reading (it is exiting): a write gives EPIPE. Without this listener
  // that error is uncaught and Electron freezes on an error dialog. The exit is handled in 'close'.
  proc.stdin!.on('error', () => { /* see 'close' */ })
  proc.on('error', (e) => {
    if (s!.proc !== proc) return
    s!.proc = null
    record(id, { type: 'error', text: `Không chạy được ${s!.driver.name}: ${e.message}. Kiểm tra mục Cài đặt.` })
    for (const m of s!.unconfirmed.filter((m) => !m.app)) notDelivered(id, m, e.message)
    s!.unconfirmed = []
    setStatus(id, s!, 'error')
  })
  s.driver.start(ioOf(s), dir, s.sessionId, resume)
  proc.on('close', (code) => {
    if (s!.proc !== proc) return // already handled by 'error'
    const err = s!.stderr.trim()
    s!.proc = null
    if (s!.quitting) return // agent_run.json keeps the cut-short turn for the next start (0.2)
    s!.inTurn = false
    const lost = s!.unconfirmed
    s!.unconfirmed = []
    saveRun(id, s!) // re-sent messages below queue themselves again
    settleStages(id)
    const wanted = s!.closing
    s!.closing = false
    const reason = s!.resumeLost ? { kind: 'resumeLost' as const } : s!.driver.exitReason(code, err)
    if (reason?.kind === 'resumeLost') {
      s!.resumeLost = false
      startFreshSession(id, s!, lost.filter((m) => !m.app))
      return
    }
    if (reason?.kind === 'retry') { // e.g. an older CLI without one of our flags: start it again without
      record(id, { type: 'system', text: reason.note })
      setStatus(id, s!, 'stopped')
      for (const m of lost) sendMessage(id, m.text, { silent: true, app: m.app, retried: m.retried })
      return
    }
    // The human's messages that no turn picked up: send them again once, then report.
    const mine = wanted ? [] : lost.filter((m) => !m.app)
    for (const m of mine.filter((m) => m.retried)) notDelivered(id, m, `${s!.driver.name} dừng hai lần liên tiếp trước khi nhận tin. ${err.slice(-300)}`)
    const again = mine.filter((m) => !m.retried)
    if (again.length) {
      record(id, { type: 'system', text: `${s!.driver.name} dừng (mã ${code ?? '?'}) trước khi nhận ${again.length} tin nhắn của bạn; đang khởi động lại và gửi lại…` })
      setStatus(id, s!, 'starting')
      setTimeout(() => { for (const m of again) sendMessage(id, m.text, { silent: true, retried: true }) }, 1000)
      return
    }
    if (code && code !== 143) {
      record(id, { type: 'error', text: `${s!.driver.name} dừng (mã ${code}). ${err.slice(-800)}` })
      setStatus(id, s!, 'error')
    } else {
      setStatus(id, s!, 'stopped')
    }
    if (!wanted) turnEnded(id)
  })
  return s
}

/** The CLI has no conversation for our session id any more: open a new session for the
 * project and brief it from the files, the original request and the recent conversation (H2),
 * then hand it the messages that were waiting. */
function startFreshSession(id: string, s: Session, waiting: Pending[]): void {
  const dir = projectDir(id)
  s.sessionId = randomUUID()
  s.sessionData = {}
  saveSession(dir, s, false)
  record(id, { type: 'app', text: `Phiên ${s.driver.name} cũ không mở lại được (thư mục dự án đã được di chuyển, phiên quá cũ đã bị dọn, hoặc đang ở máy khác). Đã mở phiên mới: agent đọc lại trạng thái dự án và hội thoại gần đây để làm tiếp, không làm lại phần đã xong.` })
  setStatus(id, s, 'starting')
  sendMessage(id, recoveryPrompt(id, waiting.map((m) => m.text)), { silent: true })
}

/** The channel assistant's first message (3.5 step 5): the idea, what the human already gave, how far to decide alone. */
function assistantKickoff(dir: string, meta: ProjectMeta): string {
  const draft = readJson<{ name?: string; language?: string }>(join(dir, 'draft', 'channel.json'), {}) ?? {}
  const src = readJson<Record<string, unknown>>(join(dir, 'draft', 'sources.json'), {}) ?? {}
  const parent = readJson<{ status?: string }>(join(dir, '..', 'channel.json'), {}) ?? {}
  const given = [src.name ? `tên kênh "${draft.name}"` : '', src.language ? `ngôn ngữ ${draft.language}` : ''].filter(Boolean)
  const style = readJson<{ name?: string }>(join(dir, 'draft', 'style', 'style.json'), {}) ?? {}
  const ask = [!src.name ? 'tên kênh' : '', !src.language ? 'ngôn ngữ' : ''].filter(Boolean)
  return [
    parent.status === 'draft'
      ? 'Người dùng đang tạo một kênh mới trong VidCC Studio và nhờ bạn làm trợ lý tạo kênh.'
      : `Người dùng nhờ bạn chỉnh cấu hình kênh "${draft.name}" (kênh đang dùng; bản nháp bắt đầu từ cấu hình hiện tại).`,
    `Thư mục làm việc (cwd): ${posix(dir)}.`,
    '',
    'Ý tưởng / yêu cầu của người dùng:',
    meta.brief || '(không có mô tả thêm)',
    '',
    given.length ? `Người dùng đã cho: ${given.join(', ')}.` : 'Người dùng chưa cho tên kênh và ngôn ngữ.',
    ...(parent.status !== 'draft' ? [] : meta.assistant?.pickTemplate
      ? ['Người dùng để bạn chọn mẫu phong cách sản xuất: xem `channel.py . templates`, chọn mẫu hợp thể loại kênh nhất bằng `channel.py . template <id>` (ghi nguồn và lý do) trước khi chỉnh look, music, sfx, production.']
      : [`Người dùng đã chọn mẫu phong cách sản xuất "${style.name ?? ''}": giữ làm gốc; chỉ đổi sang mẫu khác (channel.py . template) khi người dùng đồng ý.`]),
    meta.assistant?.autoDecide
      ? `Chế độ TỰ QUYẾT: không hỏi gì${ask.length ? ` ngoài ${ask.join(' và ')}` : ''}; tự quyết mọi mục còn lại và ghi nguồn assumption kèm lý do.`
      : 'Chế độ HỎI TỪNG CÂU: hỏi những gì chỉ người dùng biết, mỗi lần một câu, có phương án và khuyến nghị (state.py approval).',
    '',
    'Làm theo playbook trợ lý kênh. Bắt đầu đi.'
  ].join('\n')
}

/** The project's channel (3.5) and, if the channel has them, its standing instructions (channel/notes.md). */
function channelLines(dir: string): string[] {
  const ch = readMeta(dir)?.channel
  if (!ch) return []
  return [
    `Kênh: "${ch.name}", ngôn ngữ ${ch.language} (project.json "channel").`,
    ...(existsSync(join(dir, 'channel', 'notes.md')) ? ['Kênh có ghi chú cho bạn trong channel/notes.md: đọc trước khi bắt đầu và làm theo trong mọi công đoạn.'] : [])
  ]
}

export function recoveryPrompt(id: string, waiting: string[]): string {
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  // recent conversation, oldest first, without the waiting messages (they come last, in full)
  const talk = history(id, 400).filter((e) => e.type === 'user' || e.type === 'assistant')
  while (talk.length && talk[talk.length - 1].type === 'user' && waiting.includes(talk[talk.length - 1].text)) talk.pop()
  const recent = talk.slice(-20).map((e) => `- ${e.type === 'user' ? 'Người dùng' : 'Agent'}: ${short(e.text.replace(/\s+/g, ' '), 300)}`)
  return [
    `Phiên làm việc trước của dự án "${meta.name}" không mở lại được, nên đây là một phiên mới. Dự án vẫn còn nguyên trên đĩa.`,
    `Thư mục dự án (cwd): ${posix(dir)}.`,
    ...channelLines(dir),
    'Trước khi làm gì: đọc .vidcc/state.json, .vidcc/approvals.json và các file trong work/ để biết đã làm tới đâu. Không làm lại những gì đã xong; giữ nguyên các lựa chọn của người dùng (cảnh đã khoá, tư liệu đã duyệt/loại, work/audio.json, intro/outro).',
    '',
    'Yêu cầu ban đầu:',
    meta.brief || '(không có mô tả thêm)',
    ...(recent.length ? ['', 'Hội thoại gần đây (trích, cũ → mới):', ...recent] : []),
    ...(recentNotes(id).length ? ['', 'Những việc người dùng làm trong app gần đây:', ...recentNotes(id)] : []),
    '',
    waiting.length ? 'Tin nhắn mới nhất của tôi:' : 'Tiếp tục công việc từ chỗ đã dừng.',
    ...waiting,
    '',
    'Làm theo playbook VidCC.'
  ].join('\n')
}

/** Write one line to the CLI; false if it no longer reads (exited or exiting). */
function write(s: Session, obj: unknown): boolean {
  const p = s.proc
  const st = p?.stdin
  if (!p || !st || p.exitCode !== null || st.destroyed || st.writableEnded) return false
  st.write(JSON.stringify(obj) + '\n', () => { /* errors: see stdin 'error' and 'close' */ })
  return true
}

function notDelivered(id: string, m: Pending, why: string): void {
  record(id, { type: 'error', text: `Tin nhắn chưa gửi được: «${short(m.text, 120)}». ${why}`.trim() })
}

// M11: the agent never starts without the toolkit's Python environment: it would find no
// libraries and could try to pip-install them into the user's own Python. Nor on Windows without
// Git Bash, which Claude Code exits for at once. What it was asked waits in .vidcc/toolkit_wait.json
// (kept across app restarts) and goes out, in order, as soon as nothing blocks the start any more
// ("Cài bộ công cụ" succeeds, "Kiểm tra lại" finds Git Bash, its path is saved in Settings).
const waitFile = (id: string) => join(projectDir(id), '.vidcc', 'toolkit_wait.json')
const waiting = (id: string): string[] => readJson<string[]>(waitFile(id), [])

/** What keeps the project's agent from starting on this machine, said to the human, or null. */
export function startBlocker(id: string): string | null {
  if (!toolkitReady()) return 'Agent đang chờ bộ công cụ Python: vào Cài đặt → “Cài bộ công cụ”. Cài xong agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.'
  return driverOf(id).blocker()
}

/** Send what waited for the toolkit / Git Bash / a login, for the projects nothing blocks any more. */
export function releaseWaiting(projectIds: string[]): void {
  for (const id of projectIds) {
    try { if (startBlocker(id)) continue } catch { continue } // project folder gone
    const texts = waiting(id)
    if (!texts.length) continue
    rmSync(waitFile(id), { force: true })
    for (const text of texts) sendMessage(id, text, { silent: true })
  }
}

export function sendMessage(id: string, text: string, opts: { silent?: boolean; app?: boolean; retried?: boolean } = {}): void {
  clearWait(id, true) // the human (or the app) goes on now: if the limit still holds, the turn says so again
  const blocked = sessions.get(id)?.proc ? null : startBlocker(id)
  if (blocked) {
    if (!opts.silent) record(id, { type: 'user', text })
    const q = [...waiting(id), text]
    writeJson(waitFile(id), q)
    if (q.length === 1) record(id, { type: 'app', text: blocked })
    return
  }
  const s = ensureProcess(id)
  if (!opts.silent) record(id, { type: 'user', text })
  // Queued even if this write fails: the process is about to close and 'close' re-sends it.
  s.unconfirmed.push({ text, app: !!opts.app, retried: !!opts.retried })
  saveRun(id, s)
  s.driver.send(ioOf(s), text, s.sessionId)
  if (s.status !== 'working') setStatus(id, s, 'working')
}

export function interrupt(id: string): void {
  const s = sessions.get(id)
  if (!s?.proc) return
  s.driver.interrupt(ioOf(s), 'int')
  record(id, { type: 'app', text: 'Đã yêu cầu agent dừng lượt hiện tại.' })
}

/** "Tắt agent" / quitting: end the turn cleanly (interrupt, so the CLI saves the session),
 * close its input, give it 5 s, then stop it and everything it started (Bash commands such as
 * a render.py it is running). Resolves when all of it is gone. */
export async function stop(id: string, graceMs = 5000, quitting = false): Promise<void> {
  if (!quitting && waits.has(id)) {
    clearWait(id, true)
    record(id, { type: 'app', text: 'Đã tắt agent: không tự làm tiếp khi hạn mức được đặt lại.' })
  }
  if (waiting(id).length) {
    rmSync(waitFile(id), { force: true })
    const dir = projectDir(id)
    const meta = readMeta(dir)
    if (meta?.autoStart) writeJson(join(dir, 'project.json'), { ...meta, autoStart: false })   // nor after "Cài bộ công cụ"
    record(id, { type: 'app', text: 'Đã bỏ các tin nhắn đang chờ (bộ công cụ / Git Bash); agent sẽ không tự bắt đầu.' })
  }
  const s = sessions.get(id)
  if (!s?.proc) return
  const p = s.proc
  s.closing = true
  s.quitting = quitting
  const tree = p.pid ? [p.pid, ...descendants(p.pid)] : []
  if (s.status === 'working' || s.status === 'starting') {
    s.driver.interrupt(ioOf(s), 'stop')
  }
  p.stdin?.end()
  const closed = new Promise<void>((r) => { if (p.exitCode !== null || p.signalCode !== null) r(); else p.once('close', () => r()) })
  await Promise.race([closed, new Promise((r) => setTimeout(r, graceMs))])
  await killPids(tree, p.pid)
}

/** Quitting the app: every agent stops, and a turn cut short is resumed at the next start (0.2). */
export function stopAll(): Promise<void> {
  return Promise.all([...sessions.keys()].map((id) => stop(id, 5000, true))).then(() => undefined)
}

// ------------------------------------------------------------------ resuming after a restart (0.2)
// .vidcc/agent_run.json: whether a turn was running and which of the human's messages no turn
// had picked up yet, kept current while the agent runs. Quitting leaves it as it was; a crash
// leaves it as it was by itself. At the next start such a project resumes on its own.
interface RunFile { inTurn: boolean; queued: string[]; pid?: number; sessionId?: string; at?: number; limit?: LimitWait | null }
const runFile = (id: string) => join(projectDir(id), '.vidcc', 'agent_run.json')

function saveRun(id: string, s: Session): void {
  if (s.quitting) return
  try {
    writeJson(runFile(id), {
      inTurn: s.inTurn, queued: s.unconfirmed.filter((m) => !m.app).map((m) => m.text),
      pid: s.proc?.pid, sessionId: s.sessionId, at: Date.now(), limit: limitWaitOf(id)
    } satisfies RunFile)
  } catch { /* project folder gone */ }
}

/** An agent process of this project still running from before the restart (it outlived a crash):
 * stopped with everything it started, so two never work on one session. The pid is only trusted
 * when that process's command line names our session id (pids are reused). */
async function stopOrphan(r: RunFile): Promise<boolean> {
  if (!r.pid || !r.sessionId || !pidAlive(r.pid)) return false
  if (!(commandLine(r.pid) ?? '').includes(r.sessionId)) return false
  await killPids([r.pid, ...descendants(r.pid)], process.platform === 'win32' ? undefined : r.pid)
  return true
}

/** At app start, before anything moves a project folder (3.5): stop the agent processes a crash left
 * running. Returns the projects that had one, for resumeInterrupted to say so. */
export async function stopOrphans(ids: string[]): Promise<Set<string>> {
  const stopped = new Set<string>()
  for (const id of ids) {
    let r: RunFile | null
    try { r = readJson<RunFile | null>(runFile(id), null) } catch { continue }
    if (!r || sessions.get(id)?.proc) continue
    if (await stopOrphan(r).catch(() => false)) stopped.add(id)
  }
  return stopped
}

/** At app start: stop what a crash left running and continue every turn that was cut short. */
export async function resumeInterrupted(ids: string[], stoppedBefore = new Set<string>()): Promise<string[]> {
  const resumed: string[] = []
  for (const id of ids) {
    let r: RunFile | null
    try { r = readJson<RunFile | null>(runFile(id), null) } catch { continue }
    if (!r || sessions.get(id)?.proc) continue
    const orphan = stoppedBefore.has(id) || await stopOrphan(r).catch(() => false)
    const queued = (r.queued ?? []).filter((t) => typeof t === 'string' && t.trim())
    const limit = r.limit?.until ? r.limit : null
    if (!r.inTurn && !queued.length && !limit) continue
    settleStages(id)
    const d = driverOf(id)
    if (limit && !queued.length && limit.until > Date.now()) { // still waiting for the plan's limit (0.3)
      waitForLimit(id, limit)
      record(id, { type: 'app', text: `Agent đang chờ hạn mức ${d.plan} được đặt lại; tự làm tiếp lúc ${when(limit.until)}.` })
      continue
    }
    writeJson(runFile(id), { ...r, inTurn: false, queued: [], limit: null }) // taken: sendMessage records what it sends
    if (limit) addLimitWait(projectDir(id), Date.now() - limit.since)
    const started = !!readJson<{ started?: boolean }>(join(projectDir(id), '.vidcc', 'session.json'), {}).started
    record(id, {
      type: 'app',
      text: !r.inTurn && limit
        ? `Hạn mức ${d.plan} đã được đặt lại trong lúc app đóng. Đang mở lại phiên để agent làm tiếp.`
        : `App đã đóng khi agent đang làm dở${orphan ? ` (đã dừng phiên ${d.name} cũ còn chạy sót)` : ''}. Đang mở lại phiên để agent làm tiếp từ chỗ dừng.`
    })
    if (started) sendMessage(id, !r.inTurn && limit ? limitResumePrompt(queued, d.plan) : resumePrompt(queued), { silent: true })
    else for (const t of queued) sendMessage(id, t, { silent: true }) // no turn ever started: send what was asked
    resumed.push(id)
  }
  return resumed
}

export function resumePrompt(queued: string[]): string {
  return [
    'App VidCC đã đóng (người dùng thoát app hoặc app gặp sự cố) khi bạn đang làm dở lượt trước, nên lượt đó bị ngắt giữa chừng.',
    'Mọi lệnh đang chạy lúc đó, kể cả lệnh chạy nền, đã dừng.',
    'Làm tiếp từ chỗ dừng: đọc lại .vidcc/state.json (công đoạn "interrupted" là bị ngắt giữa chừng) và các file trong work/, output/ để biết đã xong tới đâu,',
    'rồi chạy lại bước đang dở. render.py, assemble.py và fetch_assets.py tự bỏ qua phần đã xong và tự dọn file dở dang. Không làm lại phần đã xong.',
    ...(queued.length ? ['', 'Tin nhắn người dùng gửi trước khi app đóng mà bạn chưa nhận được:', ...queued] : [])
  ].join('\n')
}

// ------------------------------------------------------------------ the plan's usage limit (0.3)
// A turn refused by the plan's usage limit is not an error: the agent waits until the
// limit resets (the time comes with the rate_limit_event), then resumes by itself. The wait is
// kept in agent_run.json "limit", so it survives quitting the app. A message ends it early.
const waits = new Map<string, { timer: ReturnType<typeof setTimeout> | null; w: LimitWait }>()
const RETRY_WITHOUT_RESET_MS = 15 * 60_000

export function limitWaitOf(id: string): LimitWait | null {
  return waits.get(id)?.w ?? null
}

function when(t: number): string {
  const d = new Date(t)
  const sameDay = d.toDateString() === new Date().toDateString()
  return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) + (sameDay ? '' : ` ngày ${d.toLocaleDateString('vi-VN')}`)
}

const WINDOW_NAME: Record<string, string> = { five_hour: 'giới hạn 5 giờ', seven_day: 'giới hạn tuần', seven_day_opus: 'giới hạn tuần của Opus', seven_day_sonnet: 'giới hạn tuần của Sonnet' }

/** Write the wait into agent_run.json (the session's own saveRun does it while one exists). */
function persistLimit(id: string): void {
  const s = sessions.get(id)
  if (s?.quitting) return
  if (s?.proc) return saveRun(id, s)
  try {
    const r = readJson<RunFile | null>(runFile(id), null) ?? { inTurn: false, queued: [] }
    writeJson(runFile(id), { ...r, limit: limitWaitOf(id), at: Date.now() })
  } catch { /* project folder gone */ }
}

const LIMIT_CHECK_MS = 30_000

function waitForLimit(id: string, w: LimitWait): void {
  const old = waits.get(id)
  if (old?.timer) clearTimeout(old.timer)
  const entry: { timer: ReturnType<typeof setTimeout> | null; w: LimitWait } = { timer: null, w }
  // Timers run on a clock that can stop while the PC sleeps, so one long timeout can fire hours
  // late: wake up at least every LIMIT_CHECK_MS and compare with the wall clock instead.
  const arm = () => {
    const left = Math.min(Math.max(0, w.until - Date.now()), LIMIT_CHECK_MS)
    entry.timer = setTimeout(() => (Date.now() < w.until - 1000 ? arm() : resumeAfterLimit(id)), left)
  }
  arm()
  waits.set(id, entry)
  persistLimit(id)
  push({ kind: 'agent-status', projectId: id, status: agentStatus(id) })
}

/** End the wait; `counted` adds the time waited to the project's usage. */
function clearWait(id: string, counted: boolean): void {
  const e = waits.get(id)
  if (!e) return
  if (e.timer) clearTimeout(e.timer)
  waits.delete(id)
  if (counted) { try { addLimitWait(projectDir(id), Date.now() - e.w.since) } catch { /* project folder gone */ } }
  persistLimit(id)
  push({ kind: 'agent-status', projectId: id, status: agentStatus(id) })
}

function resumeAfterLimit(id: string): void {
  if (!waits.has(id)) return
  clearWait(id, true)
  const plan = driverOf(id).plan
  record(id, { type: 'app', text: `Hạn mức ${plan} đã được đặt lại: agent làm tiếp.` })
  sendMessage(id, limitResumePrompt([], plan), { silent: true })
}

/** "Tiếp tục ngay": stop waiting (the human knows the limit is back, or switched plan). */
export function resumeNow(id: string): void {
  if (waits.has(id)) resumeAfterLimit(id)
}

const limitListeners: ((id: string, until: number) => void)[] = []
/** Called when a turn is refused by the plan's usage limit, with when the agent resumes (the Telegram bot, 3.6). */
export function onLimitHit(cb: (id: string, until: number) => void): void { limitListeners.push(cb) }

function onLimit(id: string, s: Session, text: string): void {
  const info = s.limitHit
  const reset = resetTime(info, text)
  const now = Date.now()
  const until = reset && reset > now + 30_000 ? reset + 60_000 : now + RETRY_WITHOUT_RESET_MS
  const type = info?.rateLimitType ?? Object.entries(info?.unifiedWindows ?? {}).find(([, w]) => w.status === 'rejected')?.[0]
  record(id, {
    type: 'system',
    text: `Đã hết hạn mức ${s.driver.plan}${type && WINDOW_NAME[type] ? ` (${WINDOW_NAME[type]})` : ''}. Đây không phải lỗi: agent tạm dừng và tự làm tiếp lúc ${when(until)}${reset ? '' : ' (chưa biết giờ đặt lại, sẽ thử lại)'}. Bạn vẫn có thể nhắn cho agent hoặc bấm “Tiếp tục ngay”.`
  })
  s.status = 'limited'
  waitForLimit(id, { until, type, since: now })
  setTimeout(() => { for (const cb of limitListeners) { try { cb(id, until) } catch (e) { console.error(e) } } }, 0)
}

export function limitResumePrompt(queued: string[], plan = 'gói Claude'): string {
  return [
    `Hạn mức sử dụng ${plan} đã được đặt lại. Lượt trước của bạn dừng giữa chừng vì hết hạn mức.`,
    'Làm tiếp từ chỗ dừng: đọc lại .vidcc/state.json và các file trong work/, output/ để biết đã xong tới đâu, rồi chạy lại bước đang dở. Không làm lại phần đã xong.',
    ...(queued.length ? ['', 'Tin nhắn người dùng gửi trong lúc chờ mà bạn chưa nhận được:', ...queued] : [])
  ].join('\n')
}

/** Agents that are in the middle of something, for the quit confirmation. */
export function busyAgents(): string[] {
  return [...sessions.entries()].filter(([, s]) => s.proc && (s.status === 'working' || s.status === 'starting')).map(([id]) => id)
}

/** Tell the agent about something the human did in the app (H9). Not a message: a note in
 * .vidcc/app_notes.jsonl that toolkit/notes.py hands to the agent at its next prompt or
 * tool result, so it costs no turn, never interrupts, and waits while the agent is stopped. */
export function notifyAgent(id: string, text: string): void {
  const file = join(projectDir(id), '.vidcc', 'app_notes.jsonl')
  let n = 0
  try { n = readFileSync(file, 'utf-8').split('\n').filter(Boolean).length } catch { /* first note */ }
  appendFileSync(file, JSON.stringify({ t: Date.now(), text }) + '\n', 'utf-8')
  record(id, { type: 'app', text: `Ghi cho agent: ${text}`, data: { note: n } })
}

/** The last notes, for a brief that starts a new session (H2). */
function recentNotes(id: string, max = 10): string[] {
  try {
    return readFileSync(join(projectDir(id), '.vidcc', 'app_notes.jsonl'), 'utf-8').split('\n').filter(Boolean).slice(-max)
      .map((l) => { const n = JSON.parse(l) as { t: number; text: string }; return `- ${new Date(n.t).toLocaleString('vi-VN')}: ${n.text}` })
  } catch {
    return []
  }
}

export function kickoffPrompt(id: string): string {
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  if (meta.kind === 'channel-assistant') return assistantKickoff(dir, meta)
  return [
    `Dự án mới: "${meta.name}".`,
    `Thư mục dự án (cwd): ${posix(dir)}. Đầu vào đã nằm trong input/.`,
    ...channelLines(dir),
    '',
    'Yêu cầu của tôi:',
    meta.brief || '(không có mô tả thêm — hãy làm video tài liệu khớp với kịch bản và audio)',
    '',
    `Bàn giao: output/final.mp4 khớp audio${meta.light ? ', kèm bản nhẹ 720p để xem trước' : ''}, thumbnail, mô tả YouTube, báo cáo.`,
    ...(meta.mode === 'auto' ? [
      '',
      'Chế độ TỰ ĐỘNG: tôi không xem và không trả lời trong lúc bạn làm. Làm trọn từ đầu tới bàn giao theo mục "Autonomous mode" trong playbook:',
      'không hỏi, không chờ duyệt, tự quyết và ghi lại quyết định (report.md có mục "## Quyết định tự đưa ra"); không làm được như yêu cầu thì đánh dấu công đoạn failed kèm lý do.',
      `Intro/outro: ${meta.intro || meta.outro ? 'đã chọn sẵn' : 'tôi đã chọn không dùng'}.`
    ] : []),
    'Làm theo playbook VidCC. Báo cáo từng công đoạn bằng state.py. Bắt đầu đi.'
  ].join('\n')
}

// ------------------------------------------------------------------ usage by stage, compaction
/** One model call as it streams: counted for the stage running when it started. A subagent's calls
 * come as one subagentDone. */
function noteCall(id: string, s: Session, call: ModelCall, sub: boolean): void {
  const prev = s.calls.get(call.id)
  s.calls.set(call.id, { stage: prev?.stage ?? currentStage(projectDir(id)), w: call.w, model: call.model })
  if (!sub) s.ctx = call.ctx
}

function takeSplit(s: Session): TurnSplit {
  const split = emptySplit()
  for (const c of s.calls.values()) {
    const x = (split.stages[c.stage] ??= { w: 0, calls: 0 })
    x.w += c.w
    x.calls += 1
    if (c.model) split.calls[c.model] = (split.calls[c.model] ?? 0) + 1
  }
  s.calls.clear()
  return split
}

/** Below this the context is cheap to carry on; above it every later model call re-reads it. */
const COMPACT_MIN_TOKENS = 60_000

/** A turn ended after a stage was finished and the context has grown: compact it before anything else
 * (the files are the source of truth, the next stages need little of what the last ones read). */
function maybeCompact(id: string, s: Session): boolean {
  const dir = projectDir(id)
  if (readMeta(dir)?.kind === 'channel-assistant' || !s.proc || s.closing || s.quitting) return false
  const done = stagesDone(dir)
  if (done <= s.compactedDone || s.ctx < COMPACT_MIN_TOKENS) return false
  s.compactedDone = done
  s.compacting = true
  record(id, { type: 'app', text: `Một công đoạn vừa xong: nén ngữ cảnh của agent (${Math.round(s.ctx / 1000)}k token) để các lượt sau rẻ hơn.` })
  const pending = s.driver.compact(ioOf(s), s.sessionId)
  if (pending === null) { s.compacting = false; return false }
  s.unconfirmed.push({ text: pending, app: true, retried: false })
  saveRun(id, s)
  return true
}

// ------------------------------------------------------------------ the CLI's events
function short(v: unknown, n = 160): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? s.slice(0, n) + '…' : s
}

function handleLine(id: string, s: Session, line: string) {
  for (const ev of s.driver.parse(line, ioOf(s))) handleEvent(id, s, ev)
}

function handleEvent(id: string, s: Session, ev: AgentEvent) {
  switch (ev.kind) {
    case 'turnStarted':
      s.unconfirmed.shift() // a turn started: the oldest queued message reached the CLI
      s.inTurn = true
      s.limitHit = null
      saveRun(id, s)
      if (ev.data) s.sessionData = { ...s.sessionData, ...ev.data }
      saveSession(projectDir(id), s, true)
      setStatus(id, s, 'working')
      record(id, { type: 'system', text: `Phiên ${s.driver.name} sẵn sàng · ${ev.model}`, data: { session: ev.session } })
      break
    case 'retry':
      record(id, { type: 'system', text: ev.text })
      if (ev.limited && s.status === 'working') setStatus(id, s, 'limited')
      break
    case 'compacted':
      try { addCompaction(projectDir(id)) } catch { /* project folder gone */ }
      record(id, { type: 'system', text: `Đã nén ngữ cảnh của agent${ev.preTokens ? ` (${Math.round(ev.preTokens / 1000)}k token trước khi nén)` : ''}${ev.auto ? ` — ${s.driver.name} tự nén` : ''}.` })
      break
    case 'subagentDone':
      // its tokens count for the stage running now
      if (ev.tokens) s.calls.set(ev.key, { stage: currentStage(projectDir(id)), w: ev.tokens, model: '' })
      record(id, { type: 'system', text: `Subagent xong (${ev.status}): ${Math.round(ev.tokens / 1000)}k token${ev.toolUses != null ? `, ${ev.toolUses} lệnh` : ''}, ${Math.round(ev.durationMs / 1000)} s.` })
      break
    case 'notice':
      record(id, { type: 'system', text: ev.text })
      break
    case 'rateLimit':
      noteLimits(ev.info, s.driver.kind)
      try { addLimitUse(projectDir(id), ev.info) } catch { /* project folder gone */ }
      if (ev.info.status === 'rejected') s.limitHit = ev.info
      break
    case 'modelCall':
      if (s.status === 'limited' && !waits.has(id)) setStatus(id, s, 'working') // a 429 retry went through
      if (ev.call) noteCall(id, s, ev.call, ev.sub)
      break
    case 'text':
      record(id, { type: 'assistant', text: ev.text })
      break
    case 'toolUse':
      record(id, { type: 'tool_use', tool: ev.tool, toolId: ev.toolId, text: ev.text })
      break
    case 'toolResult':
      record(id, { type: 'tool_result', toolId: ev.toolId, isError: ev.isError, text: ev.text })
      break
    case 'resumeLost':
      s.resumeLost = true // handled when the process closes: a new session takes the waiting messages
      break
    case 'turnEnded': {
      const humanWaiting = s.unconfirmed.some((x) => !x.app) // sent during the turn (read by it, or its own turn next)
      s.unconfirmed = [] // the turn ended: everything queued before it was read
      s.inTurn = false
      try { addTurn(projectDir(id), ev.numTurns, ev.durationMs, ev.use, ev.models, takeSplit(s)) } catch { /* project folder gone */ }
      const limited = !!s.limitHit || ev.limited
      if (s.compacting) {
        // the app's compaction, not a turn of the agent's: the turn before it ends now
        s.compacting = false
        if (!limited) {
          saveRun(id, s)
          if (ev.isError) record(id, { type: 'system', text: `Không nén được ngữ cảnh: ${short(ev.text, 300)}` })
          setStatus(id, s, 'idle')
          if (!humanWaiting) turnEnded(id)
          break
        }
      }
      if (limited) {
        onLimit(id, s, ev.text)
        s.limitHit = null
        saveRun(id, s)
        break
      }
      saveRun(id, s)
      const cost = ev.use.costUsd ? ` · ~$${ev.use.costUsd.toFixed(2)} nếu tính theo giá API` : ''
      const dur = ev.durationMs ? ` · ${Math.round(ev.durationMs / 1000)} s` : ''
      record(id, {
        type: 'result', isError: ev.isError,
        text: (ev.isError ? `Lượt kết thúc với lỗi: ${ev.subtype} ${short(ev.text, 400)}` : ev.interrupted ? 'Đã dừng lượt theo yêu cầu' : 'Agent đã xong lượt này') + dur + cost
      })
      if (!ev.isError && !humanWaiting && maybeCompact(id, s)) break // turnEnded once it is done
      setStatus(id, s, ev.isError ? 'error' : 'idle')
      turnEnded(id)
      break
    }
  }
}
