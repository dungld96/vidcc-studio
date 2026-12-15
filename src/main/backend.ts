// What the agent machinery (agent.ts) needs from a coding-agent CLI, and which one a project uses.
// agent.ts keeps everything that does not depend on the CLI: the session, the queue of messages,
// recovery after a crash, the plan's usage limit, compaction at stage boundaries, the feed and
// usage files. A driver (claude.ts, codex.ts) starts the CLI, writes to it and turns what it prints
// into AgentEvents. A project's agent is chosen when it is created and never changes afterwards.
import type { AgentKind, ProjectMeta } from '@shared/types'
import type { RateInfo, TurnUse } from './usage'
import { getSettings } from './settings'
import { claudeDriver, claudeProblem } from './claude'
import { codexDriver, codexProblem } from './codex'

/** One model call of the turn as it streams, for the usage split by stage. */
export interface ModelCall { id: string; ctx: number; w: number; model: string }

/** What a CLI's output means for the app, in the order it happened. */
export type AgentEvent =
  /** `data`: what the CLI needs to find the session again (kept in .vidcc/session.json, e.g. Codex's threadId) */
  | { kind: 'turnStarted'; model: string; session?: string; data?: Record<string, unknown> }
  /** the CLI retries by itself; `limited`: because of the plan's rate limit (a pause, not an error) */
  | { kind: 'retry'; limited: boolean; text: string }
  | { kind: 'compacted'; preTokens: number; auto: boolean }
  /** a subagent finished; its own model calls do not stream */
  | { kind: 'subagentDone'; key: string; tokens: number; toolUses?: number; durationMs: number; status: string }
  | { kind: 'notice'; text: string }
  | { kind: 'rateLimit'; info: RateInfo }
  /** the model said something; `sub`: inside a subagent (counted, not shown) */
  | { kind: 'modelCall'; sub: boolean; call: ModelCall | null }
  | { kind: 'text'; text: string }
  | { kind: 'toolUse'; tool: string; toolId: string; text: string }
  | { kind: 'toolResult'; toolId: string; isError: boolean; text: string }
  /** the session to resume does not exist any more (the process exits next) */
  | { kind: 'resumeLost' }
  /** `use`: this turn alone; `limited`: the CLI's own sign that the plan refused the turn; `interrupted`: stopped on request */
  | { kind: 'turnEnded'; isError: boolean; subtype: string; text: string; numTurns: number; durationMs: number;
      use: TurnUse; models: Record<string, TurnUse>; limited: boolean; interrupted?: boolean }

/** Why the process exited, when the app can do something about it. */
export type ExitReason = { kind: 'resumeLost' } | { kind: 'retry'; note: string } | null

export interface SpawnSpec { cmd: string; args: string[]; shell: boolean; env?: NodeJS.ProcessEnv }

/** The running process, for the driver: write one JSON line (false once it no longer reads), or end it. */
export interface DriverIO { write(obj: unknown): boolean; kill(): void }

/** One project's connection to its CLI; it outlives the process (restarts keep what it learned). */
export interface AgentDriver {
  readonly kind: AgentKind
  /** shown to the human: the CLI ("Claude Code") and its plan ("gói Claude") */
  readonly name: string
  readonly plan: string
  /** Before every start: what the CLI needs in the project folder (skills, subagents). Problems are reported, not thrown. */
  prepare(dir: string, report: (text: string) => void): void
  /** What keeps the agent from starting on this machine, as the wait note the human reads; null when nothing does. */
  blocker(): string | null
  /** A new process; per-process state (usage totals) starts over. */
  spawn(dir: string, sessionId: string, resume: boolean): SpawnSpec
  /** The process is running: what the CLI needs before the first message (a handshake), if anything. */
  start(io: DriverIO, dir: string, sessionId: string, resume: boolean): void
  parse(line: string, io: DriverIO): AgentEvent[]
  /** A message from the human or the app: it starts a turn, or the next one when a turn is running. */
  send(io: DriverIO, text: string, sessionId: string): void
  /** Stop the turn in progress (`tag` names why: int, stop). */
  interrupt(io: DriverIO, tag: string): void
  /** Compact the context at a stage boundary. The compaction runs as a turn of its own; returns what is pending
   * meanwhile (shown nowhere, kept like a message of the app's), or null when the CLI cannot. */
  compact(io: DriverIO, sessionId: string): string | null
  exitReason(code: number | null, stderr: string): ExitReason
}

/** What keeps an agent of this kind from running on this machine (no Git Bash, no Codex login…), or null. */
export function agentProblem(kind: AgentKind): string | null {
  switch (kind) {
    case 'claude': return claudeProblem()
    case 'codex': return codexProblem()
  }
}

/** The plan an agent runs on, as the human reads it. */
export const planOf = (kind: AgentKind): string => (kind === 'codex' ? 'gói ChatGPT' : 'gói Claude')

/** The agent a new project gets: Settings' choice, Codex only while its experimental switch is on (3.8). */
export function newProjectAgent(): AgentKind {
  const st = getSettings()
  return st.codexEnabled ? st.agentKind : 'claude'
}

/** The agent a project uses: chosen at creation, Claude Code for projects made before there was a choice. */
export function agentKindOf(meta: Pick<ProjectMeta, 'agentKind'> | null | undefined): AgentKind {
  return meta?.agentKind ?? 'claude'
}

export function createDriver(kind: AgentKind): AgentDriver {
  switch (kind) {
    case 'claude': return claudeDriver()
    case 'codex': return codexDriver()
  }
}
