// Codex as the project's agent (3.8): `codex app-server` (JSON-RPC over stdio, one JSON object per line), one
// long-lived process per project, run with the app's own CODEX_HOME and the user's ChatGPT login (no API key).
// The playbook goes in as the thread's developer instructions, VidCC's hooks (guard.py, notes.py) through the
// thread's config. Messages that arrive during a turn wait for it to end and start the next one, as with Claude
// Code. What the protocol looks like and why: docs/CODEX.md.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AgentDriver, AgentEvent, DriverIO, SpawnSpec } from './backend'
import { installSkills } from './claude'
import { channelPlaybookFile, codexPlaybookFile, playbookFile, quoteArg, resolveExe, skillsDir, subagentsDir, toolEnv } from './env'
import { codexGuardProblem, codexHookEnv, codexHooks } from './guard'
import { descendants, killPids, spawnTree } from './proctree'
import { readJson, readMeta } from './projects'
import { getSettings } from './settings'
import { sumModels, type RateInfo, type TurnUse } from './usage'

/** The app's own Codex home: its login, config and subagents; the user's ~/.codex stays out of it. */
export const codexHome = () => join(app.getPath('userData'), 'codex')

/** Make the Codex home: credentials in a file (so the app can tell whether the user signed in), the subagents. */
export function ensureCodexHome(): string {
  const home = codexHome()
  mkdirSync(join(home, 'agents'), { recursive: true })
  const config = join(home, 'config.toml')
  const want = 'cli_auth_credentials_store = "file"'
  const now = existsSync(config) ? readFileSync(config, 'utf-8') : ''
  if (!now.includes(want)) writeFileSync(config, `${want}\n${now.replace(/^cli_auth_credentials_store.*$/m, '')}`, 'utf-8')
  return home
}

export const codexSignedIn = () => existsSync(join(codexHome(), 'auth.json'))

/** What keeps Codex from running here: the user has not signed in for the app yet. */
export function codexProblem(): string | null {
  return codexSignedIn() ? null : 'Codex chưa đăng nhập cho VidCC: vào Cài đặt → Agent → “Đăng nhập Codex” (tài khoản ChatGPT).'
}

/** A TOML basic string (JSON's escapes are TOML's). */
const toml = (s: string) => JSON.stringify(s)

/** The production agent's subagents as Codex agent roles (<CODEX_HOME>/agents/<name>.toml), from the same files as
 * Claude Code's: the front matter's name and description, the body as the role's instructions. */
function installSubagents(): void {
  if (!existsSync(subagentsDir())) return
  const dest = join(ensureCodexHome(), 'agents')
  const model = (getSettings().codexReviewModel || '').replace(/[^\w.\-]/g, '')
  const addendum = existsSync(codexPlaybookFile()) ? readFileSync(codexPlaybookFile(), 'utf-8') : ''
  for (const f of readdirSync(subagentsDir()).filter((f) => f.endsWith('.md'))) {
    const text = readFileSync(join(subagentsDir(), f), 'utf-8')
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'))
    if (!m) continue
    const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1])?.[1].trim() ?? ''
    const name = field('name') || f.replace(/\.md$/, '')
    const lines = [`name = ${toml(name)}`, `description = ${toml(field('description'))}`]
    if (model) lines.push(`model = ${toml(model)}`)
    lines.push(`developer_instructions = ${toml(`${m[2].trim()}\n\n${addendum}`.trim())}`)
    writeFileSync(join(dest, `${name}.toml`), lines.join('\n') + '\n', 'utf-8')
  }
}

/** The skills where Codex looks for a project's (.agents/skills) and where the playbook names them (.claude/skills). */
function installCodexSkills(dir: string): void {
  if (!existsSync(skillsDir())) return
  installSkills(dir)
  const dest = join(dir, '.agents', 'skills')
  mkdirSync(dest, { recursive: true })
  cpSync(skillsDir(), dest, { recursive: true, force: true })
}

const COMPACT_PROMPT = 'Summarise the conversation so far for yourself. Keep: the brief and every instruction and decision ' +
  'of the human, the channel\'s rules that matter for the stages still to do, the decisions you made and why, open ' +
  'problems, and exactly what comes next. Drop tool outputs, file contents and images: the project files hold them, ' +
  'read them again when needed.'

