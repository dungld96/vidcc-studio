import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron'
import { createReadStream, existsSync, linkSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { isSafeToOpen } from '@shared/types'
import { snapshotOf } from '@shared/types'
import type { AudioConfig, ChannelConfig, ChannelEdits, ChannelStyle, SfxEdit, ChannelDefaults, DraftField, ThumbStyle, MusicStatus, MusicClipEdit, NewProjectInput, ProjectMeta, QueueBatchInput, Settings, BotVia, TitleFile, ShotEdit, StockKind, ThumbImport, ThumbText } from '@shared/types'
import * as channels from './channels'
import * as assistant from './assistant'
import { copyProfileToProject } from './thumbprofile'
import { copyStyleToProject } from './style'
import * as sfx from './sfx'
import { startFreesoundProxy } from './freesound'
import * as sfxLib from './sfxlibrary'
import * as musicLib from './musiclibrary'
import * as agent from './agent'
import { newProjectAgent } from './backend'
import { codexSignedIn, loginCodex, stopCodexLogin } from './codex'
import * as auto from './auto'
import * as queue from './queue'
import * as remote from './remote'
import * as slack from './slack'
import * as telegram from './telegram'
import { runChecks, setupToolkit, TOOLKIT_MISSING, toolEnv, toolkitDir, toolkitPython, toolkitReady } from './env'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as google from './google'
import { runToolkit, startAbortableJob, startJob, updateJob, busy, cancelJobs, cancelAllJobs, onJobEnd, runningJobs } from './jobs'
import { alreadyThere, copyFiles, folderFiles } from './copy'
import { stat } from 'node:fs/promises'
import { editThumbText, generateAiThumb, importAiThumb, setMainThumb, subjectRequest, thumbPrompt, thumbText } from './thumbs'
import {
  answerApproval, resolveOrphan, channelIdOfDir, createProjectDir, listProjects, projectDir, readMeta, safeJoin, savePlanEdits,
  setAssetStatus, revertEnhanced, settleStages, snapshot, unwatchAll, unwatchProject, watchProject, writeJson,
  readAudioConfig, saveAudioConfig, importMusicTrack, readJson
} from './projects'
import { push } from './bus'
import { LockBusyError, liveLocks, lockInfo } from './locks'
import { commandLine, descendants, killPids } from './proctree'
import { estimate, getLimits } from './usage'
import { getSettings, saveSettings } from './settings'
import { initAppLog } from './applog'
import { makeBundle } from './bundle'
import { checkForUpdate, initUpdater, installAndRestart, updateReady, updateState } from './updater'

initAppLog()

protocol.registerSchemesAsPrivileged([
  { scheme: 'vidcc', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
])

const pexec = promisify(execFile)

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg',
  '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4', '.m4a': 'audio/mp4',
  '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json', '.srt': 'text/plain; charset=utf-8'
}

/** vidcc://p/<projectId>/<relative path>  — serves project files with Range support. */
function handleProtocol(req: Request): Response {
  const u = new URL(req.url)
  const [, projectId, ...rest] = decodeURIComponent(u.pathname).split('/')
  let file: string
  if (u.hostname === 'c') {   // a channel's files (thumbnail preview): vidcc://c/<channelId>/<path>
    try {
      const f = safeJoin(channels.channelDir(projectId), rest.join('/'))
      return existsSync(f) ? serveFile(f, req) : new Response('not found', { status: 404 })
    } catch { return new Response('forbidden', { status: 403 }) }
  }
  if (u.hostname === 's') {   // a made sound's sample (channel page): vidcc://s/<name>.wav
    try {
      const f = safeJoin(sfx.sampleDir(), [projectId, ...rest].join('/'))
      return existsSync(f) ? serveFile(f, req) : new Response('not found', { status: 404 })
    } catch { return new Response('forbidden', { status: 403 }) }
  }
  if (u.hostname === 'm') {   // a clip of the music library: vidcc://m/<uid>.<ext>
    try {
      const f = safeJoin(join(musicLib.libraryDir(), 'files'), [projectId, ...rest].join('/'))
      return existsSync(f) ? serveFile(f, req) : new Response('not found', { status: 404 })
    } catch { return new Response('forbidden', { status: 403 }) }
  }
  if (u.hostname === 'stock') {
    const c = channels.getClip(projectId)
    if (!c || !existsSync(c.path)) return new Response('not found', { status: 404 })
    return serveFile(c.path, req)
  }
  try {
    if (u.hostname !== 'p' || !projectId) throw new Error('bad url')
    file = safeJoin(projectDir(projectId), rest.join('/'))
  } catch {
    return new Response('forbidden', { status: 403 })
  }
  if (!existsSync(file)) return new Response('not found', { status: 404 })
  return serveFile(file, req)
}

function serveFile(file: string, req: Request): Response {
  const size = statSync(file).size
  const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream'
  const range = req.headers.get('range')
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    let start = m && m[1] ? Number(m[1]) : 0
    let end = m && m[2] ? Number(m[2]) : size - 1
    if (!m?.[1] && m?.[2]) { start = size - Number(m[2]); end = size - 1 }
    end = Math.min(end, size - 1)
    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: { 'content-type': type, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' }
    })
  }
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream
  return new Response(body, { headers: { 'content-type': type, 'content-length': String(size), 'accept-ranges': 'bytes', 'cache-control': 'no-cache' } })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1100, minHeight: 700, title: 'VidCC Studio', backgroundColor: '#14161a',
    autoHideMenuBar: true,
    // Packaged builds take the window icon from the .exe (electron-builder win.icon).
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'resources', 'icon.png') }),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true }
  })
  // Links open in the browser, web links only (file:, ms-*: and other schemes could start programs).
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return
    e.preventDefault()   // the app window never leaves the app
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })
  // Closing the window ends the app (Windows): confirm first while something is running (H3).
  win.on('close', (e) => { if (!shutdown.done) { e.preventDefault(); requestQuit(win) } })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

// ------------------------------------------------------------------ project creation
/** Create the project folder and return at once; the inputs are imported by a background job
 * (a large folder used to freeze the app while it was copied). */
async function createProject(input: NewProjectInput): Promise<string> {
  const channel = channels.getChannel(input.channelId)
  if (channel.status === 'draft') throw new Error(`Kênh “${channel.name}” còn là bản nháp: duyệt và kích hoạt kênh trước khi tạo dự án.`)
  const source = resolveSource(input.source)
  const { id, dir } = createProjectDir(input.name, channels.channelDir(input.channelId))
  copyProfileToProject(channels.channelDir(input.channelId), dir)   // the project's own copy of the thumbnail profile
  copyStyleToProject(channels.channelDir(input.channelId), dir)     // ... and of the production style (1.9)
  musicLib.syncProjectMusic(dir)                                     // ... and the clips of the channel's music sets
  channels.applyDefaultsToProject(dir, input.channelId)              // render/audio settings, the agent notes
  // delivered to the input's Drive folder, else (if asked) to the channel's
  const deliverTo: ProjectMeta['deliverTo'] = source.kind === 'drive' && input.deliverToSourceFolder ? { kind: 'drive', folderId: source.folderId }
    : input.deliverToChannelFolder && channel.driveFolder ? { kind: 'drive', folderId: channel.driveFolder.folderId } : null
  const meta: ProjectMeta = {
    id, name: input.name, brief: input.brief, createdAt: Date.now(), source, deliverTo, light: input.light,
    intro: channels.clipRef(input.intro), outro: channels.clipRef(input.outro), channel: snapshotOf(channel),
    // autonomous: the production queue starts it in its turn (one run at a time), switching it to mode "auto" then
    autoStart: input.mode === 'auto' ? false : input.autoStart, mode: 'guided',
    agentKind: newProjectAgent(),   // fixed for the project's life once its agent has started
    import: { status: 'running', at: Date.now() }
  }
  writeJson(join(dir, 'project.json'), meta)
  push({ kind: 'projects-changed' })
  watchProject(id)
  if (input.mode === 'auto') queueAuto(id)
  void importInputs(id, false)
  return id
}

