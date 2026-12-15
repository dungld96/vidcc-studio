// What the agent uses (0.3): per-project totals from Claude Code's result events
// (.vidcc/usage.json), the Claude plan's usage windows from rate_limit_event (account-wide,
// <userData>/limits.json) and an estimate of what one video takes, from the delivered projects.
import { app } from 'electron'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { STAGES, type AgentKind, type PlanLimits, type PlanWindow, type ProjectState, type StageName, type UsageEstimate, type UsageShare, type UsageTotals } from '@shared/types'
import { push } from './bus'
import { readJson, writeJson } from './projects'

const usageFile = (dir: string) => join(dir, '.vidcc', 'usage.json')

export function emptyUsage(): UsageTotals {
  return {
    turns: 0, apiCalls: 0, durationMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0, limitWaits: 0, limitWaitMs: 0, updatedAt: 0
  }
}

export function readUsage(dir: string): UsageTotals | null {
  const u = readJson<UsageTotals | null>(usageFile(dir), null)
  return u ? { ...emptyUsage(), ...u, tokens: { ...emptyUsage().tokens, ...u.tokens } } : null
}

function update(dir: string, f: (u: UsageTotals) => void): void {
  const u = readUsage(dir) ?? emptyUsage()
  f(u)
  u.updatedAt = Date.now()
  try { writeJson(usageFile(dir), u) } catch { /* project folder gone */ }
}

/** Token counts of one model in Claude Code's modelUsage maps. */
interface ModelUse { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }
export interface TurnUse { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number }

/** Each model's use, in our own shape. */
export function perModel(m: Record<string, ModelUse> | undefined): Record<string, TurnUse> {
  return Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, sumModels({ [k]: v })]))
}

export function sumModels(m: Record<string, ModelUse> | undefined): TurnUse {
  const t: TurnUse = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }
  for (const x of Object.values(m ?? {})) {
    t.input += x.inputTokens ?? 0
    t.output += x.outputTokens ?? 0
    t.cacheRead += x.cacheReadInputTokens ?? 0
    t.cacheWrite += x.cacheCreationInputTokens ?? 0
    t.costUsd += x.costUSD ?? 0
  }
  return t
}

export function diffUse(now: TurnUse, before: TurnUse): TurnUse {
  const d = (a: number, b: number) => Math.max(0, a - b)
  return {
    input: d(now.input, before.input), output: d(now.output, before.output), cacheRead: d(now.cacheRead, before.cacheRead),
    cacheWrite: d(now.cacheWrite, before.cacheWrite), costUsd: d(now.costUsd, before.costUsd)
  }
}

const useTokens = (t: TurnUse) => t.input + t.output + t.cacheRead + t.cacheWrite

/** How one turn's model calls were spread: per stage, a weight (the tokens each call reported as it
 * streamed) and the number of calls; per model, the number of calls. The turn's real totals (its
 * result) are shared out by these weights, so the parts always add up to the turn. */
export interface TurnSplit { stages: Record<string, { w: number; calls: number }>; calls: Record<string, number> }

export function emptySplit(): TurnSplit { return { stages: {}, calls: {} } }

function addShare(map: Record<string, UsageShare>, key: string, tokens: number, costUsd: number, calls: number): void {
  const x = (map[key] ??= { tokens: 0, costUsd: 0, calls: 0 })
  x.tokens += tokens
  x.costUsd += costUsd
  x.calls += calls
}

/** One finished turn. `use` is that turn alone (Claude Code's own figures are per process);
 * `models` its use per model (model_usage_since_last_result), `split` where its calls went. */
