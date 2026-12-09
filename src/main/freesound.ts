// Freesound for sound effects (1.9): a proxy on 127.0.0.1 that adds the human's API key to two read-only calls (a text
// search and one sound's details). toolkit/sfxlib.py finds it through VIDCC_FREESOUND_PROXY (toolEnv); the key itself
// never leaves the main process, so neither the agent nor the toolkit can read it (CLAUDE.md: the agent never sees
// credentials). The previews it links to need no key. VIDCC_FREESOUND_API overrides the API (testing).
import { createServer, type Server } from 'node:http'
import { randomBytes } from 'node:crypto'
import { net } from 'electron'
import { setFreesoundProxy } from './env'
import { getSettings } from './settings'

const API = () => (process.env.VIDCC_FREESOUND_API || 'https://freesound.org/apiv2').replace(/\/+$/, '')
const ALLOWED = [/^search\/text\/$/, /^sounds\/\d+\/$/]
let server: Server | null = null

export function startFreesoundProxy(): void {
  if (server) return
  const nonce = randomBytes(12).toString('hex')   // only the toolkit runs the app started know the path
  server = createServer(async (req, res) => {
    const send = (code: number, detail: string) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ detail })) }
    try {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      const prefix = `/${nonce}/`
      if (req.method !== 'GET' || !u.pathname.startsWith(prefix)) return send(404, 'not found')
      const rest = u.pathname.slice(prefix.length)
      if (!ALLOWED.some((r) => r.test(rest))) return send(403, 'only search/text/ and sounds/<id>/')
      const s = getSettings()
      if (!s.freesoundEnabled || !s.freesoundApiKey.trim()) return send(403, 'Freesound is off in the app (Cài đặt → Freesound)')
      const r = await net.fetch(`${API()}/${rest}${u.search}`, { headers: { authorization: `Token ${s.freesoundApiKey.trim()}`, accept: 'application/json' } })
      const body = Buffer.from(await r.arrayBuffer())
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
      res.end(body)
    } catch (e) {
      send(502, `Freesound: ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  server.listen(0, '127.0.0.1', () => {
    const addr = server!.address()
    if (addr && typeof addr === 'object') setFreesoundProxy(`http://127.0.0.1:${addr.port}/${nonce}`)
  })
  server.on('error', (e) => console.error('freesound proxy', e))
}
