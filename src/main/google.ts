// Google Drive access owned by the app (the agent never sees tokens).
// OAuth 2.0 for desktop apps: loopback redirect + PKCE, refresh token stored
// encrypted with Electron safeStorage.
// Accounts (3.5): the shared one (<userData>/google-token.bin) and, for a channel that signed in with its own,
// <userData>/channels/<channelId>/google-token.bin. The OAuth client is the app's. A channel without its own
// account uses the shared one (`accountFor`). Both live under userData: the agent's deny rules and guard cover it,
// and the error bundle never reads a token file.
import { safeStorage, shell, app } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { open } from 'node:fs/promises'
import type { DriveFile } from '@shared/types'
import { getSettings } from './settings'

const SCOPES = ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file']
/** null: the shared account; a channel id: that channel's own. */
export type Account = string | null
const tokenFile = (account: Account = null) =>
  account ? join(app.getPath('userData'), 'channels', account, 'google-token.bin') : join(app.getPath('userData'), 'google-token.bin')
const access = new Map<string, { token: string; exp: number }>()
const key = (account: Account) => account ?? ''

export function parseFolderId(url: string): string | null {
  const m = url.match(/folders\/([\w-]{10,})/) || url.match(/[?&]id=([\w-]{10,})/) || url.match(/^([\w-]{20,})$/)
  return m ? m[1] : null
}

export function isConnected(account: Account = null): boolean {
  return existsSync(tokenFile(account))
}

/** The account a channel's work goes through: its own if it signed in, else the shared one. */
export function accountFor(channelId: string | null | undefined): Account {
  return channelId && isConnected(channelId) ? channelId : null
}

function saveRefresh(rt: string, account: Account) {
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(rt) : Buffer.from(rt, 'utf-8')
  mkdirSync(dirname(tokenFile(account)), { recursive: true })
  writeFileSync(tokenFile(account), data)
}

function loadRefresh(account: Account): string | null {
  if (!existsSync(tokenFile(account))) return null
  const buf = readFileSync(tokenFile(account))
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf-8')
  } catch {
    return null
  }
}

export function disconnect(account: Account = null): void {
  access.delete(key(account))
  if (existsSync(tokenFile(account))) unlinkSync(tokenFile(account))
}

async function tokenRequest(body: Record<string, string>) {
  const s = getSettings()
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: s.googleClientId, client_secret: s.googleClientSecret, ...body })
  })
  const j = (await res.json()) as Record<string, any>
  if (!res.ok) throw new Error(`Google OAuth: ${j.error_description || j.error || res.status}`)
  return j
}

/** Opens the browser for consent; resolves once the loopback redirect arrives. */
export async function connect(account: Account = null): Promise<void> {
  const s = getSettings()
  if (!s.googleClientId) throw new Error('Chưa nhập Google OAuth Client ID trong Cài đặt.')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(12).toString('hex')
  const code = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const server = createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1')
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code')
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(ok ? '<h2>VidCC Studio đã kết nối Google Drive. Bạn có thể đóng tab này.</h2>' : '<h2>Kết nối thất bại.</h2>')
      server.close()
      if (ok) resolve({ code: u.searchParams.get('code')!, redirect })
      else reject(new Error(u.searchParams.get('error') || 'OAuth bị huỷ'))
    })
    let redirect = ''
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      redirect = `http://127.0.0.1:${port}/callback`
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: s.googleClientId, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '),
        code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state
      })
      shell.openExternal(url)
    })
    setTimeout(() => { server.close(); reject(new Error('Hết thời gian chờ đăng nhập Google')) }, 5 * 60 * 1000)
  })
  const j = await tokenRequest({ code: code.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: code.redirect })
  if (!j.refresh_token) throw new Error('Google không trả refresh token; hãy thử lại.')
  saveRefresh(j.refresh_token, account)
  access.set(key(account), { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 })
}

async function token(account: Account): Promise<string> {
  const a = access.get(key(account))
  if (a && a.exp > Date.now()) return a.token
  const rt = loadRefresh(account)
  if (!rt) throw new Error(account ? 'Tài khoản Google của kênh đã bị ngắt (⚙ Kênh → Google Drive của kênh).' : 'Chưa kết nối Google Drive (Cài đặt → Kết nối Google Drive).')
  const j = await tokenRequest({ refresh_token: rt, grant_type: 'refresh_token' })
  access.set(key(account), { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 })
  return j.access_token as string
}