export function addTurn(dir: string, apiCalls: number, durationMs: number, use: TurnUse, models: Record<string, TurnUse> = {}, split: TurnSplit = emptySplit()): void {
  update(dir, (u) => {
    const total = useTokens(use)
    const stages = Object.entries(split.stages)
    const weight = stages.reduce((a, [, x]) => a + x.w, 0)
    const byStage = (u.byStage ??= {}) as Record<string, UsageShare>
    if (weight > 0) {
      for (const [k, x] of stages) addShare(byStage, k, total * x.w / weight, use.costUsd * x.w / weight, x.calls)
    } else if (total > 0) {
      addShare(byStage, currentStage(dir), total, use.costUsd, apiCalls)
    }
    const byModel = (u.byModel ??= {})
    for (const [m, t] of Object.entries(models)) addShare(byModel, m, useTokens(t), t.costUsd, split.calls[m] ?? 0)
    u.turns += 1
    u.apiCalls += apiCalls
    u.durationMs += durationMs
    u.tokens.input += use.input
    u.tokens.output += use.output
    u.tokens.cacheRead += use.cacheRead
    u.tokens.cacheWrite += use.cacheWrite
    u.costUsd += use.costUsd
  })
}

/** A rate_limit_event while this project's agent runs: add how much each window rose since the last one
 * (a new window — another resetsAt — counts from 0). The first one only sets the starting point. */
export function addLimitUse(dir: string, info: RateInfo): void {
  const seen = Object.entries(info.unifiedWindows ?? {}).filter(([, w]) => typeof w.utilization === 'number')
  if (!seen.length) return
  update(dir, (u) => {
    const last = (u.limitSeen ??= {})
    const use = (u.limitUse ??= {})
    for (const [type, w] of seen) {
      const now = Number(w.utilization)
      const prev = last[type]
      if (prev) {
        const rise = prev.resetsAt === w.resetsAt ? now - prev.u : now
        if (rise > 0) use[type] = Math.round(((use[type] ?? 0) + rise) * 10000) / 10000
      }
      last[type] = { u: now, resetsAt: w.resetsAt }
    }
  })
}

export function addCompaction(dir: string): void {
  update(dir, (u) => { u.compactions = (u.compactions ?? 0) + 1 })
}

/** The stage a model call belongs to: the one running (the latest in the board's order when several
 * are), else 'other'. .vidcc/state.json is re-read only when it changed. */
const stageCache = new Map<string, { mtime: number; stage: StageName | 'other' }>()
export function currentStage(dir: string): StageName | 'other' {
  const f = join(dir, '.vidcc', 'state.json')
  let mtime = 0
  try { mtime = statSync(f).mtimeMs } catch { return 'other' }
  const c = stageCache.get(f)
  if (c && c.mtime === mtime) return c.stage
  const st = readJson<{ stages?: Record<string, { status?: string }> } | null>(f, null)?.stages ?? {}
  const running = STAGES.filter((k) => st[k]?.status === 'running')
  const stage = running.length ? running[running.length - 1] : 'other'
  stageCache.set(f, { mtime, stage })
  return stage
}

/** How many stages are done (the app compacts the agent's context when this grows). */
export function stagesDone(dir: string): number {
  const st = readJson<{ stages?: Record<string, { status?: string }> } | null>(join(dir, '.vidcc', 'state.json'), null)?.stages ?? {}
  return STAGES.filter((k) => st[k]?.status === 'done').length
}

export function addLimitWait(dir: string, ms: number): void {
  update(dir, (u) => { u.limitWaits += 1; u.limitWaitMs += Math.max(0, ms) })
}

export const totalTokens = (u: UsageTotals) => u.tokens.input + u.tokens.output + u.tokens.cacheRead + u.tokens.cacheWrite

// ------------------------------------------------------------------ the plan's usage windows
// One file per agent, as each runs on its own plan: limits.json (Claude, as before), limits-codex.json (ChatGPT).
const limitsFile = (kind: AgentKind) => join(app.getPath('userData'), kind === 'claude' ? 'limits.json' : `limits-${kind}.json`)
const limits = new Map<AgentKind, PlanLimits | null>()

/** Claude Code's resetsAt is in seconds. */
const ms = (sec: unknown) => (typeof sec === 'number' && sec > 0 ? sec * 1000 : undefined)

