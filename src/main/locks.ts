// Project locks shared with the Python toolkit (toolkit/vidcc/common.py project_lock):
// .vidcc/locks/<name>.lock = {"pid", "owner", "since"}. Whoever holds a lock is the only
// writer of what it guards ("plan" guards work/plan.json). A lock whose process is gone
// is stale and ignored, so a crash never leaves a project locked.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { LockInfo } from '@shared/types'

const lockDir = (dir: string) => join(dir, '.vidcc', 'locks')
const lockFile = (dir: string, name: string) => join(lockDir(dir), `${name}.lock`)

export function pidAlive(pid: unknown): boolean {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0) // signal 0 only tests for existence (also on Windows)
    return !isZombie(n)
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Exited but not reaped yet: still answers kill(pid, 0) on Linux, yet holds nothing. */
export function isZombie(pid: number): boolean {
  if (process.platform !== 'linux') return false
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8')
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z'
  } catch {
    return false
  }
}

function read(file: string): LockInfo | null {
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as LockInfo
  } catch {
    return null
  }
}

/** The live holder of a lock, or null (missing, unreadable or stale). */
export function lockInfo(dir: string, name: string): LockInfo | null {
  const info = read(lockFile(dir, name))
  return info && pidAlive(info.pid) ? info : null
}

/** Every live lock of a project, by name. */
export function liveLocks(dir: string): Record<string, LockInfo> {
  const out: Record<string, LockInfo> = {}
  let names: string[] = []
  try { names = readdirSync(lockDir(dir)) } catch { return out }
  for (const f of names) {
    if (!f.endsWith('.lock')) continue
    const name = f.slice(0, -5)
    const info = lockInfo(dir, name)
    if (info) out[name] = info
  }
  return out
}

/** A lock still empty is being written right now; it is only stale once a few seconds old. */
function removeStale(file: string): boolean {
  try {
    const raw = readFileSync(file, 'utf-8').trim()
    if (!raw && Date.now() - statSync(file).mtimeMs < 3000) return false
    unlinkSync(file)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** Take a lock without waiting. Returns the live holder if someone else has it. */
function tryAcquire(dir: string, name: string): LockInfo | null {
  mkdirSync(lockDir(dir), { recursive: true })
  const file = lockFile(dir, name)
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd: number
    try {
      fd = openSync(file, 'wx')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      const holder = lockInfo(dir, name)
      if (holder) return holder
      if (!removeStale(file)) return { pid: 0, owner: '?', since: 0 }
      continue
    }
    try {
      writeSync(fd, JSON.stringify({ pid: process.pid, owner: 'app', since: Date.now() / 1000 }))
    } finally {
      closeSync(fd)
    }
    return null
  }
  return { pid: 0, owner: '?', since: 0 }
}

function release(dir: string, name: string): void {
  const file = lockFile(dir, name)
  if (read(file)?.pid === process.pid) {
    try { unlinkSync(file) } catch { /* already gone */ }
  }
}

export class LockBusyError extends Error {
  lock: string
  holder: LockInfo
  constructor(lock: string, holder: LockInfo) {
    super(`${lock} is locked by ${holder.owner} (pid ${holder.pid})`)
    this.lock = lock
    this.holder = holder
  }
}

/** Run `fn` while holding the lock; throws LockBusyError if someone else holds it. */
export function withLock<T>(dir: string, name: string, fn: () => T): T {
  const holder = tryAcquire(dir, name)
  if (holder) throw new LockBusyError(name, holder)
  try {
    return fn()
  } finally {
    release(dir, name)
  }
}
