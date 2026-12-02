// Drives the locally installed Claude Code CLI (the user's Pro/Max login) in
// bidirectional stream-json mode: one long-lived process per project, user
// messages written to stdin, every event parsed into the activity feed.
import { ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentStatus, FeedEvent } from '@shared/types'
import { push } from './bus'
import { playbookFile, posix, toolEnv, toolkitDir } from './env'
import { getSettings } from './settings'
import { projectDir, readJson, readMeta, writeJson } from './projects'

const isWin = process.platform === 'win32'
const ALLOWED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite']

interface Session {
  proc: ChildProcess | null
  status: AgentStatus
  buf: string
  sessionId: string
  stderr: string
  supportsPromptsNone: boolean
  lastMessage: string | null
}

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
  const p = getSettings().claudePath || 'claude'
  if (!isWin) return { cmd: p, shell: false }
  if (/\.(exe)$/i.test(p)) return { cmd: p, shell: false }
  try {
    const hits = execFileSync('where', [p], { encoding: 'utf-8', windowsHide: true }).split(/\r?\n/).filter(Boolean)
    const exe = hits.find((h) => /\.exe$/i.test(h))
    if (exe) return { cmd: exe, shell: false }
    const cmd = hits.find((h) => /\.(cmd|bat)$/i.test(h))
    if (cmd) return { cmd, shell: true }
  } catch {
    /* fall through */
  }
  return { cmd: p, shell: true }
}

const quote = (a: string) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)

function buildArgs(id: string, s: Session, resume: boolean): string[] {
  const st = getSettings()
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--append-system-prompt-file', playbookFile(),
    '--add-dir', toolkitDir(),
    '--permission-mode', st.permissionMode || 'acceptEdits',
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

function ensureProcess(id: string): Session {
  let s = sessions.get(id)
  if (s?.proc) return s
  const dir = projectDir(id)
  const saved = readJson<{ sessionId?: string; started?: boolean }>(join(dir, '.vidcc', 'session.json'), {})
  if (!s) {
    s = { proc: null, status: 'stopped', buf: '', sessionId: saved.sessionId || randomUUID(), stderr: '', supportsPromptsNone: true, lastMessage: null }
    sessions.set(id, s)
  }
  const resume = !!saved.started
  const { cmd, shell } = resolveClaude()
  const args = buildArgs(id, s, resume)
  setStatus(id, s, 'starting')
  const proc = spawn(cmd, shell ? args.map(quote) : args, {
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
  proc.on('error', (e) => {
    record(id, { type: 'error', text: `Không chạy được Claude Code: ${e.message}. Kiểm tra mục Cài đặt.` })
    s!.proc = null
    setStatus(id, s!, 'error')
  })
  proc.on('close', (code) => {
    const err = s!.stderr.trim()
    s!.proc = null
    if (code && /unknown option.*permission-prompts/i.test(err) && s!.supportsPromptsNone) {
      s!.supportsPromptsNone = false // older Claude Code: retry without the flag
      record(id, { type: 'system', text: 'Claude Code bản cũ: chạy lại không có --permission-prompts.' })
      setStatus(id, s!, 'stopped')
      if (s!.lastMessage) sendMessage(id, s!.lastMessage, { silent: true })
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

function write(s: Session, obj: unknown) {
  s.proc?.stdin?.write(JSON.stringify(obj) + '\n')
}

export function sendMessage(id: string, text: string, opts: { silent?: boolean } = {}): void {
  const s = ensureProcess(id)
  if (!opts.silent) record(id, { type: 'user', text })
  s.lastMessage = text
  write(s, { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: s.sessionId })
  if (s.status !== 'working') setStatus(id, s, 'working')
}

export function interrupt(id: string): void {
  const s = sessions.get(id)
  if (!s?.proc) return
  write(s, { type: 'control_request', request_id: `int_${Date.now()}`, request: { subtype: 'interrupt' } })
  record(id, { type: 'app', text: 'Đã yêu cầu agent dừng lượt hiện tại.' })
}

export function stop(id: string): void {
  const s = sessions.get(id)
  if (!s?.proc) return
  const p = s.proc
  p.stdin?.end()
  setTimeout(() => { if (!p.killed && p.exitCode === null) p.kill() }, 5000)
}

export function stopAll(): void {
  for (const id of sessions.keys()) stop(id)
}

/** Tell a running agent about something the app did (no-op if it isn't running). */
export function notifyAgent(id: string, text: string): void {
  const s = sessions.get(id)
  if (s?.proc) sendMessage(id, `[APP] ${text}`, { silent: true })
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
    `Bàn giao: output/final.mp4 khớp audio, bản nhẹ dưới ${meta.lightMb || 380} MB, thumbnail, mô tả YouTube, báo cáo.`,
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
        s.lastMessage = null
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