export interface RateInfo {
  status?: string; resetsAt?: number; rateLimitType?: string; utilization?: number
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }>
}

export function noteLimits(info: RateInfo, kind: AgentKind = 'claude'): PlanLimits {
  const windows: PlanWindow[] = Object.entries(info.unifiedWindows ?? {}).map(([type, w]) => ({
    type, utilization: Number(w.utilization ?? 0), resetsAt: ms(w.resetsAt), status: w.status
  }))
  if (!windows.length && info.rateLimitType && info.utilization != null) {
    windows.push({ type: info.rateLimitType, utilization: Number(info.utilization), resetsAt: ms(info.resetsAt), status: info.status })
  }
  const prev = getLimits(kind)
  const l: PlanLimits = {
    status: info.status ?? 'allowed', type: info.rateLimitType, resetsAt: ms(info.resetsAt),
    windows: windows.length ? windows : prev?.windows ?? [], at: Date.now()
  }
  limits.set(kind, l)
  try { writeJson(limitsFile(kind), l) } catch { /* userData not writable */ }
  if (kind === 'claude') push({ kind: 'limits', limits: l }) // the UI shows the Claude plan's windows
  return l
}

export function getLimits(kind: AgentKind = 'claude'): PlanLimits | null {
  if (!limits.has(kind)) limits.set(kind, readJson<PlanLimits | null>(limitsFile(kind), null))
  return limits.get(kind) ?? null
}

/** When the rejected window opens again (ms), from a rate_limit_event or a "…|<epoch>" result text. */
export function resetTime(info: RateInfo | null, text: string): number | undefined {
  const rejected = Object.values(info?.unifiedWindows ?? {}).filter((w) => w.status === 'rejected').map((w) => ms(w.resetsAt) ?? 0)
  const fromText = /\|(\d{10})\b/.exec(text)
  return ms(info?.resetsAt) ?? (rejected.length ? Math.max(...rejected) : undefined) ?? (fromText ? Number(fromText[1]) * 1000 : undefined)
}

// ------------------------------------------------------------------ estimate per video
const minutesCache = new Map<string, { mtime: number; minutes: number | null }>()

/** The video's length in minutes (work/plan.json duration), cached by the file's mtime. */
export function videoMinutes(dir: string): number | null {
  const f = join(dir, 'work', 'plan.json')
  let mtime = 0
  try { mtime = statSync(f).mtimeMs } catch { return null }
  const c = minutesCache.get(f)
  if (c && c.mtime === mtime) return c.minutes
  const d = readJson<{ duration?: number } | null>(f, null)?.duration
  const minutes = typeof d === 'number' && d > 0 ? d / 60 : null
  minutesCache.set(f, { mtime, minutes })
  return minutes
}

/** Average use per minute of video over the delivered projects (null until there is one). */
export function estimate(projects: { dir: string; state: ProjectState; usage: UsageTotals | null }[]): UsageEstimate | null {
  let n = 0, minutes = 0
  const sum = { turns: 0, apiCalls: 0, durationMs: 0, tokens: 0, costUsd: 0 }
  for (const p of projects) {
    const m = videoMinutes(p.dir)
    if (p.state.stages.deliver?.status !== 'done' || !p.usage?.turns || !m) continue
    n++
    minutes += m
    sum.turns += p.usage.turns
    sum.apiCalls += p.usage.apiCalls
    sum.durationMs += p.usage.durationMs
    sum.tokens += totalTokens(p.usage)
    sum.costUsd += p.usage.costUsd
  }
  if (!n || !minutes) return null
  const per = (x: number) => x / minutes
  return {
    projects: n, minutes,
    perMinute: { turns: per(sum.turns), apiCalls: per(sum.apiCalls), durationMs: per(sum.durationMs), tokens: per(sum.tokens), costUsd: per(sum.costUsd) }
  }
}
