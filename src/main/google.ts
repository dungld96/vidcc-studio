// Google Drive access owned by the app (the agent never sees tokens).
// OAuth 2.0 for desktop apps: loopback redirect + PKCE, refresh token stored
// encrypted with Electron safeStorage.
import { safeStorage, shell, app } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, unlinkSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DriveFile } from '@shared/types'
import { getSettings } from './settings'

const SCOPES = ['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/drive.file']
const tokenFile = () => join(app.getPath('userData'), 'google-token.bin')
let access: { token: string; exp: number } | null = null

export function parseFolderId(url: string): string | null {
  const m = url.match(/folders\/([\w-]{10,})/) || url.match(/[?&]id=([\w-]{10,})/) || url.match(/^([\w-]{20,})$/)
  return m ? m[1] : null
}

export function isConnected(): boolean {
  return existsSync(tokenFile())
}

function saveRefresh(rt: string) {
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(rt) : Buffer.from(rt, 'utf-8')
  writeFileSync(tokenFile(), data)
}

function loadRefresh(): string | null {
  if (!existsSync(tokenFile())) return null
  const buf = readFileSync(tokenFile())
  try {
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf-8')
  } catch {
    return null
  }
}

export function disconnect(): void {
  access = null
  if (existsSync(tokenFile())) unlinkSync(tokenFile())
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
export async function connect(): Promise<void> {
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
  saveRefresh(j.refresh_token)
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 }
}

async function token(): Promise<string> {
  if (access && access.exp > Date.now()) return access.token
  const rt = loadRefresh()
  if (!rt) throw new Error('Chưa kết nối Google Drive (Cài đặt → Kết nối Google Drive).')
  const j = await tokenRequest({ refresh_token: rt, grant_type: 'refresh_token' })
  access = { token: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 }
  return access.token
}

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`https://www.googleapis.com${path}`, {
    ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await token()}` }
  })
  if (!res.ok) throw new Error(`Drive API ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return res
}

export async function listFolder(folderId: string): Promise<DriveFile[]> {
  const out: DriveFile[] = []
  let pageToken = ''
  do {
    const q = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`, fields: 'nextPageToken, files(id,name,mimeType,size)',
      pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {})
    })
    const j = (await (await api(`/drive/v3/files?${q}`)).json()) as { files: DriveFile[]; nextPageToken?: string }
    out.push(...j.files)
    pageToken = j.nextPageToken || ''
  } while (pageToken)
  return out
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
export async function downloadFile(f: DriveFile, destDir: string, onProgress?: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
  let path = `/drive/v3/files/${f.id}?alt=media&supportsAllDrives=true`
  let name = f.name
  const exp = EXPORTS[f.mimeType]
  if (exp) {
    path = `/drive/v3/files/${f.id}/export?mimeType=${encodeURIComponent(exp[0])}`
    if (!name.endsWith(exp[1])) name += exp[1]
  } else if (f.mimeType.startsWith('application/vnd.google-apps')) {
    throw new Error(`Không tải được loại Google ${f.mimeType}`)
  }
  const res = await api(path, { signal })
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

/** Resumable upload in 16 MiB chunks; returns the new file's id and link. */
export async function uploadFile(file: string, name: string, parentId: string | null,
  onProgress?: (frac: number) => void): Promise<{ id: string; webViewLink?: string }> {
  const size = statSync(file).size
  const mime = file.endsWith('.mp4') ? 'video/mp4' : file.endsWith('.jpg') ? 'image/jpeg' : file.endsWith('.txt') || file.endsWith('.md') ? 'text/plain' : 'application/octet-stream'
  const init = await api('/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': mime, 'x-upload-content-length': String(size) },
    body: JSON.stringify({ name, ...(parentId ? { parents: [parentId] } : {}) })
  })
  const loc = init.headers.get('location')
  if (!loc) throw new Error('Drive không trả URL upload')
  const CHUNK = 16 * 1024 * 1024
  let off = 0
  while (off < size) {
    const end = Math.min(off + CHUNK, size)
    const chunk = await new Promise<Buffer>((resolve, reject) => {
      const parts: Buffer[] = []
      createReadStream(file, { start: off, end: end - 1 }).on('data', (d) => parts.push(d as Buffer)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject)
    })
    let res: Response | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        res = await fetch(loc, {
          method: 'PUT',
          headers: { authorization: `Bearer ${await token()}`, 'content-length': String(chunk.length), 'content-range': `bytes ${off}-${end - 1}/${size}` },
          body: new Uint8Array(chunk)
        })
        if (res.status < 500) break
      } catch {
        /* network blip: retry */
      }
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
    }
    if (!res) throw new Error('Upload thất bại')
    if (res.status === 308) {
      const range = res.headers.get('range')
      off = range ? Number(range.split('-')[1]) + 1 : end
    } else if (res.ok) {
      onProgress?.(1)
      return (await res.json()) as { id: string; webViewLink?: string }
    } else {
      throw new Error(`Upload lỗi ${res.status}: ${(await res.text()).slice(0, 200)}`)
    }
    onProgress?.(off / size)
  }
  throw new Error('Upload kết thúc không có phản hồi')
}
