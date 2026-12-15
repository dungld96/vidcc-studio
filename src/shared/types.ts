// Shared between main, preload and renderer. Mirrors the file contracts written
// by the Python toolkit (toolkit/*.py) and described in playbook/AGENT.md.

export const STAGES = ['ingest', 'analyze', 'research', 'review_assets', 'plan', 'render', 'qa', 'deliver'] as const
export type StageName = (typeof STAGES)[number]
/** 'interrupted' is set by the app only: the stage was 'running' when everything working on the
 * project stopped (app closed or crashed, agent stopped); whoever resumes it sets 'running' again. */
export type StageStatus = 'pending' | 'running' | 'waiting' | 'done' | 'failed' | 'skipped' | 'interrupted'

export interface StageState {
  status: StageStatus
  progress?: number
  message?: string
  startedAt?: number
  endedAt?: number
  updatedAt?: number
}

export interface ProjectState {
  stages: Partial<Record<StageName, StageState>>
  updatedAt?: number
}

export type StockKind = 'intro' | 'outro'
/** A clip of a channel's intro/outro library (3.5). On disk (channel.json "clips") `file` is relative to the
 * channel folder; the app hands out `path`, the absolute file. */
export interface StockClip {
  id: string
  kind: StockKind
  name: string
  path: string
  size: number
  addedAt: number
  missing?: boolean
  channelId?: string
}
export interface StockClipEntry extends Omit<StockClip, 'path' | 'missing' | 'channelId'> {
  file: string
}

// ------------------------------------------------------------------ channels (3.5)
/** <projectsRoot>/<channel>/channel.json: what is the channel's own, shared by its projects. A project folder
 * lives in its channel's folder and keeps a copy of what it uses (`ProjectMeta.channel`), so changing the
 * channel later never changes an existing project until the human presses "Cập nhật theo kênh". */
export interface ChannelConfig {
  id: string
  name: string
  /** the channel's one language (ISO 639-1: 'ja', 'en', 'vi', …): subtitles, thumbnails and titles are in it */
  language: string
  createdAt: number
  updatedAt: number
  /** bumped whenever something a project copies changes (name, language) */
  rev: number
  /** 'draft' until the human activates it (the channel assistant, 3.5 step 5); channels made by hand start active */
  status: 'draft' | 'active'
  /** intro/outro library and the clips picked for new projects */
  clips: StockClipEntry[]
  defaultIntro: string | null
  defaultOutro: string | null
  /** what a new project of the channel starts with (3.5 step 4) */
  defaults: ChannelDefaults
  /** Drive folder the channel's videos are delivered to (the human still presses upload) */
  driveFolder: { folderId: string; url: string } | null
  /** the music library's sets this channel's videos draw from ('*' = the whole library; none: the generated score) */
  musicSets?: string[]
}
/** A new project's starting point. `brief`, `mode`, `light` fill the form; `render` / `audio` become the project's
 * work/render.json / work/audio.json (only the keys set); `notes` is copied into the project (channel/notes.md) as the
 * channel's standing instructions to the agent and follows "Cập nhật theo kênh". */
/** What the channel page saves in one go ("Lưu"): only the parts that changed. */
export interface ChannelEdits {
  name?: string
  language?: string
  defaults?: ChannelDefaults
  /** the delivery folder's link ('' = none) */
  driveUrl?: string
  style?: { style: ChannelStyle; guide: string }
  thumb?: { style: ThumbStyle; guide: string }
}

export interface ChannelDefaults {
  brief: string
  notes: string
  mode: ProjectMode
  light: boolean
  render: { subtitles?: boolean; sub_size?: number; grain?: number; crossfade?: number }
  audio: Partial<Pick<AudioConfig, 'music' | 'mood' | 'level_db' | 'duck_db' | 'chapter_accents'>>
  /** how the channel's YouTube titles are written (3.7); unset: `titleRulesOf` gives the language's defaults.
   * A project copies it into channel/title.json (toolkit/title.py reads it); it follows "Cập nhật theo kênh". */
  title?: TitleRules
}

