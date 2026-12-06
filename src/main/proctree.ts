// Child processes that are stopped together with everything they started (H3): toolkit
// scripts start multiprocessing workers and ffmpeg, Claude Code starts Bash commands
// (render.py…). Killing only the direct child left those running, still writing files.
import { ChildProcess, execFile, execFileSync, spawn, SpawnOptions } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { pidAlive } from './locks'

const isWin = process.platform === 'win32'

/** spawn() in its own process group on macOS/Linux, so the whole group can be signalled. */
export function spawnTree(cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
  return spawn(cmd, args, { ...opts, detached: !isWin })
}

const alive = (pid: number) => pidAlive(pid)

/** Every process below `root` (children, grandchildren…). Take it before stopping anything:
 * once a parent dies its children are re-parented and can no longer be traced to it. */
export function descendants(root: number): number[] {
  const kids = new Map<number, number[]>()
  try {
    const table = isWin
      ? execFileSync('powershell', ['-NoProfile', '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf-8', windowsHide: true, timeout: 15000 })
      : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf-8' })
    for (const line of table.split(/\r?\n/)) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number)
      if (pid && ppid && pid !== ppid) kids.set(ppid, [...(kids.get(ppid) ?? []), pid])
    }
  } catch {
    return []
  }
  const out: number[] = []
  const walk = (p: number) => { for (const c of kids.get(p) ?? []) { if (!out.includes(c)) { out.push(c); walk(c) } } }
  walk(root)
  return out
}

/** The command line a process was started with, or null (gone, not readable). Used to make sure a
 * pid remembered from an earlier run still names that process before stopping it (pids are reused). */
export function commandLine(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const out = isWin
      ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
          { encoding: 'utf-8', windowsHide: true, timeout: 15000 })
      : process.platform === 'linux'
        ? readFileSync(`/proc/${pid}/cmdline`, 'utf-8').split('\0').join(' ')
        : execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf-8' })
    return out.trim() || null
  } catch {
    return null
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Stop these processes (and, on macOS/Linux, the process group `group`): politely, then for good. */
export async function killPids(pids: number[], group?: number, graceMs = 1500): Promise<void> {
  if (isWin) {
    await Promise.all(pids.filter(alive).map((pid) => new Promise<void>((resolve) =>
      // /T: with its own children, /F: console programs cannot be asked to close
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()))))
    return
  }
  const groupAlive = () => { if (!group) return false; try { process.kill(-group, 0); return true } catch { return false } }
  const signal = (sig: NodeJS.Signals) => {
    if (group) { try { process.kill(-group, sig) } catch { /* group gone */ } }
    for (const x of pids) { try { process.kill(x, sig) } catch { /* gone */ } }
  }
  const any = () => pids.some(alive) || groupAlive()
  signal('SIGTERM')
  for (let t = 0; t < graceMs && any(); t += 100) await sleep(100)
  if (any()) signal('SIGKILL')
  for (let t = 0; t < 2000 && any(); t += 100) await sleep(100)
}

/** Stop `p` and everything it started. Resolves once they are gone (or after a final SIGKILL). */
export async function killTree(p: ChildProcess, graceMs = 1500): Promise<void> {
  const pid = p.pid
  if (!pid) return
  const running = p.exitCode === null && p.signalCode === null
  await killPids(running ? [pid, ...descendants(pid)] : [], pid, graceMs)
}