/** An autonomous run is wanted (new project, "Thử lại"): it waits its turn in the production queue. */
function queueAuto(id: string): void {
  const r = queue.runOrQueue(id)
  if (r.refused) throw new Error(r.refused)
  if (r.queued && r.ahead) agent.record(id, { type: 'app', text: `Đã đưa vào hàng đợi sản xuất: chạy tự động sau ${r.ahead} video phía trước (mỗi lần chỉ chạy một video).` })
}

/** "Thêm vào hàng đợi" (3.1): one project per folder / Drive link, named after the folder, with the
 * shared brief; none starts by itself (the queue starts them). Returns the ids added to the queue
 * and, per source that could not be used, why. */
async function createBatch(input: QueueBatchInput): Promise<{ added: string[]; refused: string[] }> {
  const ids: string[] = []
  const refused: string[] = []
  for (const src of input.sources) {
    const where = src.kind === 'local' ? src.path : src.url
    try {
      let name = src.name?.trim() || ''
      let source: NewProjectInput['source']
      if (src.kind === 'local') {
        if (!existsSync(src.path)) throw new Error('không tìm thấy thư mục')
        name ||= basename(src.path.replace(/[\\/]+$/, '')) || src.path
        source = { kind: 'local', path: src.path }
      } else {
        const folderId = google.parseFolderId(src.url.trim())
        if (!folderId) throw new Error('link thư mục Google Drive không hợp lệ')
        name ||= await google.folderName(folderId, google.accountFor(input.channelId)).catch(() => `Drive ${folderId.slice(0, 8)}`)
        source = { kind: 'drive', url: src.url }
      }
      ids.push(await createProject({
        name, brief: input.brief, source, deliverToSourceFolder: input.deliverToSourceFolder, light: input.light,
        intro: input.intro, outro: input.outro, autoStart: false, mode: 'guided', channelId: input.channelId,
        deliverToChannelFolder: input.deliverToChannelFolder
      }))
    } catch (e) {
      refused.push(`${where}: ${(e as Error).message}`)
    }
  }
  const r = queue.add(ids)
  return { added: r.added, refused: [...refused, ...r.refused] }
}

function resolveSource(src: NewProjectInput['source']): ProjectMeta['source'] {
  if (src.kind === 'local') return { kind: 'local', path: src.path }
  const folderId = google.parseFolderId(src.url.trim())
  if (!folderId) throw new Error('Link thư mục Google Drive không hợp lệ')
  return { kind: 'drive', folderId, url: src.url.trim() }
}

/** "Đổi nguồn…" in the Inputs tab: point the project at another folder (a wrong Drive link, a moved
 * folder) and import from it. `clear` empties input/ first, so nothing from the old source stays. A
 * delivery target that was the old Drive source folder follows the new one (or is dropped). */
async function changeSource(id: string, src: NewProjectInput['source'], clear: boolean): Promise<void> {
  if (importing.has(id)) throw new Error('Đang nhập đầu vào cho dự án này')
  if (clear && ['working', 'starting'].includes(agent.agentStatus(id))) throw new Error('Agent đang làm việc và có thể đang đọc input/. Dừng agent trước khi xoá đầu vào cũ.')
  const source = resolveSource(src)
  if (source.kind === 'local' && !existsSync(source.path)) throw new Error(`Không tìm thấy thư mục ${source.path}`)
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  const old = meta.source
  const followed = old.kind === 'drive' && meta.deliverTo?.kind === 'drive' && meta.deliverTo.folderId === old.folderId
  const deliverTo = followed ? (source.kind === 'drive' ? { kind: 'drive' as const, folderId: source.folderId } : null) : meta.deliverTo
  if (clear) {
    const inputDir = join(dir, 'input')
    if (existsSync(inputDir)) for (const n of readdirSync(inputDir)) rmSync(join(inputDir, n), { recursive: true, force: true })
  }
  writeJson(join(dir, 'project.json'), { ...meta, source, deliverTo })
  push({ kind: 'projects-changed' })
  const where = source.kind === 'local' ? source.path : source.url
  agent.record(id, { type: 'app', text: `Đã đổi nguồn đầu vào sang ${where}${clear ? ' (đã xoá file đầu vào cũ)' : ''}.` })
  if (existsSync(join(dir, '.vidcc', 'session.json'))) {
    agent.notifyAgent(id, `Người dùng đã đổi nguồn đầu vào sang ${where}${clear ? ' và xoá các file cũ trong input/' : ''}; app đang nhập lại input/. Đọc lại input/ trước khi dùng.`)
  }
  void importInputs(id, !clear)
}

const importing = new Set<string>()
const mb = (n: number) => `${(n / 1e6).toFixed(n < 1e8 ? 1 : 0)} MB`

function setImport(id: string, state: NonNullable<ProjectMeta['import']>): void {
  const dir = projectDir(id)
  writeJson(join(dir, 'project.json'), { ...readMeta(dir), import: state })
  push({ kind: 'projects-changed' })
}

/** Copy (local folder) or download (Drive) the project's inputs into input/, as a cancellable job.
 * `again`: "Nhập lại từ nguồn": files already there with the same size are kept. When it succeeds
 * and the agent never ran, the agent starts if the project was created with "Tạo & bắt đầu". */