/** A channel's YouTube title rules (⚙ Kênh → Tiêu đề video). */
export interface TitleRules {
  /** the channel's own prompt: how to write and pick its titles (the agent follows it) */
  guide: string
  /** length in characters */
  min: number
  max: number
  /** how many candidates the agent writes before picking one */
  candidates: number
}
const CJK_LANGS = ['ja', 'zh', 'ko']   // also in toolkit/title.py (default_rules)
export const DEFAULT_TITLE_GUIDE = [
  '- Nói rõ video là gì: điều cụ thể nhất đứng đầu (một con số, một nhân vật, một cảnh trong chính video này).',
  '- Khoảng 25 ký tự đầu phải đủ hấp dẫn: điện thoại chỉ hiện chừng đó.',
  '- Không mở đầu bằng thẻ 【…】 hay [ … ].',
  '- Viết cùng lúc với chữ trên thumbnail nhưng không lặp lại chữ đó: thumbnail gây tò mò, tiêu đề nói video là gì.',
  '- Không giật tít sai sự thật, không viết hoa toàn bộ, không dùng các cụm sáo rỗng của mảng này.',
  '- Chọn phương án cụ thể và đúng với nội dung nhất; ghi một dòng lý do cho mỗi phương án.'
].join('\n')
/** The rules in force: what the channel set, else the defaults for its language (CJK titles are shorter). */
export function titleRulesOf(language: string, set?: Partial<TitleRules> | null): TitleRules {
  const cjk = CJK_LANGS.includes(language)
  const base: TitleRules = { guide: DEFAULT_TITLE_GUIDE, min: cjk ? 30 : 45, max: cjk ? 40 : 70, candidates: 5 }
  return { ...base, ...Object.fromEntries(Object.entries(set ?? {}).filter(([, v]) => v !== undefined && v !== null)) }
}
/** Why the rules cannot be saved, or null. */
export function titleRulesProblem(r: TitleRules): string | null {
  const int = (n: unknown, lo: number, hi: number) => Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi
  if (!int(r.min, 1, 100) || !int(r.max, 1, 100) || r.min > r.max) return 'Độ dài tiêu đề: hai số nguyên 1–100, tối thiểu không lớn hơn tối đa'
  if (!int(r.candidates, 1, 10)) return 'Số phương án tiêu đề: 1–10'
  if (typeof r.guide !== 'string') return 'Hướng dẫn tạo tiêu đề không hợp lệ'
  return null
}

/** YouTube's limit on a video description (characters); `<` and `>` are refused too. */
export const DESCRIPTION_MAX = 5000
export const descriptionLength = (text: string): number => [...text.normalize('NFC')].length
/** What keeps output/description.txt from being pasted into YouTube as it is ([] = fine). */
export function descriptionProblems(text: string): string[] {
  const out: string[] = []
  const n = descriptionLength(text.trim())
  if (n > DESCRIPTION_MAX) out.push(`dài ${n} ký tự, YouTube cho tối đa ${DESCRIPTION_MAX}`)
  if (/[<>]/.test(text)) out.push('có ký tự < hoặc >, YouTube không nhận')
  return out
}

/** output/titles.json (toolkit/title.py): the title candidates, the one picked and how it checks. */
export interface TitleFile {
  candidates: { text: string; why?: string }[]
  /** index into candidates, or null for a title typed by hand */
  pick: number | null
  title: string
  /** 'human': picked or typed in the app; the agent never replaces it */
  by: 'agent' | 'human'
  /** the thumbnail's headline, to keep the two from saying the same */
  headline?: string
  rules?: TitleRules
  length: number
  check: { ok: boolean; hard: boolean; text: string }[]
  at: number
}
export const CHANNEL_DEFAULTS: ChannelDefaults = { brief: '', notes: '', mode: 'guided', light: false, render: {}, audio: {} }
/** The part of the channel a project copies when it is created (project.json "channel"). */
export interface ChannelSnapshot {
  id: string
  name: string
  language: string
  rev: number
}
export interface ChannelSummary extends ChannelConfig {
  dir: string
  projects: number
  /** the channel signed in to Google with its own account (else the shared one is used) */
  googleOwn: boolean
}
/** <channel>/style/style.json (toolkit/styles/<template>, 1.9): the channel's production style. The keys the app edits
 * are typed, the rest pass through; how to use them is in guide.md next to it. */
export interface ChannelStyle {
  template?: string
  name?: string
  description?: string
  look?: {
    grade?: { saturation?: number; contrast?: number; tint?: [number, number, number] }
    vignette?: number
    zoom?: [number, number]
    card_dim?: number
    fonts?: { card?: 'serif' | 'sans'; label?: 'serif' | 'sans'; subtitle?: 'serif' | 'sans' }
    colors?: Record<string, string>
    label_opacity?: number
    [k: string]: unknown
  }
  music?: { palette?: string; moods?: MusicMood[]; [k: string]: unknown }
  sfx?: SfxStyle
  [k: string]: unknown
}
/** The channel's sound effects (style.json "sfx"). */
export interface SfxStyle {
  enabled: boolean
  /** what plays on each kind of moment (a sound name, null = nothing) */
  accents: { opening?: string | null; chapter?: string | null; map?: string | null; label?: string | null }
  max_per_minute: number
  ambience: boolean
  /** the sounds the agent may use */
  sounds: string[]
  accent_db: number
  ambience_db: number
  /** sounds from the internet (sfx.py search / get) */
  online?: { enabled: boolean; sources: ('commons' | 'freesound')[]; licenses: string[] }
  [k: string]: unknown
}
/** A production-style template (toolkit/styles/<id>): one per genre; `description` says what kind of channel it suits. */
export interface StyleTemplate { id: string; name: string; description: string }

