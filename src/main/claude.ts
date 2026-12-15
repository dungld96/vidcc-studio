// Claude Code as the project's agent (the user's Pro/Max login): `claude -p` in bidirectional
// stream-json mode, one long-lived process per project. Starts it, writes to it, and turns its
// events into AgentEvents for agent.ts. Never --bare (it cannot use the subscription login).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentDriver, AgentEvent, ExitReason, SpawnSpec } from './backend'
import { channelPlaybookFile, gitBashProblem, playbookFile, resolveExe, skillsDir, subagentsDir, toolkitDir } from './env'
import { agentSettingsFile } from './guard'
import { readMeta } from './projects'
import { getSettings } from './settings'
import { diffUse, perModel, sumModels, type RateInfo, type TurnUse } from './usage'

// Agent (Task in older Claude Code): the vidcc-reviewer subagent looks at pictures outside the main context
const ALLOWED_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite', 'Agent', 'Task']

/** Claude Code's own words when the plan refuses a turn (the rate_limit_event is the main signal). */
const LIMIT_TEXT = /usage limit reached|hit your (?:\w+ )?limit|out of (?:extra )?usage|limit will reset|claude ai usage limit/i

const COMPACT_PROMPT = '/compact Keep: the brief and every instruction and decision of the human, the channel\'s rules that ' +
  'matter for the stages still to do, the decisions you made and why, open problems, and exactly what comes next. ' +
  'Drop tool outputs, file contents and images: the project files hold them, read them again when needed.'

/** Claude Code on Windows needs Git Bash. */
export const claudeProblem = (): string | null => gitBashProblem()

/** Copy the bundled skills into <project>/.claude/skills so Claude Code discovers them
 * (refreshed on every start, so app updates reach existing projects). The Codex driver installs them there too:
 * the playbook names that path. */