async function importInputs(id: string, again: boolean): Promise<void> {
  if (importing.has(id)) throw new Error('Đang nhập đầu vào cho dự án này')
  importing.add(id)
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  const inputDir = join(dir, 'input')
  const { job, signal, end } = startAbortableJob(id, meta.source.kind === 'local' ? 'setup' : 'download',
    again ? 'Nhập lại đầu vào từ nguồn' : 'Nhập dữ liệu đầu vào')
  setImport(id, { status: 'running', at: Date.now() })
  try {
    let got: string[] = []
    let kept = 0
    if (meta.source.kind === 'local') {
      if (!existsSync(meta.source.path)) throw new Error(`Không tìm thấy thư mục nguồn ${meta.source.path}`)
      const items = await folderFiles(meta.source.path, inputDir)
      for (const it of items) if (again && await alreadyThere(it.dest, it.size)) kept++
      got = await copyFiles(items, signal, (d, t, name) => updateJob(id, job, { progress: t ? d / t : 1, message: `${name} · ${mb(d)} / ${mb(t)}` }), again)
    } else {
      const account = google.accountFor(channelIdOfDir(dir))   // the channel's own Google account, if it has one
      const files = (await google.listFolder(meta.source.folderId, account)).filter((f) => f.mimeType !== 'application/vnd.google-apps.folder')
      const total = files.reduce((a, f) => a + Number(f.size || 0), 0)
      let before = 0
      for (const f of files) {
        signal.throwIfAborted()
        if (again && f.size && await alreadyThere(google.driveDest(f, inputDir), Number(f.size))) { kept++; before += Number(f.size); continue }
        await google.downloadFile(f, inputDir, (n) => updateJob(id, job, {
          progress: total ? (before + n) / total : undefined, message: `Tải ${f.name} · ${mb(before + n)}${total ? ' / ' + mb(total) : ''}`
        }), signal, account)
        before += Number(f.size || 0)
        got.push(f.name)
      }
    }
    updateJob(id, job, { status: 'done', progress: 1, message: `${got.length} file${kept ? `, giữ ${kept} file đã có` : ''}` })
    setImport(id, { status: 'done', at: Date.now() })
    agent.record(id, { type: 'app', text: `${again ? 'Đã nhập lại' : 'Đã nhập'} ${got.length} file đầu vào${got.length ? ': ' + got.join(', ') : ''}${kept ? ` (giữ ${kept} file đã có)` : ''}.` })
    if (queue.inQueue(id)) queue.importEnded(id)   // 3.1: the queue starts it in its turn
    else if (meta.mode === 'auto' && !meta.autoRun) queueAuto(id)   // 0.5: in its turn, then checks the project and kicks off
    else if (meta.autoStart && meta.mode !== 'auto' && !existsSync(join(dir, '.vidcc', 'session.json'))) agent.sendMessage(id, agent.kickoffPrompt(id))
  } catch (e) {
    const cancelled = signal.aborted
    const msg = cancelled ? 'Đã huỷ.' : (e as Error).message
    updateJob(id, job, { status: 'failed', message: msg })
    setImport(id, { status: cancelled ? 'cancelled' : 'failed', at: Date.now(), message: msg })
    agent.record(id, { type: 'error', text: `Nhập đầu vào ${cancelled ? 'đã bị huỷ' : 'thất bại: ' + msg}. Bấm “Nhập lại từ nguồn” ở tab Đầu vào để thử lại.` })
    remote.importFailed(id, msg)
  } finally {
    end()
    importing.delete(id)
  }
  if (queue.inQueue(id) && readMeta(dir)?.import?.status !== 'done') queue.importEnded(id)   // skipped with the reason
}

/**
 * What an upload reads (M10): a hard link to the output taken when the upload starts, in
 * .vidcc/upload/ (same volume, no copy). The agent may re-assemble output/final.mp4 meanwhile
 * (written to .part then renamed over it): the link keeps the old file whole, so Drive never gets
 * half of each. Where hard links fail (FAT/exFAT, some network drives) the file is read in place
 * and changed() tells the caller to throw the upload away.
 */
function uploadSnapshot(dir: string, src: string) {
  const sig = (f: string) => { const st = statSync(f); return `${st.size}:${st.mtimeMs}:${st.ino}` }
  const before = sig(src)
  const box = join(dir, '.vidcc', 'upload')
  mkdirSync(box, { recursive: true })
  for (const n of readdirSync(box)) if (!liveSnaps.has(join(box, n))) rmSync(join(box, n), { force: true })   // left by a crash
  const link = join(box, `${Date.now()}-${basename(src)}`)
  let linked = false
  try { linkSync(src, link); linked = true; liveSnaps.add(link) } catch { /* read in place */ }
  return {
    path: linked ? link : src,
    linked,
    changed: () => { try { return sig(src) !== before } catch { return true } },
    release: () => { if (linked) { liveSnaps.delete(link); rmSync(link, { force: true }) } }
  }
}
const liveSnaps = new Set<string>()
// quitting mid-upload: drop the links now (each can hold a whole old cut on disk)
app.on('will-quit', () => { for (const l of liveSnaps) rmSync(l, { force: true }) })

/** Upload output files (paths relative to the project) to the project's Drive destination (the channel's account),
 * one cancellable job each; returns the links. Only ever started by a human: the Delivery tab's button, or the
 * "Tải lên Drive" button on a bot's delivery note (remote.ts). */
async function uploadOutputs(id: string, files: string[]): Promise<string[]> {
  const dir = projectDir(id)
  const meta = readMeta(dir)!
  const parent = meta.deliverTo?.folderId ?? null
  const account = google.accountFor(channelIdOfDir(dir))
  const links: string[] = []
  for (const rel of files) {
    const { job, signal, end } = startAbortableJob(id, 'upload', `Tải lên Drive: ${rel}`)
    const src = safeJoin(dir, rel)
    const snap = uploadSnapshot(dir, src)
    try {
      const r = await google.uploadFile(snap.path, `${meta.name}_${rel.split('/').pop()}`, parent,
        (f) => updateJob(id, job, { progress: f, message: `${Math.round(f * 100)}%` }), signal, account)
      const changed = snap.changed()
      if (changed && !snap.linked) {   // read in place and the file moved under us: not trustworthy
        await google.deleteFile(r.id, account).catch(() => {})
        throw new Error(`${rel} đã được ghép lại trong lúc tải lên; đã xoá bản tải dở trên Drive. Hãy tải lại.`)
      }
      const note = changed ? ` (bản lúc bắt đầu tải; ${rel} đã được ghép lại sau đó, bản mới chưa tải lên)` : ''
      updateJob(id, job, { status: 'done', progress: 1, message: (r.webViewLink || '') + note })
      if (r.webViewLink) links.push(r.webViewLink)
      agent.record(id, { type: 'app', text: `Đã tải ${rel} lên Google Drive${r.webViewLink ? ': ' + r.webViewLink : ''}${note}` })
    } catch (e) {
      const msg = signal.aborted ? 'Đã huỷ.' : (e as Error).message
      updateJob(id, job, { status: 'failed', message: msg })
      if (signal.aborted) break        // the rest of the batch is cancelled too
      throw new Error(msg)
    } finally {
      snap.release()
      end()
    }
  }
  return links
}

/** "+ Thêm file" in the Inputs tab: copied without blocking, as a cancellable job. */
async function addInputs(id: string, files: string[]): Promise<void> {
  const dir = projectDir(id)
  const items = await Promise.all(files.map(async (f) => ({ src: f, dest: join(dir, 'input', basename(f)), size: (await stat(f)).size })))
  const { job, signal, end } = startAbortableJob(id, 'setup', 'Thêm file đầu vào')
  try {
    const got = await copyFiles(items, signal, (d, t, name) => updateJob(id, job, { progress: t ? d / t : 1, message: `${name} · ${mb(d)} / ${mb(t)}` }))
    updateJob(id, job, { status: 'done', progress: 1 })
    agent.notifyAgent(id, `Người dùng đã thêm file vào input/: ${got.join(', ')}`)
  } catch (e) {
    updateJob(id, job, { status: 'failed', message: signal.aborted ? 'Đã huỷ.' : (e as Error).message })
    if (!signal.aborted) throw e
  } finally {
    end()
  }
}

