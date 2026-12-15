// Project folders on disk: creation, listing, snapshots and file watching.
import { randomUUID } from 'node:crypto'
import {
  copyFileSync, existsSync, FSWatcher, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync
} from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { AUDIO_DEFAULTS, orphanTarget } from '@shared/types'
import type {
  Approval, Asset, AudioConfig, PlanSaveResult, QaFile, TitleFile, SegmentInfo, ProjectMeta, ProjectSnapshot, ProjectState, ProjectSummary, Plan, ShotEdit
} from '@shared/types'
import { getSettings } from './settings'
import { push } from './bus'
import { agentAlive, agentFor, agentStatus, limitWaitOf } from './agent'
import { readUsage, videoMinutes } from './usage'
import { busy, jobsFor } from './jobs'
import { liveLocks, withLock } from './locks'
import { copyOne } from './copy'
import { isChecking, onChecked, scheduleCheck } from './segcheck'

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as T
  } catch {
    return fallback
  }
}

/** For read-modify-write: a file caught mid-write is retried; one that stays unreadable
 * throws instead of returning the fallback (which would then overwrite real data). */
export function readJsonStrict<T>(file: string, fallback: T): T {
  for (let i = 0; ; i++) {
    let raw: string
    try {
      raw = readFileSync(file, 'utf-8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
      if (i >= 9) throw e
      sleepSync(50 * (i + 1))
      continue
    }
    try {
      return JSON.parse(raw) as T
    } catch (e) {
      if (i >= 9) throw new Error(`${basename(file)} bị hỏng (không đọc được JSON): ${(e as Error).message}`)
      sleepSync(50 * (i + 1))
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Atomic write (temp file + rename) so the toolkit never reads a half-written file.
 * The rename is retried while Windows has the target open for a moment. */
export function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf-8')
  for (let i = 0; ; i++) {
    try {
      renameSync(tmp, file)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (i >= 19 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) {
        try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw e
      }
      sleepSync(25 * (i + 1))
    }
  }
}

/**
 * 0.2: a stage left 'running' with nothing working on the project any more (app closed or
 * crashed, agent stopped, an app job cancelled) becomes 'interrupted', so the board never shows
 * work that is not happening. Only while nobody else can write state.json: no agent process, no
 * app job and no live lock (an orphaned render from a crashed run still holds its lock).
 */
export function settleStages(id: string): void {
  let dir: string
  try { dir = projectDir(id) } catch { return }
  if (agentAlive(id) || busy(id) || Object.keys(liveLocks(dir)).length) return
  const file = join(dir, '.vidcc', 'state.json')
  if (!existsSync(file)) return
  let st: ProjectState
  try { st = readJsonStrict<ProjectState>(file, { stages: {} }) } catch { return }
  const now = Date.now() / 1000
  let changed = false
  for (const s of Object.values(st.stages ?? {})) {
    if (s?.status !== 'running') continue
    s.status = 'interrupted'
    s.updatedAt = now
    changed = true
  }
  if (!changed) return
  st.updatedAt = now
  writeJson(file, st)
  push({ kind: 'project-changed', projectId: id, what: ['state'] })
  push({ kind: 'projects-changed' })
}

const projectDirs = new Map<string, string>()

export function projectDir(id: string): string {
  const d = projectDirs.get(id)
  if (d) return d
  listProjects()
  const d2 = projectDirs.get(id)
  if (!d2) throw new Error(`Unknown project ${id}`)
  return d2
}

export function readMeta(dir: string): ProjectMeta | null {
  return readJson<ProjectMeta | null>(join(dir, 'project.json'), null)
}

/** Resolve a project-relative path, refusing anything that escapes the project. */
export function safeJoin(dir: string, rel: string): string {
  const full = resolve(dir, rel)
  const r = relative(dir, full)
  if (r.startsWith('..') || resolve(r) === r) throw new Error('Path outside project')
  return full
}

export function slug(name: string, fallback = 'project'): string {
  const s = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w぀-鿿-]+/g, '_').replace(/^_+|_+$/g, '')
  return (s || fallback).slice(0, 60)
}

/** A new folder named after `name` inside `parent` (name_2, name_3… when taken). */
export function freeDir(parent: string, name: string, fallback = 'project'): string {
  let dir = join(parent, slug(name, fallback))
  for (let i = 2; existsSync(dir); i++) dir = join(parent, `${slug(name, fallback)}_${i}`)
  return dir
}

/** A project folder inside its channel's folder (3.5). */
export function createProjectDir(name: string, channelDir: string): { id: string; dir: string } {
  mkdirSync(channelDir, { recursive: true })
  const dir = freeDir(channelDir, name)
  for (const sub of ['input', 'work', 'output', '.vidcc']) mkdirSync(join(dir, sub), { recursive: true })
  const id = randomUUID()
  projectDirs.set(id, dir)
  return { id, dir }
}

/** A project folder moved (3.5: into a channel): where it is now. */
export function setProjectDir(id: string, dir: string): void {
  projectDirs.set(id, dir)
}

export const isChannelDir = (dir: string): boolean => existsSync(join(dir, 'channel.json'))

/** Projects live in <projectsRoot>/<channel>/<project> (3.5). One left directly in the root (from before
 * channels, or a move that failed) is listed too, with no channel. */
export function listProjects(opts: { assistants?: boolean } = {}): ProjectSummary[] {
  const root = getSettings().projectsRoot
  if (!existsSync(root)) return []
  const out: ProjectSummary[] = []
  const take = (dir: string, channelId: string | null) => {
    const meta = readMeta(dir)
    if (!meta) return
    projectDirs.set(meta.id, dir)
    // the channel assistant's workspace (3.5 step 5) is run like a project but is not one
    if (meta.kind === 'channel-assistant' && !opts.assistants) return
    out.push(summary(meta, dir, channelId))
  }
  for (const name of readdirSync(root)) {
    const dir = join(root, name)
    if (isChannelDir(dir)) {
      const ch = readJson<{ id?: string } | null>(join(dir, 'channel.json'), null)
      if (!ch?.id) continue
      let names: string[] = []
      try { names = readdirSync(dir) } catch { continue }
      for (const n of names) take(join(dir, n), ch.id)
    } else take(dir, null)
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/** Delivered: the deliver stage is done and the video is there. Guided deliveries count too, so this does not
 * ask for the autonomous extras (report.md's decisions) that `missingOutputs` in auto.ts checks. */
export function isDelivered(dir: string, state?: ProjectState): boolean {
  const st = state ?? readJson<ProjectState>(join(dir, '.vidcc', 'state.json'), { stages: {} })
  return st.stages?.deliver?.status === 'done' && existsSync(join(dir, 'output', 'final.mp4'))
}

function summary(meta: ProjectMeta, dir: string, channelId: string | null): ProjectSummary {
  const state = readJson<ProjectState>(join(dir, '.vidcc', 'state.json'), { stages: {} })
  const approvals = readJson<Approval[]>(join(dir, '.vidcc', 'approvals.json'), [])
  return {
    ...meta, agentKind: agentFor(dir, meta), dir, channelId, state, agent: agentStatus(meta.id),
    openApprovals: approvals.filter((a) => a.status === 'open').length,
    hasOutput: existsSync(join(dir, 'output', 'final.mp4')),
    delivered: isDelivered(dir, state),
    usage: readUsage(dir), limitWait: limitWaitOf(meta.id), videoMinutes: videoMinutes(dir)
  }
}

function listFiles(d: string) {
  if (!existsSync(d)) return []
  return readdirSync(d).filter((n) => !/\.part(\.\w+)?$/.test(n)).map((n) => {   // half-copied / half-rendered
    const st = statSync(join(d, n))
    return st.isFile() ? { name: n, size: st.size, mtime: st.mtimeMs } : null
  }).filter(Boolean) as { name: string; size: number; mtime: number }[]
}

/** The channel whose folder holds a project folder, or null. */
export function channelIdOfDir(dir: string): string | null {
  const parent = dirname(dir)
  return isChannelDir(parent) ? readJson<{ id?: string }>(join(parent, 'channel.json'), {}).id ?? null : null
}

export function snapshot(id: string): ProjectSnapshot {
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  const man = readJson<{ assets: Asset[] }>(join(dir, 'work', 'assets', 'manifest.json'), { assets: [] })
  const segments = readSegments(id, dir)
  return {
    summary: summary(meta, dir, channelIdOfDir(dir)),
    assets: man.assets,
    plan: readJson<Plan | null>(join(dir, 'work', 'plan.json'), null),
    approvals: readJson<Approval[]>(join(dir, '.vidcc', 'approvals.json'), []),
    outputs: listFiles(join(dir, 'output')),
    inputs: listFiles(join(dir, 'input')).map(({ name, size }) => ({ name, size })),
    jobs: jobsFor(id),
    segments,
    segmentsChecking: isChecking(id),
    notesDelivered: (() => { try { return Number(readFileSync(join(dir, '.vidcc', 'app_notes.delivered'), 'utf-8').trim()) || 0 } catch { return 0 } })(),
    audio: readAudioConfig(id),
    locks: liveLocks(dir),
    qa: readJson<QaFile | null>(join(dir, 'work', 'qa.json'), null),
    titles: readJson<TitleFile | null>(join(dir, 'output', 'titles.json'), null)
  }
}

const mtime = (f: string) => { try { return statSync(f).mtimeMs } catch { return 0 } }

/** Segments of the current plan with their state from work/segments/status.json; a status
 * older than what it was computed from triggers a background re-check. */
function readSegments(id: string, dir: string): SegmentInfo[] {
  const segDir = join(dir, 'work', 'segments')
  const statusFile = join(segDir, 'status.json')
  const st = readJson<{ segments?: { n: number; a: number; b: number; state: SegmentInfo['state']; file?: string | null }[] } | null>(statusFile, null)
  const inputs = [join(dir, 'work', 'plan.json'), join(dir, 'work', 'assets', 'manifest.json'), join(dir, 'work', 'render.json')]
  if (!st || Math.max(...inputs.map(mtime)) > mtime(statusFile)) scheduleCheck(id, dir, 300, true)
  const has = (f?: string | null) => !!f && existsSync(join(segDir, f))
  if (st?.segments && st.segments.every((x) => 'file' in x)) {
    return st.segments.map((x) => ({ n: x.n, a: x.a, b: x.b, state: x.state, file: x.file ?? undefined, rendered: has(x.file) }))
  }
  // no status yet, or one from before content-named segments: the last render's list
  if (st?.segments) scheduleCheck(id, dir, 300, false)
  const list = existsSync(join(segDir, 'list.txt'))
    ? readFileSync(join(segDir, 'list.txt'), 'utf-8').split('\n').map((l) => /^file '(.+)'$/.exec(l.trim())?.[1]).filter((f): f is string => !!f) : []
  return list.map((file, n) => {
    const m = readJson<{ a?: number; b?: number } | null>(join(segDir, file.replace(/\.mp4$/, '.json')), null)
    return { n, file, rendered: !!m && has(file), a: m?.a, b: m?.b }
  })
}

// ----------------------------------------------------------------- edits from the UI
/** Apply shot edits from the app under the plan lock. An edit applies only to the shot that
 * still has its id and start time; the others are returned as skipped. Throws
 * LockBusyError while plan.py (agent or app) is rewriting the plan. */
export function savePlanEdits(id: string, edits: ShotEdit[]): PlanSaveResult {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'plan.json')
  return withLock(dir, 'plan', () => {
    const plan = readJsonStrict<Plan | null>(file, null)
    if (!plan) throw new Error('Chưa có danh sách cảnh')
    const byId = new Map(plan.shots.map((s) => [s.id, s]))
    const res: PlanSaveResult = { applied: [], skipped: [] }
    for (const { base_s, ...e } of edits) {
      const s = byId.get(e.id)
      if (!s || Math.abs(s.s - base_s) > 0.01) {
        res.skipped.push(e.id)
        continue
      }
      Object.assign(s, e, { locked: e.locked ?? true })
      res.applied.push(e.id)
    }
    if (res.applied.length) writeJson(file, plan)
    return res
  })
}

/** The human's approve/reject from the app. Marked status_by "human": the toolkit and the
 * agent never change it afterwards. Throws LockBusyError while a toolkit run (fetch,
 * enhance, clips, maps, assets.py) owns the manifest: the library is read-only then. */
/** Re-apply a locked shot that plan.py could not place (to the shot now at its old start),
 * or discard it. Under the plan lock, like any shot edit. */
export function resolveOrphan(id: string, oid: string, apply: boolean): void {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'plan.json')
  withLock(dir, 'plan', () => {
    const plan = readJsonStrict<Plan | null>(file, null)
    const o = plan?.orphaned_locked?.find((x) => x.oid === oid)
    if (!plan || !o) return
    if (apply) {
      const t = orphanTarget(plan, o)
      if (!t) throw new Error('Mốc thời gian cũ của cảnh này giờ là loại cảnh khác, không áp lại được. Hãy sửa tay hoặc bỏ.')
      if (o.kind === 'chapter') Object.assign(t, { asset: o.asset ?? null, file: o.file ?? null })
      else Object.assign(t, { kind: o.kind, asset: o.asset ?? null, file: o.file ?? null, label: o.label ?? null })
      t.locked = true
    }
    plan.orphaned_locked = plan.orphaned_locked!.filter((x) => x.oid !== oid)
    if (!plan.orphaned_locked.length) delete plan.orphaned_locked
    writeJson(file, plan)
  })
}

export function setAssetStatus(id: string, assetIds: string[], status: Asset['status'], reason?: string): void {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'assets', 'manifest.json')
  withLock(dir, 'manifest', () => {
    const man = readJsonStrict<{ assets: Asset[] }>(file, { assets: [] })
    const set = new Set(assetIds)
    const now = Date.now() / 1000
    for (const a of man.assets) {
      if (!set.has(a.id)) continue
      a.status = status
      a.status_by = 'human'
      a.decidedAt = now
      if (reason) a.reason = reason
      else if (status !== 'rejected') delete a.reason
    }
    writeJson(file, man)
  })
}

