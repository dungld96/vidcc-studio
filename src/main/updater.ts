// Self-update (0.4): electron-updater over a plain HTTPS folder (generic provider) that holds the
// installer, its .blockmap and latest.yml (docs/UPDATES.md). The build carries the folder's URL in
// resources/app-update.yml (CI adds the publish config when VIDCC_UPDATE_URL is set); a build
// without it never checks. VIDCC_UPDATE_URL at run time points any build (dev included) elsewhere.
//
// Updates download by themselves, quietly. They are installed only when the app quits anyway, or
// when the human clicks "Khởi động lại để cập nhật": never in the middle of a run, so an overnight
// autonomous run or queue is never cut short. After the restart the usual recovery (0.2) resumes.
import { app } from 'electron'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/types'
import { push } from './bus'
import { appLog } from './applog'

const EVERY = 4 * 60 * 60 * 1000   // a check every 4 hours while the app stays open
const FIRST = 15 * 1000            // and one shortly after start, once the window is up

let state: UpdateState = { status: 'off', current: app.getVersion() }

function set(p: Partial<UpdateState>): void {
  state = { ...state, ...p }
  push({ kind: 'update', update: state })
}

export const updateState = (): UpdateState => state

const readyListeners: ((version: string) => void)[] = []
/** Called once an update has downloaded and can be installed (the remote control bots, 3.6). */
export function onUpdateReady(cb: (version: string) => void): void { readyListeners.push(cb) }

/** Why this build cannot update itself, or null when it can. */
function offReason(): string | null {
  if (process.env.VIDCC_UPDATE_URL) return null
  if (!app.isPackaged) return 'Bản chạy từ mã nguồn không tự cập nhật.'
  if (!existsSync(join(process.resourcesPath, 'app-update.yml'))) return 'Bản build này không có địa chỉ cập nhật (VIDCC_UPDATE_URL lúc build).'
  return null
}

/** Readable message for what went wrong; the details go to main.log. */
function describe(e: unknown): string {
  const m = (e as Error)?.message ?? String(e)
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::ERR_/i.test(m)) return 'Không kết nối được máy chủ cập nhật.'
  if (/\b404\b/.test(m)) return 'Máy chủ cập nhật chưa có latest.yml.'
  if (/sha512 checksum mismatch/i.test(m)) return 'File tải về bị hỏng, sẽ tải lại ở lần kiểm tra sau.'
  if (/not signed|publisherName|signature/i.test(m)) return 'Bản cập nhật không có chữ ký số hợp lệ nên không cài.'
  return m.split('\n')[0].slice(0, 200)
}

export function initUpdater(): void {
  const off = offReason()
  if (off) { state = { status: 'off', current: app.getVersion(), reason: off }; return }

  autoUpdater.logger = {
    info: (m: unknown) => appLog('INFO', 'updater', m),
    warn: (m: unknown) => appLog('WARN', 'updater', m),
    error: (m: unknown) => appLog('ERROR', 'updater', m),
    debug: () => undefined
  }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true   // a normal quit installs a downloaded update, silently
  autoUpdater.allowDowngrade = false
  autoUpdater.allowPrerelease = false
  const url = process.env.VIDCC_UPDATE_URL
  if (url) {
    // the same file a build carries (the download cache needs updaterCacheDirName from it)
    const file = join(app.getPath('userData'), 'app-update.override.yml')
    writeFileSync(file, `provider: generic\nurl: ${JSON.stringify(url)}\nupdaterCacheDirName: vidcc-studio-updater\n`, 'utf-8')
    autoUpdater.forceDevUpdateConfig = !app.isPackaged
    autoUpdater.updateConfigPath = file
  }

  autoUpdater.on('checking-for-update', () => { if (state.status !== 'ready') set({ status: 'checking', error: undefined }) })
  autoUpdater.on('update-not-available', () => set({ status: 'latest', checkedAt: Date.now(), version: undefined, progress: undefined }))
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, progress: 0, checkedAt: Date.now() }))
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: p.percent / 100 }))
  autoUpdater.on('update-downloaded', (i) => {
    const again = state.status === 'ready' && state.version === i.version
    set({ status: 'ready', version: i.version, progress: 1 })
    if (!again) for (const cb of readyListeners) { try { cb(i.version) } catch (e) { console.error(e) } }
  })
  autoUpdater.on('error', (e) => {
    appLog('ERROR', 'updater', e)
    // a failed re-check keeps a downloaded update installable
    if (state.status !== 'ready') set({ status: 'error', error: describe(e), checkedAt: Date.now() })
  })

  state = { status: 'idle', current: app.getVersion() }
  setTimeout(() => void checkForUpdate(), FIRST)
  setInterval(() => void checkForUpdate(), EVERY).unref()
}

/** "Kiểm tra cập nhật" and the timer. Errors land in the state (the 'error' event). */
export async function checkForUpdate(): Promise<UpdateState> {
  if (state.status === 'off' || state.status === 'checking' || state.status === 'downloading' || state.status === 'ready') return state
  try { await autoUpdater.checkForUpdates() } catch { /* reported by the 'error' event */ }
  return state
}

export const updateReady = (): boolean => state.status === 'ready'

/** Runs the downloaded installer silently and starts the new version after it. Call only once
 * everything is stopped (index.ts quits through the usual shutdown first). False if it could not. */
export function installAndRestart(): boolean {
  if (!updateReady()) return false
  // quitAndInstall reports a failed start through the 'error' event (synchronously) and does not quit
  let failed: unknown = null
  const onError = (e: unknown) => { failed = e }
  autoUpdater.on('error', onError)
  try {
    autoUpdater.quitAndInstall(true, true)
  } catch (e) {
    failed = e
  } finally {
    autoUpdater.off('error', onError)
  }
  if (failed) {
    appLog('ERROR', 'updater install', failed)
    set({ status: 'error', error: describe(failed) })
    return false
  }
  return true
}
