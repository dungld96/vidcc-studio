// The main process's own log, <userData>/logs/main.log, for the error bundle: errors and warnings
// the app writes to the console, uncaught errors, and renderer / helper processes that died.
// Behaviour is unchanged: everything still reaches the console, and uncaught errors are only
// observed (uncaughtExceptionMonitor), not handled.
import { app } from 'electron'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'

const MAX = 2 * 1024 * 1024   // then main.log becomes main.1.log (one previous file kept)

export const logDir = () => join(app.getPath('userData'), 'logs')
const logFile = () => join(logDir(), 'main.log')

export function appLog(level: string, ...args: unknown[]): void {
  try {
    mkdirSync(logDir(), { recursive: true })
    try { if (statSync(logFile()).size > MAX) renameSync(logFile(), join(logDir(), 'main.1.log')) } catch { /* no log yet */ }
    appendFileSync(logFile(), `${new Date().toISOString()} ${level} ${format(...args)}\n`, 'utf-8')
  } catch { /* a log that cannot be written must not break the app */ }
}

export function initAppLog(): void {
  for (const level of ['error', 'warn'] as const) {
    const orig = console[level].bind(console)
    console[level] = (...a: unknown[]) => { appLog(level.toUpperCase(), ...a); orig(...a) }
  }
  process.on('uncaughtExceptionMonitor', (e, origin) => appLog('FATAL', origin, e))
  process.on('unhandledRejection', (e) => console.error('unhandled rejection', e))
  app.on('render-process-gone', (_e, _wc, d) => appLog('ERROR', 'renderer gone', d))
  app.on('child-process-gone', (_e, d) => appLog('ERROR', 'child process gone', d))
  appLog('INFO', `start ${app.getVersion()} electron ${process.versions.electron} ${process.platform} ${process.arch}`)
}
