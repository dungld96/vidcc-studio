// What the agent machinery (agent.ts) needs from a coding-agent CLI, and which one a project uses.
// agent.ts keeps everything that does not depend on the CLI: the session, the queue of messages,
// recovery after a crash, the plan's usage limit, compaction at stage boundaries, the feed and
// usage files. A driver (claude.ts) starts the CLI, writes to it and turns what it prints into
// AgentEvents. A project's agent is chosen when it is created and never changes afterwards.
import type { AgentKind, ProjectMeta } from '@shared/types'
import type { RateInfo, TurnUse } from './usage'
import { claudeDriver } from './claude'

/** One model call of the turn as it streams, for the usage split by stage. */
export interface ModelCall { id: string; ctx: number; w: number; model: string }

/** What a CLI's output means for the app, in the order it happened. */
export type AgentEvent =
  | { kind: 'turnStarted'; model: string; session?: string }
  /** the CLI retries by itself; `limited`: because of the plan's rate limit (a pause, not an error) */
  | { kind: 'retry'; limited: boolean; text: string }
  | { kind: 'compacted'; preTokens: number; auto: boolean }
  /** a subagent finished; its own model calls do not stream */
  | { kind: 'subagentDone'; key: string; tokens: number; toolUses: number; durationMs: number; status: string }
  | { kind: 'notice'; text: string }
  | { kind: 'rateLimit'; info: RateInfo }
  /** the model said something; `sub`: inside a subagent (counted, not shown) */
  | { kind: 'modelCall'; sub: boolean; call: ModelCall | null }
  | { kind: 'text'; text: string }
  | { kind: 'toolUse'; tool: string; toolId: string; text: string }
  | { kind: 'toolResult'; toolId: string; isError: boolean; text: string }
  /** the session to resume does not exist any more (the process exits next) */
  | { kind: 'resumeLost' }
  /** `use`: this turn alone; `limited`: the CLI's own sign that the plan refused the turn */
  | { kind: 'turnEnded'; isError: boolean; subtype: string; text: string; numTurns: number; durationMs: number;
      use: TurnUse; models: Record<string, TurnUse>; limited: boolean }

/** Why the process exited, when the app can do something about it. */
export type ExitReason = { kind: 'resumeLost' } | { kind: 'retry'; note: string } | null

export interface SpawnSpec { cmd: string; args: string[]; shell: boolean }

/** One project's connection to its CLI; it outlives the process (restarts keep what it learned). */
export interface AgentDriver {
  readonly kind: AgentKind
  /** shown to the human: the CLI ("Claude Code") and its plan ("gói Claude") */
  readonly name: string
  readonly plan: string
  /** Before every start: what the CLI needs in the project folder (skills, subagents). Problems are reported, not thrown. */
  prepare(dir: string, report: (text: string) => void): void
  /** A new process; per-process state (usage totals) starts over. */
  spawn(dir: string, sessionId: string, resume: boolean): SpawnSpec
  parse(line: string): AgentEvent[]
  /** What to write to the CLI for a message from the human or the app. */
  userMessage(text: string, sessionId: string): unknown
  interruptMessage(tag: string): unknown
  /** The message that compacts the context at a stage boundary, or null when the CLI has none. */
  readonly compactPrompt: string | null
  exitReason(code: number | null, stderr: string): ExitReason
}

/** The agent a project uses: chosen at creation, Claude Code for projects made before there was a choice. */
export function agentKindOf(meta: Pick<ProjectMeta, 'agentKind'> | null | undefined): AgentKind {
  return meta?.agentKind ?? 'claude'
}

export function createDriver(kind: AgentKind): AgentDriver {
  switch (kind) {
    case 'claude': return claudeDriver()
  }
}
