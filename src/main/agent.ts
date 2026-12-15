// Drives the locally installed Claude Code CLI (the user's Pro/Max login) in
// bidirectional stream-json mode: one long-lived process per project, user
// messages written to stdin, every event parsed into the activity feed.
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentStatus, FeedEvent, LimitWait, ProjectMeta } from '@shared/types'
import { push } from './bus'
import { commandLine, descendants, killPids, spawnTree } from './proctree'
import { channelPlaybookFile, gitBashProblem, playbookFile, posix, quoteArg, resolveExe, skillsDir, subagentsDir, toolEnv, toolkitDir, toolkitReady } from './env'
import { getSettings } from './settings'
import { agentSettingsFile } from './guard'
import { projectDir, readJson, readMeta, settleStages, writeJson } from './projects'
import { pidAlive } from './locks'
import { addCompaction, addLimitUse, addLimitWait, addTurn, currentStage, diffUse, emptySplit, noteLimits, perModel, resetTime, stagesDone, sumModels, type RateInfo, type TurnSplit, type TurnUse } from './usage'

// Agent (Task in older Claude Code): the vidcc-reviewer subagent looks at pictures outside the main context
const ALLOWED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite', 'Agent', 'Task']

interface Session {
  proc: ChildProcess | null
  status: AgentStatus
  buf: string
  sessionId: string
  stderr: string
  supportsPromptsNone: boolean
  /** Messages written to Claude Code that no turn has picked up yet: if the process dies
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
  /** Claude Code's usage figures are per process: the totals at the last result, to take each turn's share. */
  cum: TurnUse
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
/** Called after a turn ends (idle or error, not a limit wait) or Claude Code exits on its own. */
export function onTurnEnd(cb: (id: string) => void): void { turnEndListeners.push(cb) }
function turnEnded(id: string): void {
  setTimeout(() => { for (const cb of turnEndListeners) { try { cb(id) } catch (e) { console.error(e) } } }, 0)
}

/** A Claude Code process is running for the project (whatever its turn is doing). */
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
function resolveClaude(): { cmd: string; shell: boolean } {
  return resolveExe(getSettings().claudePath || 'claude')
}

function buildArgs(id: string, s: Session, resume: boolean): string[] {
  const st = getSettings()
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--append-system-prompt-file', readMeta(projectDir(id))?.kind === 'channel-assistant' ? channelPlaybookFile() : playbookFile(),
    '--add-dir', toolkitDir(),
    '--permission-mode', st.permissionMode || 'acceptEdits',
    '--settings', agentSettingsFile(),   // deny rules + guard hook: no access to credentials (H5)
    '--allowedTools', ALLOWED_TOOLS.join(',')
  ]
  if (s.supportsPromptsNone) args.push('--permission-prompts', 'none')
  const meta = readMeta(projectDir(id))
  const model = meta?.model || st.model
  if (model) args.push('--model', model)
  if (st.effort) args.push('--effort', st.effort)
  args.push(...(resume ? ['--resume', s.sessionId] : ['--session-id', s.sessionId]))
  return args
}

/** Copy the bundled skills into <project>/.claude/skills so Claude Code discovers them
 * (refreshed on every start, so app updates reach existing projects). */
function installSkills(dir: string): void {
  if (!existsSync(skillsDir())) return
  const dest = join(dir, '.claude', 'skills')
  mkdirSync(dest, { recursive: true })
  cpSync(skillsDir(), dest, { recursive: true, force: true })
}

/** Install the production agent's subagents into <project>/.claude/agents, with the reviewer's model from
 * Settings (refreshed on every start, like the skills). The channel assistant gets none. */
function installSubagents(dir: string): void {
  if (!existsSync(subagentsDir()) || readMeta(dir)?.kind === 'channel-assistant') return
  const dest = join(dir, '.claude', 'agents')
  mkdirSync(dest, { recursive: true })
  const model = (getSettings().reviewModel || 'sonnet').replace(/[^\w.\-\[\]]/g, '') || 'sonnet'
  for (const f of readdirSync(subagentsDir()).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(join(subagentsDir(), f), 'utf-8').replace('{{REVIEW_MODEL}}', model)
    writeFileSync(join(dest, f), text, 'utf-8')
  }
}