/** A project left outside any channel (3.5) goes into one: only while nothing works on it, since its
 * folder is renamed. The agent's next message starts a session briefed from the project files. */
function moveToChannel(id: string, cid: string): void {
  const dir = projectDir(id)
  if (channelIdOfDir(dir)) throw new Error('Dự án đã thuộc một kênh')
  if (agent.agentAlive(id) || busy(id) || importing.has(id) || Object.keys(liveLocks(dir)).length) {
    throw new Error('Đang có việc chạy trên dự án này (agent, tác vụ hoặc nhập đầu vào). Dừng agent và chờ các việc xong rồi chuyển.')
  }
  if (queue.inQueue(id)) throw new Error('Dự án đang trong hàng đợi. Bỏ khỏi hàng đợi trước khi chuyển.')
  channels.moveProjectInto(dir, cid)
  unwatchProject(id)
  channels.relinkClips()
  push({ kind: 'projects-changed' })
  push({ kind: 'channels-changed' })
}

// ------------------------------------------------------------------ IPC
/** music.py --status (quick, read-only). null when there is no plan yet. */
async function musicStatus(id: string): Promise<MusicStatus | null> {
  const dir = projectDir(id)
  if (!toolkitReady()) return null
  try {
    const { stdout } = await pexec(toolkitPython(), [join(toolkitDir(), 'music.py'), dir, '--status'],
      { cwd: dir, env: toolEnv(), windowsHide: true, timeout: 30000 })
    return JSON.parse(stdout.trim().split('\n').pop() || 'null') as MusicStatus
  } catch {
    return null
  }
}

/** "Chọn" / "Lưu" on the title card (3.7): the human's title, through title.py so the agent's checks and the
 * file contract stay in one place. It is theirs from then on (by: human): the agent never replaces it. */
async function pickTitle(id: string, choice: { index?: number; text?: string }): Promise<void> {
  if (!toolkitReady()) throw new Error(TOOLKIT_MISSING)
  const dir = projectDir(id)
  const args = choice.text !== undefined ? ['--text', choice.text] : [String((choice.index ?? -1) + 1)]
  try {
    await pexec(toolkitPython(), [join(toolkitDir(), 'title.py'), dir, 'pick', ...args, '--by', 'human'],
      { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true, timeout: 60000 })
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string; message: string }
    if (x.code !== 1) throw new Error((x.stderr || x.stdout || x.message).trim().split('\n').pop())   // 1: saved, a check fails
  }
  const t = readJson<TitleFile | null>(join(dir, 'output', 'titles.json'), null)
  push({ kind: 'project-changed', projectId: id, what: ['outputs'] })
  if (t) agent.notifyAgent(id, `Người dùng đã ${choice.text !== undefined ? 'sửa' : 'chọn'} tiêu đề YouTube: “${t.title}” (output/title.txt, by: human). Giữ nguyên tiêu đề này; title.py set chỉ cập nhật các phương án.`)
}

/** The title's checks read the delivered thumbnail's words (no word said twice): after the thumbnail's words or
 * the delivered thumbnail change, title.py check brings output/titles.json up to date. Quiet when there is no title. */
async function recheckTitle(id: string): Promise<void> {
  const dir = projectDir(id)
  if (!toolkitReady() || !existsSync(join(dir, 'output', 'titles.json'))) return
  try {
    await pexec(toolkitPython(), [join(toolkitDir(), 'title.py'), dir, 'check'],
      { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true, timeout: 60000 })
  } catch { /* 1: a check fails, shown with the title; anything else: the agent's next title.py run tells */ }
  push({ kind: 'project-changed', projectId: id, what: ['outputs'] })
}

/** Someone else (usually the agent's toolkit run) owns the file: say so, never write over it. */
function lockMessage(e: LockBusyError): string {
  const who = e.holder.owner === 'app' ? 'App' : 'Agent'
  switch (e.lock) {
    case 'plan': return `${who} đang lập lại kế hoạch cảnh. Sửa của bạn vẫn còn, lưu lại sau khi xong.`
    case 'manifest': return `${who} đang cập nhật thư viện tư liệu, tạm thời chỉ xem. Thao tác lại khi xong.`
    case 'approvals': return `${who} đang ghi yêu cầu duyệt. Thử lại sau giây lát.`
    case 'audio': return 'Cấu hình âm thanh đang được lưu. Thử lại sau giây lát.'
    default: return `${who} đang ghi ${e.lock}. Thử lại sau giây lát.`
  }
}