async function api(path: string, init: RequestInit = {}, account: Account = null) {
  const res = await fetch(`https://www.googleapis.com${path}`, {
    ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await token(account)}` }
  })
  if (!res.ok) throw new Error(`Drive API ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res
}

export async function listFolder(folderId: string, account: Account = null): Promise<DriveFile[]> {
  const out: DriveFile[] = []
  let pageToken = ''
  do {
    const q = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`, fields: 'nextPageToken, files(id,name,mimeType,size)',
      pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {})
    })
    const j = (await (await api(`/drive/v3/files?${q}`, {}, account)).json()) as { files: DriveFile[]; nextPageToken?: string }
    out.push(...j.files)
    pageToken = j.nextPageToken || ''
  } while (pageToken)
  return out
}

/** A Drive folder's name (a queued project is named after its input folder). */
export async function folderName(folderId: string, account: Account = null): Promise<string> {
  const q = new URLSearchParams({ fields: 'name', supportsAllDrives: 'true' })
  return ((await (await api(`/drive/v3/files/${encodeURIComponent(folderId)}?${q}`, {}, account)).json()) as { name: string }).name
}

/** Where a Drive file lands in input/ (Google Docs/Sheets get their export extension). */
export function driveDest(f: DriveFile, destDir: string): string {
  const exp = EXPORTS[f.mimeType]
  const name = exp && !f.name.endsWith(exp[1]) ? f.name + exp[1] : f.name
  return join(destDir, name.replace(/[\\/:*?"<>|]/g, '_'))
}

const EXPORTS: Record<string, [string, string]> = {
  'application/vnd.google-apps.document': ['text/plain', '.txt'],
  'application/vnd.google-apps.spreadsheet': ['text/csv', '.csv']
}

/** Download into `<dest>.part`, renamed when complete; aborting removes the partial file. */
export async function downloadFile(f: DriveFile, destDir: string, onProgress?: (bytes: number) => void, signal?: AbortSignal,
  account: Account = null): Promise<string> {
  let path = `/drive/v3/files/${f.id}?alt=media&supportsAllDrives=true`
  let name = f.name
  const exp = EXPORTS[f.mimeType]
  if (exp) {
    path = `/drive/v3/files/${f.id}/export?mimeType=${encodeURIComponent(exp[0])}`
    if (!name.endsWith(exp[1])) name += exp[1]
  } else if (f.mimeType.startsWith('application/vnd.google-apps')) {
    throw new Error(`Không tải được loại Google ${f.mimeType}`)
  }
  const res = await api(path, { signal }, account)
  const dest = driveDest(f, destDir)
  const part = `${dest}.part`
  let n = 0
  const body = Readable.fromWeb(res.body as any)
  body.on('data', (c: Buffer) => { n += c.length; onProgress?.(n) })
  try {
    await pipeline(body, createWriteStream(part), { signal })
    renameSync(part, dest)
  } catch (e) {
    rmSync(part, { force: true })
    throw e
  }
  return dest
}

/** Delete a file the app created (an upload that turned out wrong). */
export async function deleteFile(fileId: string, account: Account = null): Promise<void> {
  await api(`/drive/v3/files/${fileId}?supportsAllDrives=true`, { method: 'DELETE' }, account)
}

const UPLOAD_PATIENCE_MS = 10 * 60 * 1000   // without any progress, then the upload fails

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
    const stop = () => { clearTimeout(t); reject(signal!.reason) }
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/** Bytes Drive holds from a 308 answer: no Range header means none (M10). */
function persisted(res: Response): number {
  const m = /bytes=0-(\d+)/.exec(res.headers.get('range') || '')
  return m ? Number(m[1]) + 1 : 0
}

/**
 * Resumable upload in 16 MiB chunks (M10); returns the new file's id and link.
 * - After a network error, a 5xx or a 429 it waits (2 s, doubling to 60 s), asks Drive how far it
 *   got (a status query: empty PUT with `Content-Range: bytes *` + size) and goes on from there; it gives up only after
 *   UPLOAD_PATIENCE_MS without progress.
 * - The MD5 of the bytes read is compared with Drive's md5Checksum at the end: a file that does
 *   not match is deleted from Drive and the upload fails. Read from one open handle; the caller
 *   passes a snapshot (hard link) so a re-assembled output cannot mix into the upload.
 */
export async function uploadFile(file: string, name: string, parentId: string | null,
  onProgress?: (frac: number) => void, signal?: AbortSignal, account: Account = null): Promise<{ id: string; webViewLink?: string }> {
  const fd = await open(file, 'r')
  try {
    const size = (await fd.stat()).size
    const mime = file.endsWith('.mp4') ? 'video/mp4' : file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.txt') || file.endsWith('.md') ? 'text/plain' : 'application/octet-stream'
    const init = await api('/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink,md5Checksum,size', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(size) },
      body: JSON.stringify({ name, ...(parentId ? { parents: [parentId] } : {}) })
    }, account)
    const loc = init.headers.get('location')
    if (!loc) throw new Error('Drive không trả URL upload')
    const CHUNK = 16 * 1024 * 1024
    const md5 = createHash('md5')
    let hashed = 0                         // every byte hashed once, in order, as it is first read
    let off = 0
    let query = false                      // after a failure: ask where Drive is before sending
    let wait = 2000
    let lastProgress = Date.now()
    let authRetry = false
    for (;;) {
      signal?.throwIfAborted()
      let res: Response | null = null
      let failure = ''
      try {
        if (query) {
          res = await fetch(loc, { method: 'PUT', signal, headers: { authorization: `Bearer ${await token(account)}`, 'content-length': '0', 'content-range': `bytes */${size}` } })
        } else {
          const end = Math.min(off + CHUNK, size)
          const chunk = Buffer.alloc(end - off)
          const { bytesRead } = await fd.read(chunk, 0, chunk.length, off)
          if (bytesRead !== chunk.length) throw new Error('File ngắn lại trong lúc tải lên')
          if (off <= hashed && end > hashed) { md5.update(chunk.subarray(hashed - off)); hashed = end }
          res = await fetch(loc, {
            method: 'PUT', signal,
            headers: { authorization: `Bearer ${await token(account)}`, 'content-length': String(chunk.length), 'content-range': size ? `bytes ${off}-${end - 1}/${size}` : 'bytes */0' },
            body: new Uint8Array(chunk)
          })
        }
      } catch (e) {
        if (signal?.aborted) throw e
        if ((e as Error).message === 'File ngắn lại trong lúc tải lên') throw e
        failure = 'mất kết nối'
      }
      if (res) {
        if (res.status === 308) {
          const got = persisted(res)
          if (got > off) { lastProgress = Date.now(); wait = 2000 }
          off = got
          query = false
          onProgress?.(size ? off / size : 1)
          continue
        }
        if (res.ok) {
          const r = (await res.json()) as { id: string; webViewLink?: string; md5Checksum?: string; size?: string }
          if (hashed < size) {             // Drive finished from a status query: hash what is left
            const rest = Buffer.alloc(1024 * 1024)
            for (let p = hashed; p < size;) {
              const { bytesRead } = await fd.read(rest, 0, Math.min(rest.length, size - p), p)
              md5.update(rest.subarray(0, bytesRead)); p += bytesRead
            }
          }
          const local = md5.digest('hex')
          if ((r.size && Number(r.size) !== size) || (r.md5Checksum && r.md5Checksum !== local)) {
            await deleteFile(r.id, account).catch(() => {})
            throw new Error('File trên Drive không khớp với file gốc (MD5); đã xoá bản hỏng trên Drive. Hãy tải lại.')
          }
          onProgress?.(1)
          return { id: r.id, webViewLink: r.webViewLink }
        }
        if (res.status === 401 && !authRetry) { access.delete(key(account)); authRetry = true; continue }
        if (res.status === 404 || res.status === 410) throw new Error('Phiên tải lên của Drive đã hết hạn; hãy tải lại.')
        if (res.status < 500 && res.status !== 429) throw new Error(`Upload lỗi ${res.status}: ${(await res.text()).slice(0, 200)}`)
        failure = `Drive trả ${res.status}`
      }
      authRetry = false
      if (Date.now() - lastProgress > UPLOAD_PATIENCE_MS) {
        throw new Error(`Tải lên dừng: ${failure} quá ${UPLOAD_PATIENCE_MS / 60000} phút. Drive đã nhận ${Math.round(100 * off / (size || 1))}%; hãy tải lại khi mạng ổn.`)
      }
      await sleep(wait, signal)
      wait = Math.min(wait * 2, 60_000)
      query = true
    }
  } finally {
    await fd.close()
  }
}
