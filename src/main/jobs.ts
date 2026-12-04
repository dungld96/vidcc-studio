// Runs toolkit scripts directly from the app (re-render after shot edits,
// rebuild plan, assemble, stills) and reports progress to the UI.
import type { ChildProcess } from 'node:child_process'
import { readdirSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { JobInfo } from '@shared/types'
import { push } from './bus'
import { TOOLKIT_MISSING, toolEnv, toolkitDir, toolkitPython, toolkitReady } from './env'
import { getSettings } from './settings'
import { killTree, spawnTree } from './proctree'
import { lineReader } from './lines'
import { appendFileSync, mkdirSync } from 'node:fs'

const jobs = new Map<string, JobInfo[]>()
const endListeners: ((projectId: string) => void)[] = []
/** Called after any job of a project ends (done, failed or cancelled). */
export function onJobEnd(cb: (projectId: string) => void): void { endListeners.push(cb) }
const procs = new Map<string, { p: ChildProcess; projectId: string; dir: string; kind: JobInfo['kind'] }>()
const cancelled = new Set<string>()
/** Jobs that are not a child process (copying, Drive transfers): cancelled through an AbortSignal. */
const aborts = new Map<string, { projectId: string; ctl: AbortController }>()

/** Start a job that runs in this process and can be cancelled ("Huỷ", quitting). Call `end()` when it is over. */
export function startAbortableJob(projectId: string, kind: JobInfo['kind'], label: string) {
  const job = startJob(projectId, kind, label)
  const ctl = new AbortController()
  aborts.set(job.id, { projectId, ctl })
  return { job, signal: ctl.signal, end: () => { aborts.delete(job.id) } }
}

export function jobsFor(projectId: string): JobInfo[] {
  return jobs.get(projectId) ?? []
}

export function busy(projectId: string): boolean {
  return jobsFor(projectId).some((j) => j.status === 'running' && j.kind !== 'upload' && j.kind !== 'download')
}

export function startJob(projectId: string, kind: JobInfo['kind'], label: string): JobInfo {
  const job: JobInfo = { id: randomUUID(), kind, label, status: 'running', progress: 0, startedAt: Date.now() }
  const list = [job, ...jobsFor(projectId)].slice(0, 30)
  jobs.set(projectId, list)
  push({ kind: 'job', projectId, job })
  return job
}

export function updateJob(projectId: string, job: JobInfo, patch: Partial<JobInfo>): void {
  Object.assign(job, patch)
  const ended = !!patch.status && patch.status !== 'running'
  if (ended) job.endedAt = Date.now()
  push({ kind: 'job', projectId, job: { ...job } })
  if (ended) for (const cb of endListeners) { try { cb(projectId) } catch { /* a listener must not break the job */ } }
}

/** Run `python <toolkit>/<script> <projectDir> ...args`. Resolves with exit success. */
export function runToolkit(projectId: string, dir: string, script: string, args: string[], kind: JobInfo['kind'],
  label: string, onLine?: (l: string) => void): Promise<boolean> {
  // assemble renders out-of-date segments itself, with the same process count
  if ((kind === 'render' || kind === 'assemble') && !args.includes('--jobs') && getSettings().renderJobs > 0) {
    args = [...args, '--jobs', String(getSettings().renderJobs)]
  }
  return runPython(projectId, dir, join(toolkitDir(), script), [dir, ...args], kind, label, onLine)
}

/** Run any script (toolkit or skill) with the toolkit's Python, cwd = project folder. */
export function runPython(projectId: string, dir: string, scriptPath: string, args: string[], kind: JobInfo['kind'],
  label: string, onLine?: (l: string) => void): Promise<boolean> {
  const job = startJob(projectId, kind, label)
  if (!toolkitReady()) {
    updateJob(projectId, job, { status: 'failed', message: TOOLKIT_MISSING })
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    let spawnError = ''
    const p = spawnTree(toolkitPython(), [scriptPath, ...args], { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true })
    procs.set(job.id, { p, projectId, dir, kind })
    let tail = ''
    const log = openJobLog(dir, kind, [scriptPath, ...args])
    if (log) updateJob(projectId, job, { log: log.rel })
    const handle = (line: string) => {
      log?.write(line)
      if (!line.trim()) return
      tail = (tail + '\n' + line).slice(-3000)
      if (line.startsWith('@@vidcc ')) {
        try {
          const ev = JSON.parse(line.slice(8))
          if (ev.kind === 'segment_done') updateJob(projectId, job, { progress: ev.done / ev.total, message: `${ev.done}/${ev.total} đoạn · còn ~${Math.ceil((ev.eta || 0) / 60)} phút` })
          else if (ev.kind === 'enhance_done') updateJob(projectId, job, { progress: ev.done / ev.total, message: `${ev.done}/${ev.total} ảnh · còn ~${Math.ceil((ev.eta || 0) / 60)} phút` })
          else if (ev.kind === 'render_plan') updateJob(projectId, job, { message: `${ev.todo.length} đoạn cần render, ${ev.reused} đoạn giữ nguyên` })
          else if (ev.kind === 'stage' && typeof ev.progress === 'number') updateJob(projectId, job, { progress: ev.progress, message: ev.message })
        } catch {
          /* ignore */
        }
      } else {
        onLine?.(line)
      }
    }
    const out = lineReader(handle), err = lineReader(handle)
    p.stdout!.on('data', out.push)
    p.stderr!.on('data', err.push)
    p.stdout!.on('end', out.end)
    p.stderr!.on('end', err.end)
    p.on('error', (e) => { spawnError = `Không chạy được Python của bộ công cụ: ${e.message}` })   // 'close' follows
    p.on('close', (code) => {
      procs.delete(job.id)
      log?.close(code)
      const wasCancelled = cancelled.delete(job.id)
      updateJob(projectId, job, code === 0
        ? { status: 'done', progress: 1 }
        : { status: 'failed', message: wasCancelled ? 'Đã huỷ.' : spawnError || tail.split('\n').slice(-6).join('\n') || `Thoát với mã ${code}` })
      resolve(code === 0)
    })
  })
}

