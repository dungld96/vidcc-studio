// Project folders on disk: creation, listing, snapshots and file watching.
import { randomUUID } from 'node:crypto'
import {
  copyFileSync, existsSync, FSWatcher, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync
} from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { AUDIO_DEFAULTS } from '@shared/types'
import type {
  Approval, Asset, AudioConfig, PlanSaveResult, ProjectMeta, ProjectSnapshot, ProjectState, ProjectSummary, Plan, ShotEdit
} from '@shared/types'
import { getSettings } from './settings'
import { push } from './bus'
import { agentStatus } from './agent'
import { jobsFor } from './jobs'
import { liveLocks, withLock } from './locks'

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as T
  } catch {
    return fallback
  }
}

export function writeJson(file: string, data: unknown): void {
  writeFileSync(file, JSON.stringify(data, null, 1), 'utf-8')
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

function slug(name: string): string {
  const s = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w぀-鿿-]+/g, '_').replace(/^_+|_+$/g, '')
  return (s || 'project').slice(0, 60)
}

export function createProjectDir(name: string): { id: string; dir: string } {
  const root = getSettings().projectsRoot
  mkdirSync(root, { recursive: true })
  let dir = join(root, slug(name))
  for (let i = 2; existsSync(dir); i++) dir = join(root, `${slug(name)}_${i}`)
  for (const sub of ['input', 'work', 'output', '.vidcc']) mkdirSync(join(dir, sub), { recursive: true })
  const id = randomUUID()
  projectDirs.set(id, dir)
  return { id, dir }
}

export function copyLocalInputs(src: string, dir: string): string[] {
  const copied: string[] = []
  for (const name of readdirSync(src)) {
    const f = join(src, name)
    if (!statSync(f).isFile()) continue
    copyFileSync(f, join(dir, 'input', name))
    copied.push(name)
  }
  return copied
}