/** Drop the sharpened copy of some assets so render.py uses the original files again. */
export function revertEnhanced(id: string, assetIds: string[]): void {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'assets', 'manifest.json')
  withLock(dir, 'manifest', () => {
    const man = readJsonStrict<{ assets: Asset[] }>(file, { assets: [] })
    const set = new Set(assetIds)
    for (const a of man.assets) {
      if (!set.has(a.id) || !a.enhanced) continue
      rmSync(safeJoin(dir, a.enhanced), { force: true })
      delete a.enhanced
      delete a.enhance
      a.enhance_reverted = 'human'   // enhance.py run must not sharpen it again
    }
    writeJson(file, man)
  })
}

export function answerApproval(id: string, approvalId: string, answer: string, note: string): Approval | null {
  const dir = projectDir(id)
  const file = join(dir, '.vidcc', 'approvals.json')
  return withLock(dir, 'approvals', () => {
    const items = readJsonStrict<Approval[]>(file, [])
    const a = items.find((x) => x.id === approvalId)
    if (!a) return null
    a.status = 'answered'
    a.answered_by = 'human'
    a.answer = answer
    a.note = note
    a.answeredAt = Date.now() / 1000
    writeJson(file, items)
    return a
  })
}

export function readAudioConfig(id: string): AudioConfig {
  return { ...AUDIO_DEFAULTS, ...readJson<Partial<AudioConfig>>(join(projectDir(id), 'work', 'audio.json'), {}) }
}