function short(v: unknown, n = 160): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > n ? s.slice(0, n) + '…' : s
}

const clip = (t: string) => {
  const s = t.replace(/^@@vidcc .*$/gm, '').trim()
  return s.length > 1500 ? s.slice(0, 1500) + '\n…' : s
}

interface Breakdown { totalTokens?: number; inputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number; outputTokens?: number }
const useOf = (b: Breakdown): TurnUse => ({
  input: Math.max(0, (b.inputTokens ?? 0) - (b.cachedInputTokens ?? 0)), cacheRead: b.cachedInputTokens ?? 0,
  cacheWrite: b.cacheWriteInputTokens ?? 0, output: b.outputTokens ?? 0, costUsd: 0
})
const addUse = (a: TurnUse, b: TurnUse): TurnUse => ({
  input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, costUsd: 0
})

interface Window { usedPercent?: number; windowDurationMins?: number | null; resetsAt?: number | null }
const WINDOW_TYPE: Record<number, string> = { 300: 'five_hour', 10080: 'seven_day' }
/** The ChatGPT plan's windows in the shape the app keeps (Claude's rate_limit_event). */
export function rateInfoOf(r: { primary?: Window | null; secondary?: Window | null; rateLimitReachedType?: string | null }): RateInfo {
  const reached = !!r.rateLimitReachedType
  const windows: NonNullable<RateInfo['unifiedWindows']> = {}
  for (const [slot, w] of [['primary', r.primary], ['secondary', r.secondary]] as const) {
    if (!w) continue
    const type = (w.windowDurationMins && WINDOW_TYPE[w.windowDurationMins]) || slot
    const full = (w.usedPercent ?? 0) >= 100
    windows[type] = { utilization: (w.usedPercent ?? 0) / 100, resetsAt: w.resetsAt ?? undefined, status: reached && full ? 'rejected' : 'allowed' }
  }
  return { status: reached ? 'rejected' : 'allowed', unifiedWindows: windows }
}

