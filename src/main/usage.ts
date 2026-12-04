// What the agent uses (0.3): per-project totals from Claude Code's result events
// (.vidcc/usage.json), the Claude plan's usage windows from rate_limit_event (account-wide,
// <userData>/limits.json) and an estimate of what one video takes, from the delivered projects.
import { app } from 'electron'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { PlanLimits, PlanWindow, ProjectState, UsageEstimate, UsageTotals } from '@shared/types'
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

/** One finished turn. `use` is that turn alone (Claude Code's own figures are per process). */
export function addTurn(dir: string, apiCalls: number, durationMs: number, use: TurnUse): void {
  update(dir, (u) => {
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

export function addLimitWait(dir: string, ms: number): void {
  update(dir, (u) => { u.limitWaits += 1; u.limitWaitMs += Math.max(0, ms) })
}

export const totalTokens = (u: UsageTotals) => u.tokens.input + u.tokens.output + u.tokens.cacheRead + u.tokens.cacheWrite

// ------------------------------------------------------------------ the plan's usage windows
const limitsFile = () => join(app.getPath('userData'), 'limits.json')
let limits: PlanLimits | null | undefined

/** Claude Code's resetsAt is in seconds. */
const ms = (sec: unknown) => (typeof sec === 'number' && sec > 0 ? sec * 1000 : undefined)

export interface RateInfo {
  status?: string; resetsAt?: number; rateLimitType?: string; utilization?: number
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }>
}

export function noteLimits(info: RateInfo): PlanLimits {
  const windows: PlanWindow[] = Object.entries(info.unifiedWindows ?? {}).map(([type, w]) => ({
    type, utilization: Number(w.utilization ?? 0), resetsAt: ms(w.resetsAt), status: w.status
  }))
  if (!windows.length && info.rateLimitType && info.utilization != null) {
    windows.push({ type: info.rateLimitType, utilization: Number(info.utilization), resetsAt: ms(info.resetsAt), status: info.status })
  }
  const prev = getLimits()
  const l: PlanLimits = {
    status: info.status ?? 'allowed', type: info.rateLimitType, resetsAt: ms(info.resetsAt),
    windows: windows.length ? windows : prev?.windows ?? [], at: Date.now()
  }
  limits = l
  try { writeJson(limitsFile(), l) } catch { /* userData not writable */ }
  push({ kind: 'limits', limits: l })
  return l
}

export function getLimits(): PlanLimits | null {
  if (limits === undefined) limits = readJson<PlanLimits | null>(limitsFile(), null)
  return limits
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
