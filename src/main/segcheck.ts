// Keeps work/segments/status.json current: after the plan, the asset library, the inputs
// or work/render.json change, `render.py --check` recomputes which rendered segments still
// match (a few seconds, nothing rendered), so the UI can mark stale segments before the
// human previews or assembles. Background only: not a job, never blocks anything.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { toolEnv, toolkitDir, toolkitPython, toolkitReady } from './env'

const timers = new Map<string, NodeJS.Timeout>()
const running = new Set<string>()
const again = new Set<string>()
const listeners: ((projectId: string) => void)[] = []
const finishedAt = new Map<string, number>()

/** Called when a check finished (status.json rewritten). */
export function onChecked(fn: (projectId: string) => void): void {
  listeners.push(fn)
}

export function isChecking(projectId: string): boolean {
  return running.has(projectId) || timers.has(projectId)
}

function hasRenderedSegments(dir: string): boolean {
  try {
    return readdirSync(join(dir, 'work', 'segments')).some((f) => /^seg_\w+\.json$/.test(f))
  } catch {
    return false
  }
}

/** Debounced: many file events in a burst give one check. `opportunistic` checks (a snapshot
 * that found status.json older than its inputs) are skipped right after a check, so a check
 * that fails, or a clock that disagrees, can never loop. */
export function scheduleCheck(projectId: string, dir: string, delay = 1500, opportunistic = false): void {
  if (!existsSync(join(dir, 'work', 'plan.json')) || !hasRenderedSegments(dir)) return
  if (opportunistic && (isChecking(projectId) || Date.now() - (finishedAt.get(projectId) ?? 0) < 60_000)) return
  const t = timers.get(projectId)
  if (t) clearTimeout(t)
  timers.set(projectId, setTimeout(() => {
    timers.delete(projectId)
    run(projectId, dir)
  }, delay))
}

function run(projectId: string, dir: string): void {
  if (running.has(projectId)) {
    again.add(projectId) // changed again while checking: check once more afterwards
    return
  }
  if (!toolkitReady()) return // nothing to check with yet (M11)
  running.add(projectId)
  const p = spawn(toolkitPython(), [join(toolkitDir(), 'render.py'), dir, '--check'],
    { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true, stdio: 'ignore' })
  let finished = false
  const done = () => {
    if (finished) return // 'error' can be followed by 'close'
    finished = true
    running.delete(projectId)
    finishedAt.set(projectId, Date.now())
    for (const fn of listeners) fn(projectId)
    if (again.delete(projectId)) run(projectId, dir)
  }
  p.on('error', done)
  p.on('close', done)
}