/** <channel>/thumbnail/style.json (skills/yt-thumbnail/profiles/*): the keys the app edits are typed, the rest pass through. */
export interface ThumbStyle {
  channel?: string                       // the brand mark drawn on every thumbnail ('' = none)
  language?: string
  font_files?: { sans?: string; serif?: string }   // a bundled font name or "fonts/<file>"
  layouts?: string[]
  motif?: { underline?: boolean; [k: string]: unknown }
  text?: { count?: 'chars' | 'words'; headline_max?: number; line_max?: number; label_max?: number; [k: string]: unknown }
  colors?: Record<string, string>
  preview?: { headline?: string[]; label?: string; [k: string]: unknown }
  [k: string]: unknown
}
export interface ThumbProfile {
  style: ThumbStyle
  guide: string
  fonts: { value: string; label: string }[]
}
export interface ThumbCheckLine { ok: boolean; hard: boolean; text: string }
export interface ThumbPreview { images: { layout: string; file: string; check: ThumbCheckLine[] }[] }

// ------------------------------------------------------------------ channel assistant (3.5 step 5)
/** The fields of a channel draft (toolkit/channel.py FIELDS). */
export type DraftField = 'name' | 'language' | 'brief' | 'notes' | 'title' | 'mode' | 'light' | 'render' | 'audio'
  | 'brand' | 'colors' | 'fonts' | 'text' | 'layouts' | 'preview' | 'guide' | 'look' | 'music' | 'sfx' | 'production'
export type DraftSource = 'user' | 'research' | 'assumption' | 'human'
export interface DraftCheckItem { field: string; text: string }
export interface DraftCheck { ok: boolean; missing: DraftCheckItem[]; problems: DraftCheckItem[]; assumed: string[]; proposals: number }
/** What the review screen shows: <channel>/assistant/draft/ as it is now. */
export interface ChannelDraft {
  assistantId: string
  values: Record<DraftField, unknown>
  sources: Partial<Record<DraftField, { by: DraftSource; note: string }>>
  human: DraftField[]
  proposals: { field: DraftField; value: unknown; by: DraftSource; note: string }[]
  preview: { digest: string; images: { layout: string; file: string | null; check: ThumbCheckLine[] }[] } | null
  check: DraftCheck | null
  research: string
  /** the draft differs from the channel (there is something to apply) */
  pending: boolean
  fonts: { value: string; label: string }[]
}

export const LANGUAGES: [string, string][] = [
  ['ja', 'Tiếng Nhật'], ['en', 'Tiếng Anh'], ['vi', 'Tiếng Việt'], ['zh', 'Tiếng Trung'], ['ko', 'Tiếng Hàn'],
  ['fr', 'Tiếng Pháp'], ['de', 'Tiếng Đức'], ['es', 'Tiếng Tây Ban Nha']
]
export const languageName = (code: string): string => LANGUAGES.find(([c]) => c === code)?.[1] ?? code
export const snapshotOf = (c: ChannelConfig): ChannelSnapshot => ({ id: c.id, name: c.name, language: c.language, rev: c.rev })
/** Intro/outro chosen for a project (copied into project.json; read by toolkit/assemble.py). */
export interface ChannelClipRef {
  id: string
  name: string
  path: string
}

export interface ProjectMeta {
  id: string
  name: string
  brief: string
  createdAt: number
  source: { kind: 'local'; path: string } | { kind: 'drive'; folderId: string; url: string }
  deliverTo?: { kind: 'drive'; folderId: string } | null
  light?: boolean       // also export output/final_light.mp4 (720p preview)
  intro?: ChannelClipRef | null
  outro?: ChannelClipRef | null
  /** what the project copied from its channel (3.5); none for a project not yet in a channel */
  channel?: ChannelSnapshot
  /** 'channel-assistant' (3.5 step 5): not a video but the channel assistant's workspace (<channel>/assistant/),
   * run by the same agent machinery with playbook/CHANNEL.md; never listed among the projects */
  kind?: 'project' | 'channel-assistant'
  assistant?: { channelId: string; autoDecide: boolean; pickTemplate?: boolean }
  /** The coding agent that works on the project: chosen when it is created (Settings `agentKind`), never changed
   * once its agent has started (`.vidcc/session.json` `started`). Missing = 'claude' (projects made before the choice). */
  agentKind?: AgentKind
  model?: string
  autoStart?: boolean   // "Tạo & bắt đầu": the agent starts once the inputs are in
  /** 'auto' (0.5): the agent works from the inputs to a finished delivery without asking anything and the
   * human can only watch; when the run ends (delivered, failed, handed over) the project is 'guided' again. */
  mode?: ProjectMode
  autoRun?: AutoRun
  import?: { status: 'running' | 'done' | 'failed' | 'cancelled'; at: number; message?: string }
}

export type ProjectMode = 'guided' | 'auto'

/** The coding-agent CLI that runs a project's agent (`src/main/backend.ts`). */
export type AgentKind = 'claude' | 'codex'