function registerIpc() {
  const h = <A extends unknown[], R>(ch: string, fn: (...a: A) => R | Promise<R>) =>
    ipcMain.handle(ch, async (_e, ...a) => {
      try {
        return await fn(...(a as A))
      } catch (e) {
        throw e instanceof LockBusyError ? new Error(lockMessage(e)) : e
      }
    })
  /** A handler that changes a project (its first argument is the id): refused while it runs in autonomous mode (0.5). */
  const hp = <A extends unknown[], R>(ch: string, fn: (id: string, ...a: A) => R | Promise<R>) =>
    h(ch, (id: string, ...a: A) => { auto.assertNotAuto(id); return fn(id, ...a) })
  /** Talking to the agent: also refused while an autonomous run waits to be retried. */
  const ha = <A extends unknown[], R>(ch: string, fn: (id: string, ...a: A) => R | Promise<R>) =>
    h(ch, (id: string, ...a: A) => { auto.assertAgentAllowed(id); return fn(id, ...a) })

  h('settings:get', () => getSettings())
  h('settings:save', (p: Partial<Settings>) => {
    const r = saveSettings(p)
    if (p.gitBashPath !== undefined) agent.releaseWaiting(listProjects({ assistants: true }).map((m) => m.id))
    if (p.telegramEnabled !== undefined || p.telegramBotToken !== undefined) telegram.reconfigure()
    if (p.slackEnabled !== undefined || p.slackBotToken !== undefined || p.slackAppToken !== undefined) slack.reconfigure()
    return r
  })
  // remote control bots (3.6): pairing, test message; the switches and the tokens are settings
  const botOf = (via: BotVia) => (via === 'slack' ? slack : telegram)
  h('bot:status', (via: BotVia) => botOf(via).getStatus())
  h('bot:pair', (via: BotVia) => botOf(via).startPairing())
  h('bot:unpair', (via: BotVia) => botOf(via).unpair())
  h('bot:test', (via: BotVia) => botOf(via).sendTest())
  h('bot:slackManifest', () => JSON.stringify(slack.MANIFEST, null, 2))
  h('checks:run', async () => {
    const r = await runChecks()   // looks for Git Bash afresh
    agent.releaseWaiting(listProjects({ assistants: true }).map((m) => m.id))
    return r
  })
  h('toolkit:setup', async () => {
    const log: string[] = []
    const ok = await setupToolkit((l) => { log.push(l); push({ kind: 'job', projectId: '_setup', job: { id: 'setup', kind: 'setup', label: 'Cài bộ công cụ', status: 'running', message: l, startedAt: Date.now() } }) })
    push({ kind: 'job', projectId: '_setup', job: { id: 'setup', kind: 'setup', label: 'Cài bộ công cụ', status: ok ? 'done' : 'failed', message: log.slice(-3).join('\n'), startedAt: Date.now() } })
    if (ok) agent.releaseWaiting(listProjects({ assistants: true }).map((m) => m.id))
    if (ok) musicLib.measureMissing()   // clips imported before the toolkit was there
    return { ok, log: log.slice(-40).join('\n') }
  })
  // Codex (3.8): the app's own login, with the user's ChatGPT account
  h('codex:status', () => ({ signedIn: codexSignedIn() }))
  h('codex:login', async () => {
    const r = await loginCodex((url) => { void shell.openExternal(url) })
    if (r.ok) agent.releaseWaiting(listProjects({ assistants: true }).map((m) => m.id))
    return r
  })
  // the shared account (no channel id) or a channel's own (3.5)
  h('google:status', (cid?: string | null) => ({
    configured: !!getSettings().googleClientId, connected: google.isConnected(), own: cid ? google.isConnected(cid) : false
  }))
  h('google:connect', async (cid?: string | null) => { await google.connect(cid ?? null); push({ kind: 'channels-changed' }) })
  h('google:disconnect', (cid?: string | null) => { google.disconnect(cid ?? null); push({ kind: 'channels-changed' }) })

  // "Gói lỗi" (0.4): read-only, so it works during an autonomous run too
  h('bundle:make', async (id: string | null): Promise<string | null> => {
    const b = await makeBundle(id)
    const r = await dialog.showSaveDialog({
      title: 'Lưu gói lỗi', defaultPath: join(app.getPath('desktop'), b.name),
      filters: [{ name: 'ZIP', extensions: ['zip'] }]
    })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, b.data)
    shell.showItemInFolder(r.filePath)
    return r.filePath
  })
  h('dialog:pickFolder', async () => (await dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths[0] || null)
  h('dialog:pickFiles', async () => (await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })).filePaths)

  h('projects:list', () => listProjects())
  h('projects:create', (input: NewProjectInput) => createProject(input))
  h('project:snapshot', (id: string) => { watchProject(id); return snapshot(id) })
  h('project:history', (id: string) => agent.history(id))
  hp('project:addInputs', (id: string, files: string[]) => addInputs(id, files))
  hp('project:reimport', (id: string) => { if (importing.has(id)) throw new Error('Đang nhập đầu vào cho dự án này'); void importInputs(id, true) })
  hp('project:changeSource', (id: string, src: NewProjectInput['source'], clear: boolean) => changeSource(id, src, clear))
  hp('project:updateMeta', (id: string, patch: Partial<ProjectMeta>) => {
    const dir = projectDir(id)
    writeJson(join(dir, 'project.json'), { ...readMeta(dir), ...patch })
    push({ kind: 'projects-changed' })
  })

  ha('agent:start', (id: string) => {
    const started = existsSync(join(projectDir(id), '.vidcc', 'session.json'))
    agent.sendMessage(id, started ? 'Tiếp tục công việc từ chỗ đã dừng. Kiểm tra .vidcc/state.json và các file trong work/ trước.' : agent.kickoffPrompt(id))
  })
  ha('agent:send', (id: string, text: string) => agent.sendMessage(id, text))
  ha('agent:interrupt', (id: string) => agent.interrupt(id))
  hp('agent:stop', (id: string) => agent.stop(id))
  h('agent:resumeNow', (id: string) => agent.resumeNow(id))
  h('auto:handover', (id: string) => auto.handover(id))
  h('auto:start', (id: string) => queueAuto(id))   // "Thử lại": in its turn, like every autonomous run
  // production queue (3.1): app-level, so not refused while a project runs on its own
  h('queue:get', () => queue.getQueue())
  h('queue:createBatch', (input: QueueBatchInput) => createBatch(input))
  h('queue:add', (ids: string[]) => queue.add(ids))
  h('queue:remove', (id: string) => queue.remove(id))
  h('queue:move', (id: string, by: -1 | 1) => queue.move(id, by))
  h('queue:clearFinished', () => queue.clearFinished())
  h('queue:start', () => queue.start())
  h('queue:pause', () => queue.pause())
  h('dialog:pickFolders', async () => (await dialog.showOpenDialog({ properties: ['openDirectory', 'multiSelections'] })).filePaths)
  h('auto:toGuided', (id: string) => auto.toGuided(id))
  h('usage:overview', () => ({ limits: getLimits(), estimate: estimate(listProjects()) }))

  ha('approvals:answer', (id: string, approvalId: string, answer: string, note: string) => {
    const a = answerApproval(id, approvalId, answer, note)
    if (a) agent.sendMessage(id, `[APPROVAL ${approvalId}] ${answer}${note ? ' — ' + note : ''}`)
  })
  hp('assets:setStatus', (id: string, ids: string[], status: 'approved' | 'rejected' | 'pending', reason?: string) =>
    setAssetStatus(id, ids, status, reason))
  hp('assets:revertEnhance', (id: string, ids: string[]) => revertEnhanced(id, ids))
  hp('plan:save', (id: string, edits: ShotEdit[]) => savePlanEdits(id, edits))
  hp('title:pick', (id: string, choice: { index?: number; text?: string }) => pickTitle(id, choice))
  hp('plan:resolveOrphan', (id: string, oid: string, apply: boolean) => resolveOrphan(id, oid, apply))

  // channels (3.5)
  h('channels:list', () => channels.listChannels())
  // a new channel is a draft, filled by the assistant ("Tạo với trợ lý") or by hand ("Tự điền"), and activated after review
  h('channels:create', (input: { name: string; language: string; profileFrom?: string | null; template?: string;
    assistant?: { idea: string; autoDecide: boolean; model?: string; given: { name: boolean; language: boolean; template?: boolean } } | null; manual?: boolean }) => {
    const c = channels.createChannel({ name: input.name, language: input.language, profileFrom: input.profileFrom, template: input.template,
      draft: !!(input.assistant || input.manual) })
    if (input.assistant) assistant.startAssistant(c.id, input.assistant)
    else if (input.manual) assistant.startManual(c.id)
    return c
  })
  h('assistant:start', (cid: string, opts: { idea: string; autoDecide?: boolean; model?: string }) => assistant.startAssistant(cid, opts))
  h('assistant:manual', (cid: string) => assistant.startManual(cid))
  h('assistant:id', (cid: string) => assistant.assistantId(cid))
  h('assistant:draft', (cid: string) => assistant.draftView(cid))
  h('assistant:saveField', (cid: string, field: DraftField, value: unknown) => assistant.saveDraftField(cid, field, value))
  h('assistant:confirmField', (cid: string, field: DraftField) => assistant.confirmDraftField(cid, field))
  h('assistant:proposal', (cid: string, field: DraftField, accept: boolean) => assistant.resolveProposal(cid, field, accept))
  h('assistant:preview', (cid: string) => assistant.previewDraft(cid))
  h('assistant:apply', (cid: string) => assistant.applyDraft(cid))
  h('channels:update', (cid: string, patch: Partial<Pick<ChannelConfig, 'name' | 'language'>>) => channels.updateChannel(cid, patch))
  h('channels:save', (cid: string, e: ChannelEdits) => channels.saveChannelEdits(cid, e))
  h('channels:updateDefaults', (cid: string, patch: { defaults?: Partial<ChannelDefaults>; driveUrl?: string | null }) => channels.updateChannelDefaults(cid, patch))
  h('channels:defaultsFromProject', (pid: string) => channels.defaultsFromProject(projectDir(pid)))
  h('channels:setDefaultClip', (cid: string, kind: StockKind, clipId: string | null) => channels.setDefaultClip(cid, kind, clipId))
  h('sfxlib:list', (cid: string) => sfxLib.listChannelSfx(cid))
  h('sfxlib:add', async (cid: string, o: { name: string; what: string; bed: boolean }) => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Âm thanh', extensions: ['wav', 'mp3', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus'] }] })
    if (!r.filePaths[0]) return false
    sfxLib.addChannelSfx(cid, r.filePaths[0], o)
    return true
  })
  h('sfxlib:addMany', async (cid: string, how: 'files' | 'folder', o: { what: string; bed: boolean }) => {
    const r = await dialog.showOpenDialog(how === 'folder' ? { properties: ['openDirectory', 'multiSelections'] }
      : { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Âm thanh', extensions: sfxLib.AUDIO.map((e) => e.slice(1)) }] })
    if (!r.filePaths.length) return null
    return sfxLib.addChannelSfxPaths(cid, r.filePaths, o)
  })
  h('sfxlib:remove', (cid: string, id: string) => sfxLib.removeChannelSfx(cid, id))
  // the app's music library (musiclibrary.ts): the "Thư viện nhạc" screen; a channel picks its sets
  h('music:library', () => musicLib.getLibrary())
  h('music:import', async (paths: string[] | null, how: 'files' | 'folder', sets?: string[]) => {
    if (!paths) {
      const r = await dialog.showOpenDialog(how === 'folder' ? { properties: ['openDirectory', 'multiSelections'] }
        : { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Nhạc', extensions: musicLib.MUSIC_EXT }] })
      if (!r.filePaths.length) return null
      paths = r.filePaths
    }
    return musicLib.importPaths(paths, { sets })
  })
  h('music:update', (uids: string[], e: MusicClipEdit) => musicLib.updateClips(uids, e))
  h('music:remove', (uids: string[]) => musicLib.removeClips(uids))
  h('music:createSet', (name: string) => musicLib.createSet(name))
  h('music:renameSet', (id: string, name: string) => musicLib.renameSet(id, name))
  h('music:deleteSet', (id: string) => musicLib.deleteSet(id))
  h('music:channelSets', (cid: string, sets: string[]) => musicLib.setChannelSets(cid, sets))
  h('music:openDir', async () => {
    const d = musicLib.libraryDir()
    mkdirSync(d, { recursive: true })
    const err = await shell.openPath(d)
    if (err) throw new Error(err)
  })
  hp('sfxlib:promote', (id: string, dlId: string) => {
    const cid = listProjects().find((x) => x.id === id)?.channelId
    if (!cid) throw new Error('Dự án không thuộc kênh nào')
    const e = sfxLib.promoteDownload(id, cid, dlId)
    agent.notifyAgent(id, `Người dùng đã lưu âm dl:${dlId} vào thư viện kênh (lib:${e.id}, có trong các dự án sau / sau "Cập nhật theo kênh").`)
    return e
  })
  h('style:templates', () => channels.styleTemplates())
  h('style:get', (cid: string) => channels.readStyle(cid))
  h('style:save', (cid: string, st: ChannelStyle, guide: string) => channels.saveStyle(cid, st, guide))
  h('style:reset', (cid: string, template: string) => channels.resetStyle(cid, template))
  h('thumbProfile:get', (cid: string) => channels.readThumbProfile(cid))
  h('thumbProfile:save', (cid: string, style: ThumbStyle, guide: string) => channels.saveThumbProfile(cid, style, guide))
  h('thumbProfile:reset', (cid: string) => channels.resetThumbProfile(cid))
  h('thumbProfile:preview', (cid: string) => channels.previewThumbProfile(cid))
  h('thumbProfile:addFont', async (cid: string) => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Font', extensions: ['ttf', 'otf', 'ttc'] }] })
    return r.filePaths[0] ? channels.addThumbFont(cid, r.filePaths[0]) : null
  })
  h('stock:list', (cid: string) => channels.listClips(cid))
  h('stock:add', async (cid: string, kind: StockKind) => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] }] })
    return r.filePaths[0] ? await channels.addClip(cid, kind, r.filePaths[0]) : null
  })
  h('stock:rename', (clipId: string, name: string) => channels.renameClip(clipId, name))
  h('stock:remove', (clipId: string) => channels.removeClip(clipId))
  hp('project:setClip', (id: string, kind: StockKind, clipId: string | null) => {
    const dir = projectDir(id)
    writeJson(join(dir, 'project.json'), { ...readMeta(dir), [kind]: channels.clipRef(clipId) })
    push({ kind: 'projects-changed' })
  })
  hp('project:refreshChannel', (id: string) => {
    const dir = projectDir(id)
    const cid = channelIdOfDir(dir)
    if (!cid) throw new Error('Dự án chưa thuộc kênh nào')
    channels.refreshProjectChannel(dir, cid)
    push({ kind: 'projects-changed' })
    const c = channels.getChannel(cid)
    agent.notifyAgent(id, `Người dùng đã cập nhật dự án theo kênh “${c.name}” (project.json "channel": ngôn ngữ ${c.language}; hồ sơ thumbnail mới trong channel/thumbnail/: đọc lại guide.md trước khi làm thumbnail).`)
  })
  hp('project:moveToChannel', (id: string, cid: string) => moveToChannel(id, cid))

  h('audio:get', (id: string) => readAudioConfig(id))
  h('audio:musicStatus', (id: string) => musicStatus(id))
  h('project:style', (id: string) => sfx.projectStyle(id))
  h('sfx:catalog', () => sfx.catalog())
  h('sfx:sample', (name: string) => sfx.sample(name))
  h('sfx:state', (id: string) => sfx.state(id))
  hp('sfx:edit', async (id: string, e: SfxEdit) => {
    const st = await sfx.edit(id, e)
    const what = e.op === 'add' ? `thêm ${e.sound} lúc ${e.at.toFixed(1)} s` : e.op === 'remove' ? `xoá ${e.cue}`
      : e.op === 'mute' ? `tắt âm nhấn tự động ${e.cue}` : e.op === 'unmute' ? `bật lại ${e.cue}` : `sửa ${e.cue}`
    agent.notifyAgent(id, `Người dùng đã sửa sound effect trong app (${what}; work/sfx.json). Cue người dùng thêm/sửa/khoá là của họ: giữ nguyên.`)
    return st
  })
  hp('audio:save', (id: string, patch: Partial<AudioConfig>) => saveAudioConfig(id, patch))
  hp('audio:pickTrack', async (id: string) => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] }] })
    if (!r.filePaths[0]) return null
    const rel = await importMusicTrack(id, r.filePaths[0])
    saveAudioConfig(id, { source: 'file', file: rel, music: true })
    return rel
  })

  h('tools:run', async (id: string, what: 'render' | 'plan' | 'assemble' | 'still' | 'music' | 'preview' | 'enhance', arg?: number) => {
    if (what !== 'still' && what !== 'preview') auto.assertNotAuto(id)   // looking (a frame, a listen) is fine while it runs
    if (busy(id) && what !== 'still') throw new Error('Đang có tác vụ khác chạy cho dự án này')
    const dir = projectDir(id)
    // The agent's own render/assemble/music run holds the render lock: never start a second one.
    const renderLock = lockInfo(dir, 'render')
    const needsRender = what === 'render' || what === 'assemble' || what === 'music'
    if (renderLock && needsRender) {
      throw new Error('Agent đang render / ghép video cho dự án này (xem tiến độ ở bảng công đoạn). Thao tác lại khi agent xong.')
    }
    if (what === 'render') {
      const ok = await runToolkit(id, dir, 'render.py', [], 'render', 'Render phần thay đổi')
      agent.notifyAgent(id, ok ? 'Người dùng đã sửa shot và render lại các đoạn thay đổi từ app.' : 'Render từ app bị lỗi; xem work/segments.')
      return ok
    }
    if (what === 'enhance') {
      const ok = await runToolkit(id, dir, 'enhance.py', ['run'], 'enhance', 'Làm nét ảnh mờ')
      if (ok) agent.notifyAgent(id, 'Người dùng đã làm nét các ảnh mờ từ app (work/assets/enhanced, trường "enhanced" trong manifest). Render lại để áp dụng.')
      return ok
    }
    if (what === 'plan') return runToolkit(id, dir, 'plan.py', [], 'plan', 'Lập lại danh sách cảnh')
    if (what === 'assemble') {
      const ok = await runToolkit(id, dir, 'assemble.py', [], 'assemble', 'Ghép video hoàn chỉnh')
      if (ok) agent.notifyAgent(id, 'Người dùng đã ghép lại output/final.mp4 từ app.')
      return ok
    }
    if (what === 'music') {
      // arg 1: another variation of the same mood (new seed); arg 0: back to the default one
      if (arg === 1) saveAudioConfig(id, { seed: Math.floor(Math.random() * 999_999) + 1 })
      else if (arg === 0) saveAudioConfig(id, { seed: null })
      const ok = await runToolkit(id, dir, 'music.py', ['--if-stale'], 'music', arg === 1 ? 'Soạn biến tấu nhạc nền' : 'Soạn nhạc nền')
      if (ok) agent.notifyAgent(id, `Người dùng đã đổi nhạc nền từ app (work/audio/music.wav, seed ${readAudioConfig(id).seed ?? 'mặc định'} trong work/audio.json). Giữ lựa chọn này.`)
      return ok
    }
    if (what === 'preview') {
      const cfg = readAudioConfig(id)
      if (cfg.music && (cfg.source === 'generated' || cfg.source === 'library')) {
        // the score (or the library track) is rebuilt only when it no longer matches mood / variation / cues / timing
        const st = await musicStatus(id)
        if (st && !st.fresh) {
          if (renderLock) throw new Error('Nhạc nền cần soạn lại theo cài đặt mới, nhưng agent đang render / ghép video. Nghe thử lại khi agent xong.')
          if (!(await runToolkit(id, dir, 'music.py', ['--if-stale'], 'music', 'Soạn lại nhạc nền theo cài đặt mới'))) return null
        }
      }
      const start = Number(arg || 0)
      const ok = await runToolkit(id, dir, 'mix.py', ['--preview', String(start), '75'], 'mix', 'Trộn đoạn nghe thử')
      return ok ? 'work/audio/preview.m4a' : null
    }
    if (what === 'still') {
      const t = Number(arg || 0)
      await runToolkit(id, dir, 'render.py', ['--still', String(t)], 'still', `Xem khung hình ${t.toFixed(1)} s`)
      return `work/review/still_${t.toFixed(1)}.jpg`
    }
    return false
  })
  h('thumb:prompt', (id: string, thumb: string) => thumbPrompt(id, thumb))
  hp('thumb:importAi', async (id: string, thumb: string): Promise<ThumbImport | null> => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Ảnh', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    if (!r.filePaths[0]) return null
    const res = await importAiThumb(id, thumb, r.filePaths[0])
    if (res.file) agent.notifyAgent(id, `Người dùng đã đưa vào một ảnh tạo bằng AI khác; app đã chèn chữ theo spec của ${thumb} thành ${res.file} (check.py: ${res.ok ? 'không có lỗi bắt buộc' : 'có lỗi bắt buộc'}; vị trí nhân vật đang giả định theo bản phác). Không cần làm lại thumbnail; chỉ khoanh "ai_subject" khi người dùng nhờ.`)
    return res
  })
  hp('thumb:generateAi', async (id: string, thumb: string): Promise<ThumbImport> => {
    const res = await generateAiThumb(id, thumb)
    if (res.file) agent.notifyAgent(id, `Người dùng đã tạo một ảnh bằng API tạo ảnh (${getSettings().imageApiModel.trim()}) từ prompt của ${thumb}; app đã chèn chữ theo spec thành ${res.file} (check.py: ${res.ok ? 'không có lỗi bắt buộc' : 'có lỗi bắt buộc'}; vị trí nhân vật đang giả định theo bản phác). Không cần làm lại thumbnail; chỉ khoanh "ai_subject" khi người dùng nhờ.`)
    return res
  })
  h('thumb:text', (id: string, thumb: string) => thumbText(id, thumb))
  hp('thumb:editText', async (id: string, thumb: string, t: ThumbText): Promise<ThumbImport> => {
    const res = await editThumbText(id, thumb, t)
    if (res.file) {
      await recheckTitle(id)
      const words = t.style === 'headline' ? `headline “${t.headline.filter(Boolean).join(' / ')}”, nhãn “${t.label}”` : `hook “${t.hook}”, tiêu đề “${t.title}${t.title_accent}”`
      agent.notifyAgent(id, `Người dùng đã tự sửa chữ của ${thumb} (${words}); app đã ghi vào spec với "text_by": "human" và dựng lại + kiểm tra (check.py: ${res.ok ? 'không có lỗi bắt buộc' : 'có lỗi bắt buộc'}). Không đổi lại chữ này. App đã chạy lại title.py check: nếu tiêu đề YouTube giờ trùng chữ với thumbnail chính (output/titles.json), viết lại tiêu đề (trừ khi người dùng đã chọn tiêu đề: khi đó nói với họ).`)
    }
    return res
  })
  ha('thumb:askSubject', (id: string, thumb: string) => agent.sendMessage(id, subjectRequest(id, thumb)))
  hp('thumb:setMain', (id: string, thumb: string) => {
    setMainThumb(id, thumb)
    void recheckTitle(id)
    agent.notifyAgent(id, `Người dùng đã chọn ${thumb} làm output/thumbnail.jpg (bản cũ giữ ở output/thumbnail_A.jpg).`)
  })
  hp('tools:cancel', (id: string) => cancelJobs(id))

  hp('deliver:upload', (id: string, files: string[]) => uploadOutputs(id, files))

  // Opens folders and safe file types only; anything that could run (H6) is shown in its folder.
  h('shell:openPath', async (id: string, rel: string): Promise<'opened' | 'shown'> => {
    const dir = projectDir(id)
    const full = safeJoin(dir, rel || '.')
    const real = realpathSync(full)   // a link named x.mp4 may point at a program elsewhere
    const inside = real === realpathSync(dir) || real.startsWith(realpathSync(dir) + sep)
    if (inside && (statSync(real).isDirectory() || isSafeToOpen(real))) {
      await shell.openPath(real)
      return 'opened'
    }
    shell.showItemInFolder(full)
    return 'shown'
  })
  h('shell:showItem', (id: string, rel: string) => shell.showItemInFolder(safeJoin(projectDir(id), rel)))
  h('update:state', () => updateState())
  h('update:check', () => checkForUpdate())
  h('update:install', () => requestQuit(BrowserWindow.getAllWindows()[0], true))
  h('shell:openExternal', (url: string) => { if (/^https?:\/\//.test(url)) shell.openExternal(url) })
}

// Windows shows notifications (the production queue's) only for an app with this id (electron-builder appId)
if (process.platform === 'win32') app.setAppUserModelId('app.vidcc.studio')

app.whenReady().then(() => {
  protocol.handle('vidcc', handleProtocol)
  startFreesoundProxy()
  registerIpc()
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  onJobEnd(settleStages)
  agent.onTurnEnd(auto.onTurnEnd)
  queue.init()
  remote.init({
    createProject, importing: () => [...importing], upload: uploadOutputs,
    // the bots ask only while nothing runs; never with the quit confirmation, which nobody would answer
    restartToUpdate: () => {
      if (busyList().length || !updateReady() || shutdown.started) return false
      requestQuit(BrowserWindow.getAllWindows()[0], true)
      return true
    }
  })
  // the bots start once what the last run left is settled (they refuse new work while anything runs)
  void recoverAfterRestart().finally(() => {
    for (const b of [telegram, slack]) { try { b.reconfigure() } catch (e) { console.error('starting a remote bot failed', e) } }
  })
  initUpdater()
})

// ------------------------------------------------------------------ after a crash or a quit (0.2)
// What the last run left: toolkit jobs it started that outlived it (a crash), stages still marked
// 'running', and agent turns cut short. Those turns resume by themselves; nothing done is redone
// (render, assemble and fetch_assets skip finished work and clear half-written files).
async function recoverAfterRestart(): Promise<void> {
  let ids: string[] = []
  try { ids = listProjects({ assistants: true }).map((p) => p.id) } catch { return }
  for (const id of ids) {
    try { await stopOrphanJobs(projectDir(id)) } catch { /* keep going */ }
  }
  let stopped = new Set<string>()
  try { stopped = await agent.stopOrphans(ids) } catch (e) { console.error('stopping orphans failed', e) }
  // 3.5: once, the projects from before channels go into a channel (nothing runs on them yet: this is the place)
  try {
    const m = channels.migrateToChannels()
    if (m?.failed.length) console.warn('not moved into the channel:', m.failed)
    if (m?.moved.length) unwatchAll()   // watchers of the old folders: the next snapshot watches the new ones
  } catch (e) { console.error('channel migration failed', e) }
  try { channels.relinkClips() } catch (e) { console.error('relinking clips failed', e) }
  try { channels.ensureProjectProfiles() } catch (e) { console.error('thumbnail profiles failed', e) }
  // the music library (one for the app): files copied into a channel's music/ by hand join it; projects get their
  // channel's sets; what an earlier run left unmeasured is measured
  try { musicLib.absorbChannelFolders(); musicLib.syncAllProjects(); musicLib.measureMissing() } catch (e) { console.error('music library', e) }
  try { ids = listProjects({ assistants: true }).map((p) => p.id) } catch { return }   // the channel assistants resume too
  let resumed: string[] = []
  try { resumed = await agent.resumeInterrupted(ids, stopped) } catch (e) { console.error('resume failed', e) }
  try { auto.afterRestart(ids, resumed) } catch (e) { console.error('auto after restart failed', e) }
  try { queue.afterRestart() } catch (e) { console.error('queue after restart failed', e) }
  for (const id of ids) {
    try { settleStages(id) } catch { /* project folder gone */ }
  }
}

/** A lock held by the app before any job of this run started belongs to a job of the previous
 * run that outlived it: stop it (and its workers) once its command line confirms it is ours. */
async function stopOrphanJobs(dir: string): Promise<void> {
  for (const info of Object.values(liveLocks(dir))) {
    const pid = Number(info.pid)
    if (info.owner !== 'app' || !(commandLine(pid) ?? '').includes(dir)) continue
    await killPids([pid, ...descendants(pid)], process.platform === 'win32' ? undefined : pid)
  }
}

// ------------------------------------------------------------------ quitting (H3)
// Nothing may outlive the app: the agent (and the Bash commands it runs) and every toolkit job
// are stopped with all their child processes. While something is running, the human confirms.
const shutdown = { started: false, done: false }

function busyList(): string[] {
  const name = (id: string) => { try { return readMeta(projectDir(id))?.name ?? id } catch { return id } }
  return [
    ...agent.busyAgents().map((id) => `• Agent đang làm việc: ${name(id)}`),
    ...runningJobs().map(({ projectId, job }) => `• ${job.label}${job.progress != null ? ` (${Math.round(job.progress * 100)}%)` : ''}: ${name(projectId)}`)
  ]
}

/** Quit (or, with `update`, restart into the downloaded update): the same stop of everything,
 * confirmed by the human while something runs. A normal quit also installs a downloaded update. */
function requestQuit(win?: BrowserWindow, update = false): void {
  if (shutdown.started) return
  if (update && !updateReady()) return
  const busy = busyList()
  if (busy.length) {
    const opts = {
      type: 'warning' as const, buttons: [update ? 'Dừng các việc này và cập nhật' : 'Thoát và dừng các việc này', 'Quay lại'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'VidCC Studio', message: 'Đang có việc chạy',
      detail: `${busy.join('\n')}\n\n${update ? 'Cập nhật' : 'Thoát'} sẽ dừng các việc này. Mở lại app: phần đã xong được giữ, agent tự làm tiếp lượt đang dở (render tiếp từ đoạn chưa xong).`
    }
    const choice = win && !win.isDestroyed() ? dialog.showMessageBoxSync(win, opts) : dialog.showMessageBoxSync(opts)
    if (choice !== 0) return
  }
  shutdown.started = true
  telegram.stop()
  slack.stop()
  stopCodexLogin()
  Promise.all([agent.stopAll(), cancelAllJobs()]).catch(() => undefined).finally(() => {
    unwatchAll()
    shutdown.done = true
    // the installer closes this app and starts the new version; if it cannot start, quit anyway
    // (the update is retried on the next quit)
    if (!update || !installAndRestart()) app.quit()
  })
}

app.on('before-quit', (e) => { if (!shutdown.done) { e.preventDefault(); requestQuit(BrowserWindow.getAllWindows()[0]) } })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