export function installSkills(dir: string): void {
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

export function claudeDriver(): AgentDriver {
  /** Older Claude Code has no --permission-prompts: learned from its exit, kept across restarts. */
  let supportsPromptsNone = true
  /** Claude Code's usage figures are per process: the totals at the last result, to take each turn's share. */
  let cum: TurnUse = sumModels({})

  function parse(line: string): AgentEvent[] {
    let m: Record<string, any>
    try {
      m = JSON.parse(line)
    } catch {
      return []
    }
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') return [{ kind: 'turnStarted', model: String(m.model ?? ''), session: m.session_id }]
        if (m.subtype === 'api_retry') {
          if (m.error_status === 429 || /rate.?limit/i.test(String(m.error ?? ''))) {
            // Claude Code waits and retries by itself: a pause, not an error
            const sec = Math.round(Number(m.retry_delay_ms ?? 0) / 1000)
            return [{ kind: 'retry', limited: true, text: `Đang chờ hạn mức (429): Claude Code tự thử lại${sec ? ` sau ${sec} s` : ''} (lần ${m.attempt}/${m.max_retries}).` }]
          }
          return [{ kind: 'retry', limited: false, text: `API thử lại lần ${m.attempt}/${m.max_retries} (${m.error})` }]
        }
        if (m.subtype === 'compact_boundary') {
          const meta = m.compact_metadata ?? {}
          return [{ kind: 'compacted', preTokens: Number(meta.pre_tokens) || 0, auto: meta.trigger === 'auto' }]
        }
        if (m.subtype === 'task_notification' && m.usage) {
          return [{ kind: 'subagentDone', key: `task:${m.task_id}`, tokens: Number(m.usage.total_tokens) || 0, toolUses: Number(m.usage.tool_uses) || 0,
            durationMs: Number(m.usage.duration_ms) || 0, status: String(m.status ?? '') }]
        }
        if (m.subtype === 'permission_denied') return [{ kind: 'notice', text: `${m.subtype}: ${short(m, 300)}` }]
        return []
      case 'rate_limit_event':
        return m.rate_limit_info ? [{ kind: 'rateLimit', info: m.rate_limit_info as RateInfo }] : []
      case 'assistant': {
        // one model call as it streams (a call with several blocks repeats its id)
        const u = m.message?.usage
        const mid = m.message?.id
        const ctx = u ? (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0) : 0
        const sub = !!m.parent_tool_use_id
        const out: AgentEvent[] = [{ kind: 'modelCall', sub, call: u && mid ? { id: mid, ctx, w: ctx + (Number(u.output_tokens) || 0), model: String(m.message?.model ?? '') } : null }]
        if (sub) return out // subagent internals: keep the feed readable
        for (const b of m.message?.content ?? []) {
          if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'text', text: b.text })
          else if (b.type === 'tool_use') out.push({ kind: 'toolUse', tool: b.name, toolId: b.id, text: describeTool(b.name, b.input || {}) })
        }
        return out
      }
      case 'user': {
        if (m.parent_tool_use_id) return []
        const content = m.message?.content
        if (!Array.isArray(content)) return []
        const out: AgentEvent[] = []
        for (const b of content) {
          if (b.type === 'tool_result') {
            const t = toolResultText(b.content).replace(/^@@vidcc .*$/gm, '').trim()
            out.push({ kind: 'toolResult', toolId: b.tool_use_id, isError: !!b.is_error, text: t.length > 1500 ? t.slice(0, 1500) + '\n…' : t })
          }
        }
        return out
      }
      case 'result': {
        if (m.startup_failure_reason === 'resume_target_not_found') return [{ kind: 'resumeLost' }]
        // usage (0.3): Claude Code reports totals per process; model_usage_since_last_result is this turn's share
        const totals = m.modelUsage ? sumModels(m.modelUsage) : null
        const use = m.model_usage_since_last_result ? sumModels(m.model_usage_since_last_result) : totals ? diffUse(totals, cum) : sumModels({})
        if (totals) cum = totals
        const text = String(m.result ?? '')
        return [{
          kind: 'turnEnded', isError: !!m.is_error, subtype: String(m.subtype ?? ''), text, numTurns: Number(m.num_turns) || 0,
          durationMs: Number(m.duration_ms) || 0, use, models: m.model_usage_since_last_result ? perModel(m.model_usage_since_last_result) : {},
          limited: m.api_error_status === 429 || (LIMIT_TEXT.test(text) && (m.is_error || text.length < 200))
        }]
      }
      default:
        return []
    }
  }

  const userMessage = (text: string, sessionId: string) => ({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: sessionId })

  return {
    kind: 'claude',
    name: 'Claude Code',
    plan: 'gói Claude',
    blocker() {
      const gb = claudeProblem()
      return gb ? `Agent đang chờ Git Bash. ${gb} Có Git Bash rồi agent tự bắt đầu, nhận đủ các tin nhắn đang chờ.` : null
    },
    prepare(dir, report) {
      try { installSkills(dir) } catch (e) { report(`Không chép được skills: ${(e as Error).message}`) }
      try { installSubagents(dir) } catch (e) { report(`Không chép được subagent: ${(e as Error).message}`) }
    },
    spawn(dir, sessionId, resume): SpawnSpec {
      cum = sumModels({})
      const st = getSettings()
      const meta = readMeta(dir)
      const args = [
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        '--append-system-prompt-file', meta?.kind === 'channel-assistant' ? channelPlaybookFile() : playbookFile(),
        '--add-dir', toolkitDir(),
        '--permission-mode', st.permissionMode || 'acceptEdits',
        '--settings', agentSettingsFile(),   // deny rules + guard hook: no access to credentials (H5)
        '--allowedTools', ALLOWED_TOOLS.join(',')
      ]
      if (supportsPromptsNone) args.push('--permission-prompts', 'none')
      const model = meta?.model || st.model
      if (model) args.push('--model', model)
      if (st.effort) args.push('--effort', st.effort)
      args.push(...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]))
      const { cmd, shell } = resolveExe(st.claudePath || 'claude')
      return { cmd, args, shell }
    },
    start() { /* stream-json needs no handshake */ },
    parse: (line) => parse(line),
    send(io, text, sessionId) { io.write(userMessage(text, sessionId)) },
    interrupt(io, tag) { io.write({ type: 'control_request', request_id: `${tag}_${Date.now()}`, request: { subtype: 'interrupt' } }) },
    compact(io, sessionId) {
      io.write(userMessage(COMPACT_PROMPT, sessionId))
      return COMPACT_PROMPT
    },
    exitReason(code, stderr): ExitReason {
      if (/No conversation found with session ID/i.test(stderr)) return { kind: 'resumeLost' }
      if (code && /unknown option.*permission-prompts/i.test(stderr) && supportsPromptsNone) {
        supportsPromptsNone = false // older Claude Code: retry without the flag
        return { kind: 'retry', note: 'Claude Code bản cũ: chạy lại không có --permission-prompts.' }
      }
      return null
    }
  }
}