/** One fully autonomous run (project.json "autoRun", written by the app). No `outcome` = running. */
export interface AutoRun {
  startedAt: number
  /** blocked: the pre-flight check failed (nothing started) · delivered · failed: the agent marked a stage failed ·
   * stalled: it kept stopping without progress · handed_over: the human switched to guided mode */
  outcome?: 'blocked' | 'delivered' | 'failed' | 'stalled' | 'handed_over'
  endedAt?: number
  reason?: string
  nudges: number        // "continue" messages the app sent when a turn ended early
  idle: number          // of those, in a row without any progress on disk
  sig?: string          // progress signature at the last nudge
  /** times a material stage (research, review_assets, plan) marked failed was sent back to other sources and generated
   * visuals instead of ending the run */
  materialRetries?: number
}

/** Running in autonomous mode right now: the app refuses the human's edits. */
export const autoRunning = (m: Pick<ProjectMeta, 'mode' | 'autoRun'> | null | undefined): boolean =>
  m?.mode === 'auto' && !!m.autoRun && !m.autoRun.outcome

export interface ProjectSummary extends ProjectMeta {
  dir: string
  /** the channel whose folder holds the project (where it is, not what it copied); null: not in a channel */
  channelId: string | null
  state: ProjectState
  agent: AgentStatus
  openApprovals: number
  hasOutput: boolean
  /** the deliver stage is done and output/final.mp4 exists (`isDelivered` in projects.ts): nothing left to queue */
  delivered: boolean
  usage: UsageTotals | null
  limitWait: LimitWait | null
  videoMinutes: number | null   // work/plan.json duration, once planned
}

export interface Asset {
  id: string
  uid: string
  keys: string[]
  source: string
  title: string
  kind: 'image' | 'clip' | 'film'
  file?: string
  video_url?: string
  page?: string
  date?: string
  license?: string
  status: 'pending' | 'approved' | 'rejected'
  reason?: string
  status_by?: 'human'                  // decided in the app: toolkit and agent never change it
  decidedAt?: number
  w?: number
  h?: number
  generated?: boolean
  quality?: 'ok' | 'soft' | 'blurry'   // toolkit/enhance.py: how it will look on the 1080p canvas
  enhanced?: string                    // sharpened copy used by render.py instead of `file`
  enhance_tried?: number              // enhance.py: too little real detail even for AI, no better scan: replace if prominent
  enhance_reverted?: 'human' | 'agent' // back to the original ("Dùng ảnh gốc" / enhance.py revert): enhance.py run leaves it
  enhance?: { methods: ('source' | 'ai')[]; from: [number, number]; to: [number, number]; source_url?: string }
}

export interface Shot {
  id: string               // "t" + start time in 1/100 s (plan.py, M2); older plans: "sh0000"
  kind: 'opening' | 'chapter' | 'image' | 'clip'
  s: number
  e: number
  asset?: string | null
  file?: string | null
  label?: string | null
  text?: string
  title?: string
  subtitle?: string
  num?: string
  locked?: boolean
  cue_text?: string        // chapter cards: the subtitle the chapter starts at (plan.py re-finds it after SRT edits)
  cue?: number             // chapter cards: the "cue" structure.json gave (a changed one is a deliberate move)
  picked?: 'qa'            // the agent chose this picture while reviewing the shots (plan.py keeps it, 1.2)
}

/** work/qa.json (toolkit/review_shots.py, 1.2): the agent's review of each shot's picture. An entry
 * counts only while the shot still shows `asset` (a re-plan or a human edit makes it unreviewed). */
export type QaIssue = 'mismatch' | 'period' | 'duplicate' | 'quality' | 'other'
export interface QaEntry { asset?: string | null; verdict: 'ok' | 'flagged' | 'fixed'; issues?: QaIssue[]; note?: string; at: number }
export interface QaFile { shots: Record<string, QaEntry>; updatedAt?: number }

/** The review that still applies to a shot, or null. */
export const qaOf = (qa: QaFile | null | undefined, s: Pick<Shot, 'id' | 'asset'>): QaEntry | null => {
  const e = qa?.shots?.[s.id]
  return e && (e.asset ?? null) === (s.asset ?? null) ? e : null
}

/** A shot edit made in the app. `base_s` is the shot's start time when it was edited:
 * the edit applies only while a shot with the same id still starts there, so an edit
 * never lands on another shot after the plan was rebuilt. */
export type ShotEdit = Partial<Omit<Shot, 'id'>> & { id: string; base_s: number }
export interface PlanSaveResult {
  applied: string[]   // shot ids written to work/plan.json
  skipped: string[]   // ids of edits that no longer match a shot (plan changed meanwhile)
}

/** .vidcc/locks/<name>.lock, shared with toolkit/vidcc/common.py project_lock / hold_lock.
 * "plan" guards work/plan.json, "manifest" work/assets/manifest.json (held by fetch_assets,
 * enhance, clips cut, maps, assets.py for their whole run), "approvals" .vidcc/approvals.json,
 * "audio" work/audio.json. */
export interface LockInfo {
  pid: number
  owner: string       // "app" or "agent" (VIDCC_OWNER of the toolkit run)
  since: number       // seconds since epoch
}

