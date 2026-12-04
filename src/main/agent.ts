// Drives the locally installed Claude Code CLI (the user's Pro/Max login) in
// bidirectional stream-json mode: one long-lived process per project, user
// messages written to stdin, every event parsed into the activity feed.
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentStatus, FeedEvent } from '@shared/types'
import { push } from './bus'
import { descendants, killPids, spawnTree } from './proctree'
import { playbookFile, posix, quoteArg, resolveExe, skillsDir, toolEnv, toolkitDir, toolkitReady } from './env'
import { getSettings } from './settings'
import { agentSettingsFile } from './guard'
import { projectDir, readJson, readMeta, writeJson } from './projects'

const ALLOWED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite']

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
}

interface Pending { text: string; app: boolean; retried: boolean }

const sessions = new Map<string, Session>()

export function agentStatus(id: string): AgentStatus {
  return sessions.get(id)?.status ?? 'stopped'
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
    '--append-system-prompt-file', playbookFile(),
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

function ensureProcess(id: string): Session {
  let s = sessions.get(id)
  if (s?.proc) return s
  const dir = projectDir(id)
  const saved = readJson<{ sessionId?: string; started?: boolean }>(join(dir, '.vidcc', 'session.json'), {})
  if (!s) {
    s = { proc: null, status: 'stopped', buf: '', sessionId: saved.sessionId || randomUUID(), stderr: '', supportsPromptsNone: true, unconfirmed: [], closing: false, resumeLost: false }
    sessions.set(id, s)
  }
  const resume = !!saved.started
  try { installSkills(dir) } catch (e) { record(id, { type: 'system', text: `Không chép được skills: ${(e as Error).message}` }) }
  const { cmd, shell } = resolveClaude()
  const args = buildArgs(id, s, resume)
  setStatus(id, s, 'starting')
  const proc = spawnTree(cmd, shell ? args.map(quoteArg) : args, {
    cwd: dir, env: toolEnv(), windowsHide: true, shell, stdio: ['pipe', 'pipe', 'pipe']
  })
  s.proc = proc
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
    const lost = s!.unconfirmed
    s!.unconfirmed = []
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
// libraries and could try to pip-install them into the user's own Python. What it was asked
// waits in .vidcc/toolkit_wait.json (kept across app restarts) and goes out, in order, as soon
// as "Cài bộ công cụ" succeeds.
const waitFile = (id: string) => join(projectDir(id), '.vidcc', 'toolkit_wait.json')
const waiting = (id: string): string[] => readJson<string[]>(waitFile(id), [])

export function toolkitInstalled(projectIds: string[]): void {
  for (const id of projectIds) {
    const texts = waiting(id)
    if (!texts.length) continue
    rmSync(waitFile(id), { force: true })
    for (const text of texts) sendMessage(id, text, { silent: true })
  }
}

export function sendMessage(id: string, text: string, opts: { silent?: boolean; app?: boolean; retried?: boolean } = {}): void {
  if (!toolkitReady() && !sessions.get(id)?.proc) {
    if (!opts.silent) record(id, { type: 'user', text })
    const q = [...waiting(id), text]
    writeJson(waitFile(id), q)
    if (q.length === 1) record(id, { type: 'app', text: 'Agent đang chờ bộ công cụ Python: vào Cài đặt → “Cài bộ công cụ”. Cài xong agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.' })
    return
  }
  const s = ensureProcess(id)
  if (!opts.silent) record(id, { type: 'user', text })
  // Queued even if this write fails: the process is about to close and 'close' re-sends it.
  s.unconfirmed.push({ text, app: !!opts.app, retried: !!opts.retried })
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
export async function stop(id: string, graceMs = 5000): Promise<void> {
  if (waiting(id).length) {
    rmSync(waitFile(id), { force: true })
    const dir = projectDir(id)
    const meta = readMeta(dir)
    if (meta?.autoStart) writeJson(join(dir, 'project.json'), { ...meta, autoStart: false })   // nor after "Cài bộ công cụ"
    record(id, { type: 'app', text: 'Đã bỏ các tin nhắn đang chờ bộ công cụ; agent sẽ không tự bắt đầu.' })
  }
  const s = sessions.get(id)
  if (!s?.proc) return
  const p = s.proc
  s.closing = true
  const tree = p.pid ? [p.pid, ...descendants(p.pid)] : []
  if (s.status === 'working' || s.status === 'starting') {
    write(s, { type: 'control_request', request_id: `stop_${Date.now()}`, request: { subtype: 'interrupt' } })
  }
  p.stdin?.end()
  const closed = new Promise<void>((r) => { if (p.exitCode !== null || p.signalCode !== null) r(); else p.once('close', () => r()) })
  await Promise.race([closed, new Promise((r) => setTimeout(r, graceMs))])
  await killPids(tree, p.pid)
}

export function stopAll(): Promise<void> {
  return Promise.all([...sessions.keys()].map((id) => stop(id))).then(() => undefined)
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
  return [
    `Dự án mới: "${meta.name}".`,
    `Thư mục dự án (cwd): ${posix(dir)}. Đầu vào đã nằm trong input/.`,
    '',
    'Yêu cầu của tôi:',
    meta.brief || '(không có mô tả thêm — hãy làm video tài liệu khớp với kịch bản và audio)',
    '',
    `Bàn giao: output/final.mp4 khớp audio${meta.light ? ', kèm bản nhẹ 720p để xem trước' : ''}, thumbnail, mô tả YouTube, báo cáo.`,
    'Làm theo playbook VidCC. Báo cáo từng công đoạn bằng state.py. Bắt đầu đi.'
  ].join('\n')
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
        writeJson(join(projectDir(id), '.vidcc', 'session.json'), { sessionId: s.sessionId, started: true })
        setStatus(id, s, 'working')
        record(id, { type: 'system', text: `Phiên Claude Code sẵn sàng · ${m.model ?? ''}`, data: { session: m.session_id } })
      } else if (m.subtype === 'api_retry') {
        record(id, { type: 'system', text: `API thử lại lần ${m.attempt}/${m.max_retries} (${m.error})` })
      } else if (m.subtype === 'permission_denied' || m.subtype === 'compact_boundary') {
        record(id, { type: 'system', text: `${m.subtype}: ${short(m, 300)}` })
      }
      break
    case 'assistant': {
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
      s.unconfirmed = [] // the turn ended: everything queued before it was read
      const cost = typeof m.total_cost_usd === 'number' ? ` · ~$${m.total_cost_usd.toFixed(2)} (ước tính)` : ''
      const dur = m.duration_ms ? ` · ${Math.round(m.duration_ms / 1000)} s` : ''
      record(id, {
        type: 'result', isError: !!m.is_error,
        text: (m.is_error ? `Lượt kết thúc với lỗi: ${m.subtype ?? ''} ${short(m.result ?? '', 400)}` : 'Agent đã xong lượt này') + dur + cost
      })
      setStatus(id, s, m.is_error ? 'error' : 'idle')
      break
    }
    default:
      break
  }
}