export function listProjects(): ProjectSummary[] {
  const root = getSettings().projectsRoot
  if (!existsSync(root)) return []
  const out: ProjectSummary[] = []
  for (const name of readdirSync(root)) {
    const dir = join(root, name)
    const meta = readMeta(dir)
    if (!meta) continue
    projectDirs.set(meta.id, dir)
    out.push(summary(meta, dir))
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

function summary(meta: ProjectMeta, dir: string): ProjectSummary {
  const state = readJson<ProjectState>(join(dir, '.vidcc', 'state.json'), { stages: {} })
  const approvals = readJson<Approval[]>(join(dir, '.vidcc', 'approvals.json'), [])
  return {
    ...meta, dir, state, agent: agentStatus(meta.id),
    openApprovals: approvals.filter((a) => a.status === 'open').length,
    hasOutput: existsSync(join(dir, 'output', 'final.mp4'))
  }
}

function listFiles(d: string) {
  if (!existsSync(d)) return []
  return readdirSync(d).filter((n) => !n.endsWith('.part.mp4')).map((n) => {
    const st = statSync(join(d, n))
    return st.isFile() ? { name: n, size: st.size, mtime: st.mtimeMs } : null
  }).filter(Boolean) as { name: string; size: number; mtime: number }[]
}

export function snapshot(id: string): ProjectSnapshot {
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  const man = readJson<{ assets: Asset[] }>(join(dir, 'work', 'assets', 'manifest.json'), { assets: [] })
  const segDir = join(dir, 'work', 'segments')
  const list = existsSync(join(segDir, 'list.txt')) ? readFileSync(join(segDir, 'list.txt'), 'utf-8').split('\n').filter(Boolean) : []
  const segments = list.map((_, n) => {
    const m = readJson<{ a?: number; b?: number } | null>(join(segDir, `seg_${String(n).padStart(3, '0')}.json`), null)
    return { n, rendered: !!m && existsSync(join(segDir, `seg_${String(n).padStart(3, '0')}.mp4`)), a: m?.a, b: m?.b }
  })
  return {
    summary: summary(meta, dir),
    assets: man.assets,
    plan: readJson<Plan | null>(join(dir, 'work', 'plan.json'), null),
    approvals: readJson<Approval[]>(join(dir, '.vidcc', 'approvals.json'), []),
    outputs: listFiles(join(dir, 'output')),
    inputs: listFiles(join(dir, 'input')).map(({ name, size }) => ({ name, size })),
    jobs: jobsFor(id),
    segments,
    locks: liveLocks(dir)
  }
}

// ----------------------------------------------------------------- edits from the UI
/** Apply shot edits from the app under the plan lock. An edit applies only to the shot that
 * still has its id and start time; the others are returned as skipped. Throws
 * LockBusyError while plan.py (agent or app) is rewriting the plan. */
export function savePlanEdits(id: string, edits: ShotEdit[]): PlanSaveResult {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'plan.json')
  return withLock(dir, 'plan', () => {
    const plan = readJson<Plan | null>(file, null)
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

export function setAssetStatus(id: string, assetIds: string[], status: Asset['status'], reason?: string): void {
  const file = join(projectDir(id), 'work', 'assets', 'manifest.json')
  const man = readJson<{ assets: Asset[] }>(file, { assets: [] })
  const set = new Set(assetIds)
  for (const a of man.assets) {
    if (set.has(a.id)) {
      a.status = status
      if (reason) a.reason = reason
    }
  }
  writeJson(file, man)
}

/** Drop the sharpened copy of some assets so render.py uses the original files again. */
export function revertEnhanced(id: string, assetIds: string[]): void {
  const dir = projectDir(id)
  const file = join(dir, 'work', 'assets', 'manifest.json')
  const man = readJson<{ assets: Asset[] }>(file, { assets: [] })
  const set = new Set(assetIds)
  for (const a of man.assets) {
    if (!set.has(a.id) || !a.enhanced) continue
    rmSync(safeJoin(dir, a.enhanced), { force: true })
    delete a.enhanced
    delete a.enhance
  }
  writeJson(file, man)
}

export function answerApproval(id: string, approvalId: string, answer: string, note: string): Approval | null {
  const file = join(projectDir(id), '.vidcc', 'approvals.json')
  const items = readJson<Approval[]>(file, [])
  const a = items.find((x) => x.id === approvalId)
  if (!a) return null
  a.status = 'answered'
  a.answer = answer
  a.note = note
  a.answeredAt = Date.now() / 1000
  writeJson(file, items)
  return a
}

export function readAudioConfig(id: string): AudioConfig {
  return { ...AUDIO_DEFAULTS, ...readJson<Partial<AudioConfig>>(join(projectDir(id), 'work', 'audio.json'), {}) }
}

export function saveAudioConfig(id: string, patch: Partial<AudioConfig>): AudioConfig {
  const cfg = { ...readAudioConfig(id), ...patch }
  writeJson(join(projectDir(id), 'work', 'audio.json'), cfg)
  return cfg
}

/** Copy a music track into input/music/ and return its project-relative path. */
export function importMusicTrack(id: string, file: string): string {
  const dir = join(projectDir(id), 'input', 'music')
  mkdirSync(dir, { recursive: true })
  copyFileSync(file, join(dir, basename(file)))
  return `input/music/${basename(file)}`
}

export function importExtraInput(id: string, files: string[]): void {
  const dir = projectDir(id)
  for (const f of files) copyFileSync(f, join(dir, 'input', basename(f)))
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
  if (r.startsWith('work/assets/manifest')) return 'assets'
  if (r.startsWith('work/plan')) return 'plan'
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
          if (s?.size) push({ kind: 'project-changed', projectId: id, what: [...s] })
        }, 400))
      }
    })
    watchers.set(id, w)
  } catch {
    /* recursive watch unsupported: the UI also refreshes on job/agent events */
  }
}

export function unwatchAll(): void {
  for (const w of watchers.values()) w.close()
  watchers.clear()
}