export interface Plan {
  title: string
  subtitle: string
  duration: number
  chapters: { num: string; title: string; s: number; cue_text?: string; cue?: number }[]
  shots: Shot[]
  assets_seen?: string[]   // asset ids plan.py knew: keys that gain assets since get their shots re-picked (M2)
  orphaned_locked?: OrphanShot[]   // plan.py: locked shots that fit nowhere after a rebuild
}

/** A shot the human locked that no longer fits the plan's timing (plan.py keeps it, never
 * drops it). `s`/`e` are where it was. The app re-applies it to the shot now at `s`, or discards it. */
export type OrphanShot = Shot & { oid: string; orphanedAt: number }

/** The shot an orphan would be re-applied to: the one now covering its old start, of a compatible kind. */
export function orphanTarget(plan: Plan, o: OrphanShot): Shot | null {
  const t = plan.shots.find((s) => o.s >= s.s - 0.001 && o.s < s.e)
  if (!t) return null
  const visual = (k: string) => k === 'image' || k === 'clip'
  return (o.kind === 'chapter' && t.kind === 'chapter') || (visual(o.kind) && visual(t.kind)) ? t : null
}

export interface Approval {
  id: string
  title: string
  detail: string
  options: string[]
  files: string[]
  stage?: StageName
  status: 'open' | 'answered'
  /** 'agent': decided by the agent itself in autonomous mode (state.py approval --decision) */
  answered_by?: 'human' | 'agent'
  answer?: string
  note?: string
  createdAt: number
  answeredAt?: number
}

/** 'limited': the Claude plan's usage limit was reached; the agent resumes by itself when it resets (0.3). */
export type AgentStatus = 'stopped' | 'starting' | 'working' | 'idle' | 'error' | 'limited'

/** What the agent has used on a project, from Claude Code's result events (.vidcc/usage.json, written by the app). */
export interface UsageTotals {
  turns: number                 // agent turns (one per result)
  apiCalls: number              // model requests inside those turns (sum of num_turns)
  durationMs: number            // time the agent was working
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  costUsd: number               // what the same tokens would cost on the API (an estimate; the plan is not billed per token)
  limitWaits: number            // times it had to wait for the plan's usage limit
  limitWaitMs: number
  updatedAt: number
  /** Where the tokens went: each turn's tokens shared out by the stage running at each model call
   * (`other` = no stage running). Absent in projects from before 1.5. */
  byStage?: Partial<Record<StageName | 'other', UsageShare>>
  /** Per model: the main agent's and its subagents' (vidcc-reviewer) shares. */
  byModel?: Record<string, UsageShare>
  /** Times the context was compacted (by the app at a stage boundary, or by Claude Code itself). */
  compactions?: number
  /** Share of each plan window (five_hour, seven_day…) used while this project's agent ran: the rises of the
   * window's utilization between two rate_limit_events (0.35 = 35%; over 1 when it spanned several windows).
   * Account-wide figures: other use of the account at the same time counts too. */
  limitUse?: Record<string, number>
  /** The last utilization seen per window, to measure the next rise from. */
  limitSeen?: Record<string, { u: number; resetsAt?: number }>
}

export interface UsageShare { tokens: number; costUsd: number; calls: number }

/** A usage window of the Claude plan, as the latest rate_limit_event reported it (account-wide). */
export interface PlanWindow { type: string; utilization: number; resetsAt?: number; status?: string }
export interface PlanLimits {
  status: string                // allowed | allowed_warning | rejected
  type?: string                 // the window this status is about (five_hour, seven_day…)
  resetsAt?: number             // ms
  windows: PlanWindow[]         // utilization 0..1, resetsAt in ms
  at: number
}

/** The agent waits for the plan's usage limit to reset, then resumes (agent_run.json "limit"). */
export interface LimitWait { until: number; type?: string; since: number }

/** Average use per minute of finished video, over the projects that were delivered. */
export interface UsageEstimate {
  projects: number
  minutes: number               // their total video length
  perMinute: { turns: number; apiCalls: number; durationMs: number; tokens: number; costUsd: number }
}

// Normalised event shown in the activity feed (persisted to .vidcc/events.jsonl).
export interface FeedEvent {
  t: number
  type:
    | 'user'          // message the human sent
    | 'assistant'     // agent prose
    | 'tool_use'      // agent tool call
    | 'tool_result'   // tool output (truncated)
    | 'system'        // session init, retries, notices
    | 'result'        // end of a turn (cost, duration)
    | 'app'           // something the app did (render job, upload...)
    | 'error'
  text: string
  tool?: string
  toolId?: string
  isError?: boolean
  data?: Record<string, unknown>
}

export interface JobInfo {
  id: string
  kind: 'render' | 'plan' | 'assemble' | 'still' | 'upload' | 'download' | 'setup' | 'music' | 'mix' | 'enhance' | 'thumbnail'
  label: string
  status: 'running' | 'done' | 'failed'
  progress?: number
  message?: string
  startedAt: number
  endedAt?: number
  log?: string       // .vidcc/logs/<time>-<kind>.log: the full output of a toolkit run
}