export function saveAudioConfig(id: string, patch: Partial<AudioConfig>): AudioConfig {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'audio.json')
  return withLock(dir, 'audio', () => {
    const cfg = { ...AUDIO_DEFAULTS, ...readJsonStrict<Partial<AudioConfig>>(file, {}), ...patch }
    writeJson(file, cfg)
    return cfg
  })
}

/** Copy a music track into input/music/ (without blocking) and return its project-relative path. */
export async function importMusicTrack(id: string, file: string): Promise<string> {
  const dir = join(projectDir(id), 'input', 'music')
  mkdirSync(dir, { recursive: true })
  await copyOne(file, join(dir, basename(file)))
  return `input/music/${basename(file)}`
}

export function isMediaInput(name: string): boolean {
  return ['.mp3', '.wav', '.m4a', '.srt', '.txt', '.md', '.docx', '.pdf', '.jpg', '.png', '.mp4'].includes(extname(name).toLowerCase())
}

// ----------------------------------------------------------------- watching
const watchers = new Map<string, FSWatcher>()
const pending = new Map<string, Set<string>>()
const timers = new Map<string, NodeJS.Timeout>()

function classify(rel: string): string | null {
  const r = rel.split(sep).join('/')
  if (r.startsWith('.vidcc/events')) return null
  if (r === 'project.json') return 'meta'
  if (r.startsWith('.vidcc/state')) return 'state'
  if (r.startsWith('.vidcc/approvals')) return 'approvals'
  if (r.startsWith('.vidcc/locks')) return 'locks'
  if (r.startsWith('.vidcc/app_notes')) return 'notes'
  if (r.startsWith('work/assets/manifest')) return 'assets'
  if (r.startsWith('work/plan')) return 'plan'
  if (r === 'work/qa.json') return 'qa'
  if (r.startsWith('draft/') || r === 'research.md' || r === 'human.json') return 'draft'   // the channel assistant's draft
  if (r === 'work/render.json') return 'render-config'
  if (r.startsWith('work/segments')) return 'segments'
  if (r.startsWith('work/audio')) return 'audio'
  if (r.startsWith('output/')) return 'outputs'
  if (r.startsWith('input/')) return 'inputs'
  return null
}