export function codexDriver(): AgentDriver {
  let nextId = 1
  const pending = new Map<number, (m: Record<string, any>) => AgentEvent[]>()
  let threadId = ''
  let model = ''
  let ready = false
  /** a turn was asked for (turn/start or a compaction) and has not completed */
  let busy = false
  let turnId = ''
  /** messages waiting for the thread or for the turn in progress, in order */
  const queue: string[] = []
  let compactAsked = false
  /** the session to resume is gone: the process ends, agent.ts opens a new one briefed from the files */
  let lost = false
  // this turn's use: every model call's `last`, the main thread's and its subagents'
  let use: TurnUse = sumModels({})
  let calls = 0
  let lastCtx = 0
  /** the context when the turn started: what a compaction in it reduced */
  let turnCtx = 0
  const subTokens = new Map<string, number>()
  /** when each subagent thread was started, for how long it ran */
  const spawnedAt = new Map<string, number>()
  let policyNoted = false

  const request = (io: DriverIO, method: string, params: unknown, then: (m: Record<string, any>) => AgentEvent[] = () => []) => {
    const id = nextId++
    pending.set(id, then)
    io.write({ id, method, params })
  }

  const startTurn = (io: DriverIO, text: string) => {
    busy = true
    request(io, 'turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }, (m) => {
      if (!m.error) return []
      // never started: end it as a failed turn, so the app does not wait for it (and autonomous mode moves on)
      busy = false
      const ev: AgentEvent = {
        kind: 'turnEnded', isError: true, subtype: 'failed', text: `Codex không nhận tin nhắn: ${short(m.error.message ?? m.error, 300)}`,
        numTurns: 0, durationMs: 0, use: sumModels({}), models: {}, limited: /usage limit|rate limit/i.test(String(m.error.message ?? ''))
      }
      next(io)
      return [ev]
    })
  }

  const next = (io: DriverIO) => {
    if (ready && !busy && queue.length) startTurn(io, queue.shift()!)
  }

  const threadParams = (dir: string) => {
    const st = getSettings()
    const meta = readMeta(dir)
    const playbook = meta?.kind === 'channel-assistant' ? channelPlaybookFile() : playbookFile()
    const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf-8') : '')
    const own = meta?.model && !/^(fable|opus|sonnet|haiku|claude)/i.test(meta.model) ? meta.model : ''   // Claude's aliases are not Codex's
    const m = own || st.codexModel
    return {
      cwd: dir,
      ...(m ? { model: m } : {}),
      approvalPolicy: 'never',
      sandbox: 'workspace-write',
      developerInstructions: `${read(playbook)}\n\n${read(codexPlaybookFile())}`.trim(),
      config: {
        sandbox_workspace_write: { network_access: true },   // the toolkit downloads archive material
        // Windows: with no Windows sandbox, Codex refuses every command under workspace-write + approvalPolicy never
        // ("rejected: blocked by policy"). The unelevated one (restricted token) needs no admin and no setup step.
        ...(process.platform === 'win32' ? { windows: { sandbox: 'unelevated' } } : {}),
        project_doc_max_bytes: 0,                            // no AGENTS.md from the project folder: the playbook only
        bypass_hook_trust: true,                             // the hooks are the app's own (guard.py, notes.py)
        hooks: codexHooks(),
        shell_environment_policy: { ignore_default_excludes: false }, // keep *KEY*, *SECRET*, *TOKEN* out of commands
        compact_prompt: COMPACT_PROMPT,
        ...(st.codexEffort ? { model_reasoning_effort: st.codexEffort } : {})
      }
    }
  }

  function onThread(io: DriverIO, m: Record<string, any>, resuming: boolean): AgentEvent[] {
    if (m.error) {
      if (resuming && /no rollout found|not found/i.test(String(m.error.message ?? ''))) {
        lost = true
        io.kill()
        return [{ kind: 'resumeLost' }]
      }
      io.kill()
      return [{ kind: 'notice', text: `Codex không mở được phiên: ${short(m.error.message ?? m.error, 400)}` }]
    }
    threadId = m.result?.thread?.id ?? threadId
    model = m.result?.model ?? model
    ready = true
    const out: AgentEvent[] = []
    const extra = (m.result?.instructionSources ?? []) as string[]
    if (extra.length) out.push({ kind: 'notice', text: `Codex còn nạp thêm hướng dẫn ngoài playbook: ${extra.join(', ')}` })
    next(io)
    return out
  }

  function onNotification(io: DriverIO, m: Record<string, any>): AgentEvent[] {
    const p = m.params ?? {}
    const main = !p.threadId || p.threadId === threadId
    switch (m.method) {
      case 'turn/started':
        if (!main) return []
        turnId = p.turn?.id ?? ''
        use = sumModels({}); calls = 0; subTokens.clear(); turnCtx = lastCtx
        return [{ kind: 'turnStarted', model, session: threadId, data: { threadId } }]
      case 'thread/tokenUsage/updated': {
        const last = (p.tokenUsage?.last ?? {}) as Breakdown
        use = addUse(use, useOf(last))
        calls++
        if (!main) { subTokens.set(p.threadId, (subTokens.get(p.threadId) ?? 0) + (last.totalTokens ?? 0)); return [] }
        lastCtx = last.inputTokens ?? 0
        return [{ kind: 'modelCall', sub: false, call: { id: `${threadId}:${turnId}:${calls}`, ctx: lastCtx, w: last.totalTokens ?? 0, model } }]
      }
      case 'account/rateLimits/updated': {
        const r = p.rateLimits ?? {}
        if (!r.primary && !r.secondary && !r.rateLimitReachedType) return []
        return [{ kind: 'rateLimit', info: rateInfoOf(r) }]
      }
      case 'error': {
        const info = String(p.error?.codexErrorInfo ?? '')
        const text = short(p.error?.message ?? '', 300)
        if (p.willRetry) return [{ kind: 'retry', limited: /rateLimit|usageLimit/i.test(info), text: `Codex tự thử lại: ${text}` }]
        return main ? [{ kind: 'notice', text: `Codex báo lỗi: ${text}` }] : []
      }
      case 'item/started': {
        if (!main) return []
        const it = p.item ?? {}
        switch (it.type) {
          case 'commandExecution': return [{ kind: 'toolUse', tool: 'Bash', toolId: it.id, text: `$ ${short(it.command ?? '', 400)}` }]
          case 'fileChange': return [{ kind: 'toolUse', tool: 'Edit', toolId: it.id, text: (it.changes ?? []).map((c: { path?: string }) => c.path ?? '').join('\n') }]
          case 'imageView': return [{ kind: 'toolUse', tool: 'Read', toolId: it.id, text: String(it.path ?? '') }]
          case 'webSearch': return [{ kind: 'toolUse', tool: 'WebSearch', toolId: it.id, text: String(it.query ?? '') }]
          case 'mcpToolCall': return [{ kind: 'toolUse', tool: `${it.server}.${it.tool}`, toolId: it.id, text: short(it.arguments ?? '', 300) }]
          case 'collabAgentToolCall':
            for (const t of (it.receiverThreadIds ?? []) as string[]) if (!spawnedAt.has(t) && it.startedAtMs) spawnedAt.set(t, Number(it.startedAtMs))
            return [{ kind: 'toolUse', tool: 'Agent', toolId: it.id, text: `${String(it.tool ?? 'subagent')}: ${short(it.prompt ?? '', 400)}` }]
          default: return []
        }
      }
      case 'item/completed': {
        if (!main) return []
        const it = p.item ?? {}
        switch (it.type) {
          case 'agentMessage': return it.text?.trim() ? [{ kind: 'text', text: it.text }] : []
          case 'commandExecution': {
            const text = String(it.aggregatedOutput ?? '')
            const out: AgentEvent[] = [{ kind: 'toolResult', toolId: it.id, isError: it.status !== 'completed' || (it.exitCode ?? 0) !== 0, text: clip(text) }]
            // Codex's own refusal, not guard.py's: on Windows, its sandbox did not start (said once per process)
            if (!policyNoted && /rejected: blocked by policy/.test(text)) {
              policyNoted = true
              out.push({ kind: 'notice', text: 'Codex tự từ chối lệnh của agent ("blocked by policy"): trên Windows, điều này nghĩa là sandbox của Codex không chạy. Gửi Gói lỗi cho nhà phát triển.' })
            }
            return out
          }
          case 'fileChange': return [{ kind: 'toolResult', toolId: it.id, isError: it.status !== 'completed', text: String(it.status ?? '') }]
          case 'imageView': return [{ kind: 'toolResult', toolId: it.id, isError: false, text: '[ảnh]' }]
          case 'webSearch': case 'mcpToolCall': return [{ kind: 'toolResult', toolId: it.id, isError: it.status === 'failed', text: clip(short(it.result ?? it.error ?? '', 1500)) }]
          case 'collabAgentToolCall': {
            const out: AgentEvent[] = [{ kind: 'toolResult', toolId: it.id, isError: it.status === 'failed', text: String(it.status ?? '') }]
            const ids = (it.receiverThreadIds ?? []) as string[]
            const tokens = ids.reduce((a, t) => a + (subTokens.get(t) ?? 0), 0)
            const from = spawnedAt.get(ids[0] ?? '') ?? Number(it.startedAtMs ?? 0)
            const durationMs = from && it.completedAtMs ? Math.max(0, Number(it.completedAtMs) - from) : 0
            if (it.tool === 'wait' || tokens) out.push({ kind: 'subagentDone', key: `task:${it.id}`, tokens, durationMs, status: String(it.status ?? '') })
            for (const t of ids) { subTokens.delete(t); spawnedAt.delete(t) }
            return out
          }
          case 'contextCompaction': {
            const auto = !compactAsked
            compactAsked = false
            return [{ kind: 'compacted', preTokens: Math.max(turnCtx, lastCtx), auto }]
          }
          default: return []
        }
      }
      case 'hook/completed': {
        // a hook stopped a tool call (guard.py): Codex shows no item for it, so the feed says it here
        const run = p.run ?? {}
        if (!main || run.status !== 'blocked') return []
        const why = (run.entries ?? []).map((e: { text?: string }) => e.text ?? '').join(' ').trim()
        return [{ kind: 'notice', text: `Đã chặn một lệnh của agent: ${short(why, 300)}` }]
      }
      case 'turn/completed': {
        if (!main) return []
        const t = p.turn ?? {}
        busy = false
        turnId = ''
        const info = String(t.error?.codexErrorInfo ?? '')
        const ev: AgentEvent = {
          kind: 'turnEnded', isError: t.status === 'failed', interrupted: t.status === 'interrupted', subtype: String(t.status ?? ''),
          text: String(t.error?.message ?? ''),
          numTurns: calls, durationMs: Number(t.durationMs) || 0, use, models: model ? { [model]: use } : {},
          limited: /usageLimitExceeded|rateLimitExceeded/.test(info)
        }
        next(io) // a message that came during the turn starts the next one
        return [ev]
      }
      default:
        return []
    }
  }

  return {
    kind: 'codex',
    name: 'Codex',
    plan: 'gói ChatGPT',
    blocker() {
      const p = codexProblem()
      return p ? `Agent đang chờ đăng nhập Codex. ${p} Đăng nhập xong agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.` : null
    },
    prepare(dir, report) {
      try { ensureCodexHome(); installSubagents() } catch (e) { report(`Không chuẩn bị được Codex: ${(e as Error).message}`) }
      try { installCodexSkills(dir) } catch (e) { report(`Không chép được skills: ${(e as Error).message}`) }
      try { const p = codexGuardProblem(); if (p) report(p) } catch (e) { report(`Không kiểm tra được hook guard.py: ${(e as Error).message}`) }
    },
    spawn(_dir, sessionId): SpawnSpec {
      nextId = 1; pending.clear(); policyNoted = false; ready = false; busy = false; turnId = ''; threadId = ''; queue.length = 0; lost = false
      const { cmd, shell } = resolveExe(getSettings().codexPath || 'codex')
      // the session id on the command line: how a restart finds a Codex that outlived a crash (stopOrphan)
      // (no quotes around it: Codex reads a value that is not TOML as a plain string, and a .cmd shim keeps it whole)
      // the hooks' Python by its bare name (PowerShell cannot start a quoted path): its folder first on the PATH
      return { cmd, shell, args: ['app-server', '-c', `vidcc_session=${sessionId}`], env: { CODEX_HOME: ensureCodexHome(), ...codexHookEnv(toolEnv()) } }
    },
    start(io, dir, _sessionId, resume) {
      request(io, 'initialize', { clientInfo: { name: 'vidcc-studio', title: 'VidCC Studio', version: app.getVersion() }, capabilities: { experimentalApi: true, requestAttestation: false } })
      io.write({ method: 'initialized', params: {} })
      const saved = readJson<{ threadId?: string }>(join(dir, '.vidcc', 'session.json'), {})
      if (resume && saved.threadId) {
        threadId = saved.threadId
        request(io, 'thread/resume', { threadId: saved.threadId, excludeTurns: true, ...threadParams(dir) }, (m) => onThread(io, m, true))
      } else if (resume) {
        // started before, but no thread to go back to: a new session briefed from the files
        lost = true
        setTimeout(() => io.kill(), 0)
      } else {
        request(io, 'thread/start', threadParams(dir), (m) => onThread(io, m, false))
      }
    },
    parse(line, io) {
      let m: Record<string, any>
      try { m = JSON.parse(line) } catch { return [] }
      if (m.id !== undefined && m.method) {
        // a request from Codex (an approval, with approvalPolicy never there should be none): decline it
        io.write(/Approval$|requestApproval/i.test(m.method) ? { id: m.id, result: { decision: 'decline' } } : { id: m.id, error: { code: -32601, message: 'not supported by VidCC' } })
        return []
      }
      if (m.id !== undefined) {
        const then = pending.get(m.id)
        pending.delete(m.id)
        return then ? then(m) : []
      }
      return m.method ? onNotification(io, m) : []
    },
    send(io, text) {
      queue.push(text)
      next(io)
    },
    interrupt(io) {
      // messages waiting stay: like Claude Code, they become the next turns
      if (threadId && turnId) request(io, 'turn/interrupt', { threadId, turnId })
    },
    compact(io) {
      if (!ready || busy || queue.length) return null
      busy = true
      compactAsked = true
      request(io, 'thread/compact/start', { threadId }, (m) => {
        if (!m.error) return []
        busy = false; compactAsked = false
        return [{ kind: 'notice', text: `Không nén được ngữ cảnh: ${short(m.error.message ?? m.error, 300)}` }]
      })
      return 'compact'
    },
    exitReason() {
      if (!lost) return null
      lost = false
      return { kind: 'resumeLost' }
    }
  }
}