export interface Settings {
  /** The agent new projects get (ProjectMeta.agentKind); a project keeps the one it started with. */
  agentKind: AgentKind
  /** the Codex CLI (`codex`, or a path to codex.exe / codex.cmd) */
  codexPath: string
  /** Codex's model and reasoning effort for new turns ('' = Codex's default) */
  codexModel: string
  codexEffort: '' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
  /** the vidcc-reviewer subagent's model under Codex ('' = the main agent's) */
  codexReviewModel: string
  claudePath: string
  pythonPath: string
  gitBashPath: string
  projectsRoot: string
  model: string
  effort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  /** The vidcc-reviewer subagent's model (it looks at contact sheets, shot sheets, sharpening results):
   * an alias (sonnet, haiku, opus…), a full id, or 'inherit' (the main agent's). */
  reviewModel: string
  permissionMode: 'acceptEdits' | 'auto'
  googleClientId: string
  googleClientSecret: string
  renderJobs: number
  /** @deprecated 3.5: intro/outro defaults belong to the channel; read once by the migration (channels.ts) */
  defaultIntro?: string | null
  /** @deprecated see defaultIntro */
  defaultOutro?: string | null
  /** the channel the app shows (Home, new projects); null: none chosen yet */
  currentChannel: string | null
  language: string
  // OpenAI-compatible image API for thumbnail pictures (optional; the key is kept encrypted)
  imageApiEnabled: boolean
  imageApiBaseUrl: string   // e.g. https://api.openai.com/v1
  imageApiKey: string
  imageApiModel: string
  /** Remote control bots (3.6, `src/main/remote.ts`): each off unless switched on; tokens kept encrypted like imageApiKey */
  telegramEnabled: boolean
  telegramBotToken: string
  /** Slack (Socket Mode): the bot token (xoxb-…) sends, the app-level token (xapp-…, connections:write) receives */
  slackEnabled: boolean
  slackBotToken: string
  slackAppToken: string
  /** Freesound (1.9, sound effects): searched through the app's local proxy, which adds the key (kept encrypted): the
   * agent and the toolkit never see it */
  freesoundEnabled: boolean
  freesoundApiKey: string
}

export type BotVia = 'telegram' | 'slack'
/** A remote control bot as the main process runs it (Settings → Telegram bot / Slack bot). The paired person lives in
 * <userData>/telegram.json / slack.json, not in Settings (the settings page saves the whole object). */
export interface BotStatus {
  /** off: switched off · no-token · starting · running · retrying: no connection, trying again · stopped: given up (`reason`) */
  state: 'off' | 'no-token' | 'starting' | 'running' | 'retrying' | 'stopped'
  reason?: string
  /** the bot's name (@username on Telegram), once the service answered */
  bot?: string
  /** the one account the bot listens to */
  paired: { name: string } | null
  /** a pairing in progress: the code to send (`/start <code>` on Telegram, `ghepnoi <code>` on Slack) and until when it works */
  pairing?: { code: string; until: number }
}

// work/audio.json — mirrors AUDIO_DEFAULTS in toolkit/vidcc/common.py
export type MusicMood = 'somber' | 'tense' | 'hopeful' | 'calm'
export interface AudioConfig {
  music: boolean
  /** generated: music.py's score · library: the channel's clips, one per chapter (musiclib.py, work/music_cues.json) ·
   * file: the human's own track */
  source: 'generated' | 'library' | 'file'
  file: string | null
  mood: MusicMood
  level_db: number
  duck_db: number
  chapter_accents: boolean
  target_lufs: number
  seed: number | null      // variation of the generated score; null = the default one
  /** sound effects in this project's mix, when the channel's style has them (1.9) */
  sfx: boolean
}
export const AUDIO_DEFAULTS: AudioConfig = {
  music: true, source: 'generated', file: null, mood: 'somber', level_db: -10, duck_db: 8,
  chapter_accents: true, target_lufs: -14, seed: null, sfx: true
}

/** One sound effect (work/sfx.json, toolkit/sfx.py). Automatic accents ("auto:<shot id>") follow the plan and are not
 * stored, only muted; the human's cues (by: human, or locked) are never changed by the agent. */