function ensureProcess(id: string): Session {
  let s = sessions.get(id)
  if (s?.proc) return s
  const dir = projectDir(id)
  const saved = readJson<{ sessionId?: string; started?: boolean }>(join(dir, '.vidcc', 'session.json'), {})
  if (!s) {
    s = {
      proc: null, status: 'stopped', buf: '', sessionId: saved.sessionId || randomUUID(), stderr: '', supportsPromptsNone: true,
      unconfirmed: [], closing: false, resumeLost: false, inTurn: false, quitting: false, limitHit: null, cum: sumModels({}),
      calls: new Map(), ctx: 0, compacting: false, compactedDone: 0
    }
    sessions.set(id, s)
  }
  const resume = !!saved.started
  try { installSkills(dir) } catch (e) { record(id, { type: 'system', text: `Không chép được skills: ${(e as Error).message}` }) }
  try { installSubagents(dir) } catch (e) { record(id, { type: 'system', text: `Không chép được subagent: ${(e as Error).message}` }) }
  const { cmd, shell } = resolveClaude()
  const args = buildArgs(id, s, resume)
  setStatus(id, s, 'starting')
  const proc = spawnTree(cmd, shell ? args.map(quoteArg) : args, {
    cwd: dir, env: { ...toolEnv(), VIDCC_MODE: readMeta(dir)?.mode ?? 'guided' }, windowsHide: true, shell, stdio: ['pipe', 'pipe', 'pipe']
  })
  s.proc = proc
  s.inTurn = false
  s.cum = sumModels({})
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
  // Claude Code stopped reading (it is exiting): a write gives EPIPE. Without this listener
  // that error is uncaught and Electron freezes on an error dialog. The exit is handled in 'close'.
  proc.stdin!.on('error', () => { /* see 'close' */ })
  proc.on('error', (e) => {
    if (s!.proc !== proc) return
    s!.proc = null
    record(id, { type: 'error', text: `Không chạy được Claude Code: ${e.message}. Kiểm tra mục Cài đặt.` })
    for (const m of s!.unconfirmed.filter((m) => !m.app)) notDelivered(id, m, e.message)
    s!.unconfirmed = []
    setStatus(id, s!, 'error')
  })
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
    if (s!.resumeLost || /No conversation found with session ID/i.test(err)) {
      s!.resumeLost = false
      startFreshSession(id, s!, lost.filter((m) => !m.app))
      return
    }
    if (code && /unknown option.*permission-prompts/i.test(err) && s!.supportsPromptsNone) {
      s!.supportsPromptsNone = false // older Claude Code: retry without the flag
      record(id, { type: 'system', text: 'Claude Code bản cũ: chạy lại không có --permission-prompts.' })
      setStatus(id, s!, 'stopped')
      for (const m of lost) sendMessage(id, m.text, { silent: true, app: m.app, retried: m.retried })
      return
    }
    // The human's messages that no turn picked up: send them again once, then report.
    const mine = wanted ? [] : lost.filter((m) => !m.app)
    for (const m of mine.filter((m) => m.retried)) notDelivered(id, m, `Claude Code dừng hai lần liên tiếp trước khi nhận tin. ${err.slice(-300)}`)
    const again = mine.filter((m) => !m.retried)
    if (again.length) {
      record(id, { type: 'system', text: `Claude Code dừng (mã ${code ?? '?'}) trước khi nhận ${again.length} tin nhắn của bạn; đang khởi động lại và gửi lại…` })
      setStatus(id, s!, 'starting')
      setTimeout(() => { for (const m of again) sendMessage(id, m.text, { silent: true, retried: true }) }, 1000)
      return
    }
    if (code && code !== 143) {
      record(id, { type: 'error', text: `Claude Code dừng (mã ${code}). ${err.slice(-800)}` })
      setStatus(id, s!, 'error')
    } else {
      setStatus(id, s!, 'stopped')
    }
    if (!wanted) turnEnded(id)
  })
  return s
}