// ------------------------------------------------------------------ signing in (Settings → Agent)
/** Sign Codex in for the app with the user's ChatGPT account: a short-lived app-server on the app's CODEX_HOME asks
 * for a login, `open` shows its page in the browser, and the answer comes when the user has finished there (at most
 * 10 minutes). The credentials stay in the Codex home (userData, out of the agent's reach). */
let loginProc: ReturnType<typeof spawnTree> | null = null

/** End a login process with what it started (behind a codex.cmd shim the real one is a child). */
function endLogin(p: ReturnType<typeof spawnTree>): void {
  if (p.pid) void killPids([p.pid, ...descendants(p.pid)], p.pid)
}

/** Quitting: a login still waiting for the browser ends with the app. */
export function stopCodexLogin(): void {
  if (loginProc) endLogin(loginProc)
  loginProc = null
}

export function loginCodex(open: (url: string) => void): Promise<{ ok: boolean; message: string }> {
  stopCodexLogin()   // one at a time
  return new Promise((resolve) => {
    const { cmd, shell } = resolveExe(getSettings().codexPath || 'codex')
    let proc: ReturnType<typeof spawnTree>
    try {
      proc = spawnTree(cmd, shell ? ['app-server'].map(quoteArg) : ['app-server'], { env: { ...process.env, CODEX_HOME: ensureCodexHome() }, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch (e) {
      resolve({ ok: false, message: `Không chạy được Codex: ${(e as Error).message}` })
      return
    }
    loginProc = proc
    let done = false
    const finish = (ok: boolean, message: string) => {
      if (done) return
      done = true
      if (loginProc === proc) loginProc = null
      clearTimeout(timer)
      endLogin(proc)
      resolve({ ok, message })
    }
    const timer = setTimeout(() => finish(false, 'Hết 10 phút chờ đăng nhập. Bấm “Đăng nhập Codex” để thử lại.'), 10 * 60_000)
    proc.on('error', (e) => finish(false, `Không chạy được Codex (${getSettings().codexPath || 'codex'}): ${e.message}. Cài Codex CLI hoặc chỉ đường dẫn trong Cài đặt.`))
    proc.on('close', () => finish(codexSignedIn(), codexSignedIn() ? 'Đã đăng nhập Codex.' : 'Codex dừng trước khi đăng nhập xong.'))
    const write = (o: unknown) => proc.stdin?.write(JSON.stringify(o) + '\n')
    let buf = ''
    proc.stdout?.setEncoding('utf-8')
    proc.stdout?.on('data', (d: string) => {
      buf += d
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        let m: Record<string, any>
        try { m = JSON.parse(buf.slice(0, i)) } catch { m = {} }
        buf = buf.slice(i + 1)
        if (m.id === 1) {
          write({ method: 'initialized', params: {} })
          write({ id: 2, method: 'account/login/start', params: { type: 'chatgpt' } })
        } else if (m.id === 2) {
          if (m.error) finish(false, `Codex không bắt đầu đăng nhập được: ${short(m.error.message ?? m.error, 300)}`)
          else if (m.result?.authUrl) open(m.result.authUrl)
        } else if (m.method === 'account/login/completed') {
          finish(!!m.params?.success && codexSignedIn(), m.params?.success ? 'Đã đăng nhập Codex.' : `Đăng nhập không thành công: ${m.params?.error ?? ''}`.trim())
        }
      }
    })
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'vidcc-studio', title: 'VidCC Studio', version: app.getVersion() }, capabilities: { experimentalApi: true, requestAttestation: false } } })
  })
}