export interface SfxCue {
  id: string
  sound: string
  t: number                // seconds of the narration; a riser ends there, everything else starts there
  dur: number | null       // beds only
  gain_db: number
  by: 'auto' | 'agent' | 'human'
  locked?: boolean
  muted?: boolean
  note?: string
}
export interface SfxSound {
  name: string             // made here: a name; the channel's library: lib:<id>; fetched for this video: dl:<id>
  bed: boolean
  what: string
  kind?: 'made' | 'library' | 'download'
  license?: string | null  // cc0 | pd | cc-by | cc-by-sa | own
  credit?: string          // the description's line, for cc-by / cc-by-sa
  title?: string
  page?: string
  source?: string          // commons | freesound | channel
}
/** One sound of a library (<channel>/sfx/library.json, work/sfx/library.json). */
export interface SfxLibEntry {
  id: string
  name: string
  what: string
  bed: boolean
  file: string
  source: string
  ref?: string
  title?: string
  author?: string
  license: string
  license_name?: string
  url?: string
  page?: string
  at?: number
}
/** One edit by the human in the Audio tab (sfx.py … --by human). */
export type SfxEdit =
  | { op: 'add'; sound: string; at: number; dur?: number | null; gain?: number }
  | { op: 'set'; cue: string; at?: number; dur?: number | null; gain?: number; sound?: string; lock?: boolean }
  | { op: 'remove' | 'mute' | 'unmute'; cue: string }
/** What the Audio tab shows: the channel's settings, the cues, sfx.py check. */
export interface SfxState {
  active: boolean
  style: SfxStyle | null
  sounds: SfxSound[]
  cues: SfxCue[]
  problems: { hard: boolean; text: string }[]
}

/** toolkit/music.py --status: does work/audio/music.wav match the current settings? */
export interface MusicSettings {
  v: number; palette?: string; mood: MusicMood; seed: number; duration: number; chapters: number[]; accents: boolean; composedAt?: number
  /** source "library" (musiclib.py): the clip of each chapter, the stings at chapter changes, how many clips the library has */
  source?: 'library'
  cues?: { s: number; e: number; title: string; mood: string; clip: string | null }[]
  stings?: { t: number; clip: string }[]
  library?: number
}
/** The app's music library (`musiclibrary.ts`): every clip once, in <projectsRoot>/_music/ (library.json + files/).
 * A channel picks sets (`ChannelConfig.musicSets`); a project gets the clips of its channel's sets as channel/music/
 * (`GROUP-NN title.mp3` + `.json`), which toolkit/musiclib.py reads. */
export type MusicGroup = 'BED' | 'TEN' | 'REV' | 'AFT' | 'STING'
export type MusicClipMood = 'investigation' | 'tension' | 'reveal' | 'aftermath' | 'sting'
export interface MusicClip {
  uid: string              // stable (usage, sets); the file in _music/files/ is <uid>.<ext>
  num: number              // with the group: the id the agent sees, BED-01 (0 while the clip has no group)
  group: MusicGroup | null // null: not labelled yet (see suggest); such a clip reaches no project
  title: string
  mood: MusicClipMood
  tags: string[]
  loop: boolean
  gain_db: number
  sets: string[]           // MusicSet ids
  ext: string              // .mp3
  origin: string           // the file name it was imported from
  length: number | null    // seconds, decoded
  lufs: number | null
  addedAt: number
  /** a group proposed at import (words in the file name, or the sound itself) for the human to accept */
  suggest?: { group: MusicGroup; why: string } | null
}
export interface MusicSet { id: string; name: string }
export interface MusicUse { project: string; name: string; at: number }
export interface MusicLibraryState {
  clips: (MusicClip & { id: string; uses: MusicUse[] })[]
  sets: MusicSet[]
  dir: string
  /** an import in progress */
  importing: { done: number; total: number } | null
  /** the toolkit is installed: files get measured and a suggested group (else only names are read) */
  analyzer: boolean
}
export interface MusicClipEdit {
  group?: MusicGroup; title?: string; mood?: MusicClipMood; loop?: boolean; gain_db?: number
  tags?: string[]; addTags?: string[]; removeTags?: string[]; addSets?: string[]; removeSets?: string[]
  /** take the suggested group */
  acceptSuggestion?: boolean
}

export interface MusicStatus {
  exists: boolean
  fresh: boolean
  changed: ('missing' | 'source' | 'v' | 'palette' | 'mood' | 'seed' | 'accents' | 'duration' | 'chapters' | 'cues' | 'stings' | 'clips' | 'settings')[]
  have: MusicSettings | null
  want: MusicSettings
  /** clips in the project's copy of the channel's music library (channel/music/), when the source is not "library" */
  library?: number
}

/** output/thumbnail_prompt/ written by skills/yt-thumbnail/scripts/prompt.py */
export interface ThumbPrompt {
  prompt: string           // picture only; text + brand are added back by make.py --background
  withText: string         // asks the image AI to write the Japanese text itself
  attach: string[]         // output/thumbnail_prompt/<file>, attach in this order
  source: string           // the thumbnail (output/...) whose spec was used
}
export interface ThumbImport {
  file: string | null      // output/thumbnail_ai_<n>.jpg
  ok: boolean              // passed check.py (no hard failure)
  report: string[]         // check.py lines (✓ / ✗ / !)
  note?: string            // how the picture was made (image API: endpoint used, fallback)
}

/** The words on a thumbnail, as its spec holds them: the headline style (headline + label) or the
 * older one (hook + title + title_accent). The human edits them in the app ("Sửa chữ"); the spec then
 * carries "text_by": "human" and the agent never rewrites them. */