/** Claude Code has no conversation for our session id any more: open a new session for the
 * project and brief it from the files, the original request and the recent conversation (H2),
 * then hand it the messages that were waiting. */
function startFreshSession(id: string, s: Session, waiting: Pending[]): void {
  const dir = projectDir(id)
  s.sessionId = randomUUID()
  writeJson(join(dir, '.vidcc', 'session.json'), { sessionId: s.sessionId, started: false })
  record(id, { type: 'app', text: 'Phiên Claude Code cũ không mở lại được (thư mục dự án đã được di chuyển, phiên quá cũ đã bị dọn, hoặc đang ở máy khác). Đã mở phiên mới: agent đọc lại trạng thái dự án và hội thoại gần đây để làm tiếp, không làm lại phần đã xong.' })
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

/** Write one line to Claude Code; false if it no longer reads (exited or exiting). */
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

/** What keeps the agent from starting on this machine, said to the human, or null. */
export function startBlocker(): string | null {
  if (!toolkitReady()) return 'Agent đang chờ bộ công cụ Python: vào Cài đặt → “Cài bộ công cụ”. Cài xong agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.'
  const gb = gitBashProblem()
  if (gb) return `Agent đang chờ Git Bash. ${gb} Có Git Bash rồi agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.`
  return null
}

/** Send what waited for the toolkit / Git Bash, if nothing blocks the start any more. */
export function releaseWaiting(projectIds: string[]): void {
  if (startBlocker()) return
  for (const id of projectIds) {
    const texts = waiting(id)
    if (!texts.length) continue
    rmSync(waitFile(id), { force: true })
    for (const text of texts) sendMessage(id, text, { silent: true })
  }
}

export function sendMessage(id: string, text: string, opts: { silent?: boolean; app?: boolean; retried?: boolean } = {}): void {
  clearWait(id, true) // the human (or the app) goes on now: if the limit still holds, the turn says so again
  const blocked = sessions.get(id)?.proc ? null : startBlocker()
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
  write(s, { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: s.sessionId })
  if (s.status !== 'working') setStatus(id, s, 'working')
}

export function interrupt(id: string): void {
  const s = sessions.get(id)
  if (!s?.proc) return
  write(s, { type: 'control_request', request_id: `int_${Date.now()}`, request: { subtype: 'interrupt' } })
  record(id, { type: 'app', text: 'Đã yêu cầu agent dừng lượt hiện tại.' })
}

/** "Tắt agent" / quitting: end the turn cleanly (interrupt, so Claude Code saves the session),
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
    write(s, { type: 'control_request', request_id: `stop_${Date.now()}`, request: { subtype: 'interrupt' } })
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

/** A Claude Code of this project still running from before the restart (it outlived a crash):
 * stopped with everything it started, so two never work on one session. The pid is only trusted
 * when that process's command line names our session id (pids are reused). */
async function stopOrphan(r: RunFile): Promise<boolean> {
  if (!r.pid || !r.sessionId || !pidAlive(r.pid)) return false
  if (!(commandLine(r.pid) ?? '').includes(r.sessionId)) return false
  await killPids([r.pid, ...descendants(r.pid)], process.platform === 'win32' ? undefined : r.pid)
  return true
}

/** At app start, before anything moves a project folder (3.5): stop the Claude Code processes a crash left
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
    if (limit && !queued.length && limit.until > Date.now()) { // still waiting for the plan's limit (0.3)
      waitForLimit(id, limit)
      record(id, { type: 'app', text: `Agent đang chờ hạn mức gói Claude được đặt lại; tự làm tiếp lúc ${when(limit.until)}.` })
      continue
    }
    writeJson(runFile(id), { ...r, inTurn: false, queued: [], limit: null }) // taken: sendMessage records what it sends
    if (limit) addLimitWait(projectDir(id), Date.now() - limit.since)
    const started = !!readJson<{ started?: boolean }>(join(projectDir(id), '.vidcc', 'session.json'), {}).started
    record(id, {
      type: 'app',
      text: !r.inTurn && limit
        ? 'Hạn mức gói Claude đã được đặt lại trong lúc app đóng. Đang mở lại phiên để agent làm tiếp.'
        : `App đã đóng khi agent đang làm dở${orphan ? ' (đã dừng phiên Claude Code cũ còn chạy sót)' : ''}. Đang mở lại phiên để agent làm tiếp từ chỗ dừng.`
    })
    if (started) sendMessage(id, !r.inTurn && limit ? limitResumePrompt(queued) : resumePrompt(queued), { silent: true })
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
// A turn refused by the Claude plan's usage limit is not an error: the agent waits until the
// limit resets (the time comes with the rate_limit_event), then resumes by itself. The wait is
// kept in agent_run.json "limit", so it survives quitting the app. A message ends it early.
const waits = new Map<string, { timer: ReturnType<typeof setTimeout> | null; w: LimitWait }>()
const RETRY_WITHOUT_RESET_MS = 15 * 60_000
/** Claude Code's own words when the plan refuses a turn (the rate_limit_event is the main signal). */
const LIMIT_TEXT = /usage limit reached|hit your (?:\w+ )?limit|out of (?:extra )?usage|limit will reset|claude ai usage limit/i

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
  record(id, { type: 'app', text: 'Hạn mức gói Claude đã được đặt lại: agent làm tiếp.' })
  sendMessage(id, limitResumePrompt([]), { silent: true })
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
    text: `Đã hết hạn mức gói Claude${type && WINDOW_NAME[type] ? ` (${WINDOW_NAME[type]})` : ''}. Đây không phải lỗi: agent tạm dừng và tự làm tiếp lúc ${when(until)}${reset ? '' : ' (chưa biết giờ đặt lại, sẽ thử lại)'}. Bạn vẫn có thể nhắn cho agent hoặc bấm “Tiếp tục ngay”.`
  })
  s.status = 'limited'
  waitForLimit(id, { until, type, since: now })
  setTimeout(() => { for (const cb of limitListeners) { try { cb(id, until) } catch (e) { console.error(e) } } }, 0)
}