const KEEP_LOGS = 30

/** The full output of a toolkit run, in .vidcc/logs/ (the failure banner shows only the end). */
function openJobLog(dir: string, kind: string, cmd: string[]) {
  const logs = `${dir}/.vidcc/logs`
  try {
    mkdirSync(logs, { recursive: true })
    const old = readdirSync(logs).filter((n) => n.endsWith('.log')).sort()
    for (const n of old.slice(0, Math.max(0, old.length - KEEP_LOGS + 1))) rmSync(`${logs}/${n}`, { force: true })
  } catch {
    return null
  }
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.log`
  const file = `${logs}/${name}`
  const write = (s: string) => { try { appendFileSync(file, s + '\n', 'utf-8') } catch { /* folder gone */ } }
  write(`$ ${cmd.join(' ')}`)
  return { rel: `.vidcc/logs/${name}`, write, close: (code: number | null) => write(`[exit ${code}]`) }
}

/** Half-written outputs of a stopped run (the next run starts them over). */
function removePartials(dir: string): void {
  for (const sub of ['work/segments', 'output', 'work/audio', 'work/stock']) {
    let names: string[] = []
    try { names = readdirSync(`${dir}/${sub}`) } catch { continue }
    // same pattern as PARTIAL_RE in toolkit/vidcc/common.py
    for (const n of names) if (/\.part\.(mp4|wav|m4a)$|\.joined\.mp4$/.test(n)) rmSync(`${dir}/${sub}/${n}`, { force: true })
  }
}

/** "Huỷ": stop the project's app jobs with everything they started (workers, ffmpeg). */
export async function cancelJobs(projectId: string): Promise<void> {
  for (const a of aborts.values()) if (a.projectId === projectId) a.ctl.abort()
  const runs = [...procs.entries()].filter(([, r]) => r.projectId === projectId)
  for (const [jobId] of runs) cancelled.add(jobId)
  await Promise.all(runs.map(([, r]) => killTree(r.p)))
  for (const dir of new Set(runs.filter(([, r]) => r.kind !== 'still' && r.kind !== 'thumbnail').map(([, r]) => r.dir))) removePartials(dir)
}

/** Running app jobs of every project, for the quit confirmation. */
export function runningJobs(): { projectId: string; job: JobInfo }[] {
  return [...jobs.entries()].flatMap(([projectId, list]) => list.filter((j) => j.status === 'running').map((job) => ({ projectId, job })))
}

/** Quitting: stop every app job and what it started. */
export async function cancelAllJobs(): Promise<void> {
  await Promise.all([...new Set([...procs.values(), ...aborts.values()].map((r) => r.projectId))].map(cancelJobs))
}