export interface ThumbText {
  style: 'headline' | 'classic'
  headline: string[]       // 1-2 lines, the last is the punch (headline style)
  label: string
  hook: string             // older style
  title: string
  title_accent: string
  by: 'human' | 'agent'
  shared: string[]         // other thumbnails drawn from the same spec, re-made with it
}

/** File types the app opens with their default program (H6). Anything else is only shown in
 * its folder: .bat/.exe/.lnk/.html/... would *run*, and files in a project can come from the agent. */
export const SAFE_OPEN_EXT = [
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg',
  'txt', 'md', 'srt', 'vtt', 'json', 'csv', 'log', 'pdf', 'docx', 'xlsx'
]
export function isSafeToOpen(name: string): boolean {
  const m = /\.([^./\\]+)$/.exec(name)
  return !!m && SAFE_OPEN_EXT.includes(m[1].toLowerCase())
}

export interface CheckResult {
  name: string
  ok: boolean
  detail: string
  fix?: string
}

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  size?: string
}

export interface NewProjectInput {
  name: string
  brief: string
  source: { kind: 'local'; path: string } | { kind: 'drive'; url: string }
  deliverToSourceFolder: boolean
  light: boolean
  intro: string | null   // StockClip id, null = none
  outro: string | null
  autoStart: boolean
  mode: ProjectMode
  channelId: string
  /** deliver to the channel's Drive folder (when not to the source folder) */
  deliverToChannelFolder?: boolean
}

/** One segment of the current plan. `state` comes from work/segments/status.json
 * (render.py --check / after each render): fresh = rendered from exactly the current
 * content, stale = rendered from older content or boundaries, missing = not rendered. */
export interface SegmentInfo {
  n: number
  rendered: boolean
  /** file in work/segments to preview (named by content, M2): the fresh render, or the older one for a stale segment */
  file?: string
  a?: number
  b?: number
  state?: 'fresh' | 'stale' | 'missing'
}

export interface ProjectSnapshot {
  summary: ProjectSummary
  assets: Asset[]
  plan: Plan | null
  approvals: Approval[]
  outputs: { name: string; size: number; mtime: number }[]
  inputs: { name: string; size: number }[]
  jobs: JobInfo[]
  segments: SegmentInfo[]
  segmentsChecking: boolean          // render.py --check is recomputing status.json
  notesDelivered: number             // how many of .vidcc/app_notes.jsonl the agent has received
  audio: AudioConfig                 // work/audio.json with defaults (the agent may change it too)
  locks: Record<string, LockInfo>   // live locks only
  qa: QaFile | null                  // work/qa.json, the agent's shot review (1.2)
  titles: TitleFile | null           // output/titles.json, the YouTube title (3.7)
}

// <userData>/queue.json — the production queue (3.1): autonomous runs one after another, account-wide
export type QueueItemStatus = 'waiting' | 'running' | 'delivered' | 'failed' | 'removed'
export interface QueueItem {
  projectId: string
  name: string               // kept so the summary still reads when the project is gone
  addedAt: number
  status: QueueItemStatus
  startedAt?: number
  endedAt?: number
  /** how the autonomous run ended (AutoRun outcome), or 'skipped' when the queue could not start it */
  outcome?: NonNullable<AutoRun['outcome']> | 'skipped'
  reason?: string
}
export interface QueueState {
  /** "Chạy hàng đợi" was pressed and the queue was not paused since: it starts the next waiting item */
  running: boolean
  items: QueueItem[]
  startedAt?: number
  /** set when the queue ran out of waiting items */
  finishedAt?: number
}

/** Batch creation for the queue: one project per folder / Drive link, with a shared brief. */
export interface QueueBatchInput {
  /** one project each; `name` empty = named after the folder */
  sources: (NewProjectInput['source'] & { name?: string })[]
  brief: string
  light: boolean
  intro: string | null
  outro: string | null
  deliverToSourceFolder: boolean
  channelId: string
  deliverToChannelFolder?: boolean
}

/** Self-update (0.4, `src/main/updater.ts`). `off`: this build cannot update itself (`reason`);
 * `ready`: `version` is downloaded and installs on quit or on "Khởi động lại để cập nhật". */
export interface UpdateState {
  status: 'off' | 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'error'
  current: string
  version?: string
  /** 0..1 while downloading */
  progress?: number
  error?: string
  reason?: string
  checkedAt?: number
}

export type PushEvent =
  | { kind: 'feed'; projectId: string; event: FeedEvent }
  | { kind: 'agent-status'; projectId: string; status: AgentStatus }
  | { kind: 'project-changed'; projectId: string; what: string[] }
  | { kind: 'job'; projectId: string; job: JobInfo }
  | { kind: 'projects-changed' }
  | { kind: 'channels-changed' }
  | { kind: 'queue'; queue: QueueState }
  | { kind: 'limits'; limits: PlanLimits }
  | { kind: 'update'; update: UpdateState }
  | { kind: 'bot'; via: BotVia; status: BotStatus }
  | { kind: 'music-library' }