export function limitResumePrompt(queued: string[]): string {
  return [
    'Hạn mức sử dụng gói Claude đã được đặt lại. Lượt trước của bạn dừng giữa chừng vì hết hạn mức.',
    'Làm tiếp từ chỗ dừng: đọc lại .vidcc/state.json và các file trong work/, output/ để biết đã xong tới đâu, rồi chạy lại bước đang dở. Không làm lại phần đã xong.',
    ...(queued.length ? ['', 'Tin nhắn người dùng gửi trong lúc chờ mà bạn chưa nhận được:', ...queued] : [])
  ].join('\n')
}

/** Agents that are in the middle of something, for the quit confirmation. */
export function busyAgents(): string[] {
  return [...sessions.entries()].filter(([, s]) => s.proc && (s.status === 'working' || s.status === 'starting')).map(([id]) => id)
}

/** Tell the agent about something the human did in the app (H9). Not a message: a note in
 * .vidcc/app_notes.jsonl that toolkit/notes.py hands to Claude Code at the agent's next prompt or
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
/** One model call as it streams (an assistant event; a call with several blocks repeats its id):
 * counted for the stage running when it started. A subagent's calls come as one task_notification. */
function noteCall(id: string, s: Session, m: Record<string, any>): void {
  const u = m.message?.usage
  const mid = m.message?.id
  if (!u || !mid) return
  const ctx = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0)
  const prev = s.calls.get(mid)
  s.calls.set(mid, { stage: prev?.stage ?? currentStage(projectDir(id)), w: ctx + (Number(u.output_tokens) || 0), model: String(m.message?.model ?? '') })
  if (!m.parent_tool_use_id) s.ctx = ctx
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
const COMPACT_PROMPT = '/compact Keep: the brief and every instruction and decision of the human, the channel\'s rules that ' +
  'matter for the stages still to do, the decisions you made and why, open problems, and exactly what comes next. ' +
  'Drop tool outputs, file contents and images: the project files hold them, read them again when needed.'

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
  s.unconfirmed.push({ text: COMPACT_PROMPT, app: true, retried: false })
  saveRun(id, s)
  write(s, { type: 'user', message: { role: 'user', content: COMPACT_PROMPT }, parent_tool_use_id: null, session_id: s.sessionId })
  return true
}

