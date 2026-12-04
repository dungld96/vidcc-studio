// Runs toolkit scripts directly from the app (re-render after shot edits,
// rebuild plan, assemble, stills) and reports progress to the UI.
import { ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { JobInfo } from '@shared/types'
import { push } from './bus'
import { toolEnv, toolkitDir, toolkitPython } from './env'
import { getSettings } from './settings'

const jobs = new Map<string, JobInfo[]>()
const procs = new Map<string, ChildProcess>()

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
  if (patch.status && patch.status !== 'running') job.endedAt = Date.now()
  push({ kind: 'job', projectId, job: { ...job } })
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
  return new Promise((resolve) => {
    const p = spawn(toolkitPython(), [scriptPath, ...args], { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true })
    procs.set(job.id, p)
    let tail = ''
    const handle = (chunk: Buffer) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue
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
    }
    p.stdout.on('data', handle)
    p.stderr.on('data', handle)
    p.on('error', (e) => { updateJob(projectId, job, { status: 'failed', message: e.message }); resolve(false) })
    p.on('close', (code) => {
      procs.delete(job.id)
      updateJob(projectId, job, code === 0
        ? { status: 'done', progress: 1 }
        : { status: 'failed', message: tail.split('\n').slice(-6).join('\n') })
      resolve(code === 0)
    })
  })
}

export function cancelJobs(projectId: string): void {
  for (const j of jobsFor(projectId)) {
    const p = procs.get(j.id)
    if (p) p.kill()
  }
}