export function watchProject(id: string): void {
  if (watchers.has(id)) return
  const dir = projectDir(id)
  try {
    const w = watch(dir, { recursive: true }, (_ev, fname) => {
      if (!fname) return
      const what = classify(String(fname))
      if (!what) return
      const set = pending.get(id) ?? new Set<string>()
      set.add(what)
      pending.set(id, set)
      if (!timers.has(id)) {
        timers.set(id, setTimeout(() => {
          timers.delete(id)
          const s = pending.get(id)
          pending.delete(id)
          if (!s?.size) return
          push({ kind: 'project-changed', projectId: id, what: [...s] })
          // what a segment's pixels depend on changed: recompute which segments are stale
          if (['plan', 'assets', 'inputs', 'render-config'].some((k) => s.has(k))) scheduleCheck(id, dir)
        }, 400))
      }
    })
    watchers.set(id, w)
  } catch {
    /* recursive watch unsupported: the UI also refreshes on job/agent events */
  }
}

onChecked((projectId) => push({ kind: 'project-changed', projectId, what: ['segments'] }))

export function unwatchProject(id: string): void {
  watchers.get(id)?.close()
  watchers.delete(id)
}

export function unwatchAll(): void {
  for (const w of watchers.values()) w.close()
  watchers.clear()
}