// ------------------------------------------------------------------ stream parsing
function short(v: unknown, n = 160): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? s.slice(0, n) + '…' : s
}

function describeTool(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'Bash': return String(input.description || '') + (input.command ? `\n$ ${short(input.command, 400)}` : '')
    case 'Read': case 'Write': case 'Edit': return String(input.file_path || '')
    case 'Glob': case 'Grep': return String(input.pattern || '')
    case 'WebFetch': return String(input.url || '')
    case 'WebSearch': return String(input.query || '')
    case 'Agent': case 'Task': return `${String(input.subagent_type || 'subagent')}: ${String(input.description || '')}\n${short(input.prompt, 400)}`
    case 'TodoWrite': {
      const todos = (input.todos as { content: string; status: string }[]) || []
      return todos.map((t) => `${t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '▶' : '·'} ${t.content}`).join('\n')
    }
    default: return short(input, 300)
  }
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((c: { type?: string; text?: string }) => (c.type === 'text' ? c.text : c.type === 'image' ? '[ảnh]' : '')).join('\n')
  }
  return ''
}

function handleLine(id: string, s: Session, line: string) {
  let m: Record<string, any>
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  switch (m.type) {
    case 'system':
      if (m.subtype === 'init') {
        s.unconfirmed.shift() // a turn started: the oldest queued message reached Claude Code
        s.inTurn = true
        s.limitHit = null
        saveRun(id, s)
        writeJson(join(projectDir(id), '.vidcc', 'session.json'), { sessionId: s.sessionId, started: true })
        setStatus(id, s, 'working')
        record(id, { type: 'system', text: `Phiên Claude Code sẵn sàng · ${m.model ?? ''}`, data: { session: m.session_id } })
      } else if (m.subtype === 'api_retry') {
        if (m.error_status === 429 || /rate.?limit/i.test(String(m.error ?? ''))) {
          // Claude Code waits and retries by itself: a pause, not an error
          const sec = Math.round(Number(m.retry_delay_ms ?? 0) / 1000)
          record(id, { type: 'system', text: `Đang chờ hạn mức (429): Claude Code tự thử lại${sec ? ` sau ${sec} s` : ''} (lần ${m.attempt}/${m.max_retries}).` })
          if (s.status === 'working') setStatus(id, s, 'limited')
        } else {
          record(id, { type: 'system', text: `API thử lại lần ${m.attempt}/${m.max_retries} (${m.error})` })
        }
      } else if (m.subtype === 'compact_boundary') {
        const meta = m.compact_metadata ?? {}
        const pre = Number(meta.pre_tokens) || 0
        try { addCompaction(projectDir(id)) } catch { /* project folder gone */ }
        record(id, { type: 'system', text: `Đã nén ngữ cảnh của agent${pre ? ` (${Math.round(pre / 1000)}k token trước khi nén)` : ''}${meta.trigger === 'auto' ? ' — Claude Code tự nén' : ''}.` })
      } else if (m.subtype === 'task_notification' && m.usage) {
        // a subagent finished (its own model calls do not stream here): its tokens count for the stage running now
        const tokens = Number(m.usage.total_tokens) || 0
        if (tokens) s.calls.set(`task:${m.task_id}`, { stage: currentStage(projectDir(id)), w: tokens, model: '' })
        record(id, { type: 'system', text: `Subagent xong (${m.status ?? ''}): ${Math.round(tokens / 1000)}k token, ${Number(m.usage.tool_uses) || 0} lệnh, ${Math.round((Number(m.usage.duration_ms) || 0) / 1000)} s.` })
      } else if (m.subtype === 'permission_denied') {
        record(id, { type: 'system', text: `${m.subtype}: ${short(m, 300)}` })
      }
      break
    case 'rate_limit_event': {
      const info = m.rate_limit_info as RateInfo | undefined
      if (info) {
        noteLimits(info)
        try { addLimitUse(projectDir(id), info) } catch { /* project folder gone */ }
        if (info.status === 'rejected') s.limitHit = info
      }
      break
    }
    case 'assistant': {
      if (s.status === 'limited' && !waits.has(id)) setStatus(id, s, 'working') // a 429 retry went through
      noteCall(id, s, m)
      if (m.parent_tool_use_id) break // subagent internals: keep the feed readable
      for (const b of m.message?.content ?? []) {
        if (b.type === 'text' && b.text?.trim()) record(id, { type: 'assistant', text: b.text })
        else if (b.type === 'tool_use') record(id, { type: 'tool_use', tool: b.name, toolId: b.id, text: describeTool(b.name, b.input || {}) })
      }
      break
    }
    case 'user': {
      if (m.parent_tool_use_id) break
      const content = m.message?.content
      if (!Array.isArray(content)) break
      for (const b of content) {
        if (b.type === 'tool_result') {
          const t = toolResultText(b.content).replace(/^@@vidcc .*$/gm, '').trim()
          record(id, { type: 'tool_result', toolId: b.tool_use_id, isError: !!b.is_error, text: t.length > 1500 ? t.slice(0, 1500) + '\n…' : t })
        }
      }
      break
    }
    case 'result': {
      if (m.startup_failure_reason === 'resume_target_not_found') {
        s.resumeLost = true // handled when the process closes: a new session takes the waiting messages
        break
      }
      const humanWaiting = s.unconfirmed.some((x) => !x.app) // sent during the turn (read by it, or its own turn next)
      s.unconfirmed = [] // the turn ended: everything queued before it was read
      s.inTurn = false
      // usage (0.3): Claude Code reports totals per process; model_usage_since_last_result is this turn's share
      const totals = m.modelUsage ? sumModels(m.modelUsage) : null
      const turn = m.model_usage_since_last_result ? sumModels(m.model_usage_since_last_result) : totals ? diffUse(totals, s.cum) : sumModels({})
      if (totals) s.cum = totals
      const models = m.model_usage_since_last_result ? perModel(m.model_usage_since_last_result) : {}
      try { addTurn(projectDir(id), Number(m.num_turns) || 0, Number(m.duration_ms) || 0, turn, models, takeSplit(s)) } catch { /* project folder gone */ }
      const text = String(m.result ?? '')
      const limited = !!s.limitHit || m.api_error_status === 429 || (LIMIT_TEXT.test(text) && (m.is_error || text.length < 200))
      if (s.compacting) {
        // the app's /compact, not a turn of the agent's: the turn before it ends now
        s.compacting = false
        if (!limited) {
          saveRun(id, s)
          if (m.is_error) record(id, { type: 'system', text: `Không nén được ngữ cảnh: ${short(text, 300)}` })
          setStatus(id, s, 'idle')
          if (!humanWaiting) turnEnded(id)
          break
        }
      }
      if (limited) {
        onLimit(id, s, text)
        s.limitHit = null
        saveRun(id, s)
        break
      }
      saveRun(id, s)
      const cost = turn.costUsd ? ` · ~$${turn.costUsd.toFixed(2)} nếu tính theo giá API` : ''
      const dur = m.duration_ms ? ` · ${Math.round(m.duration_ms / 1000)} s` : ''
      record(id, {
        type: 'result', isError: !!m.is_error,
        text: (m.is_error ? `Lượt kết thúc với lỗi: ${m.subtype ?? ''} ${short(m.result ?? '', 400)}` : 'Agent đã xong lượt này') + dur + cost
      })
      if (!m.is_error && !humanWaiting && maybeCompact(id, s)) break // turnEnded once it is done
      setStatus(id, s, m.is_error ? 'error' : 'idle')
      turnEnded(id)
      break
    }
    default:
      break
  }
}
