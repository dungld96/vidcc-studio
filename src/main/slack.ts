// Slack transport for the remote control (3.6, remote.ts holds the commands and notes). Socket Mode: the app
// asks apps.connections.open (app-level token xapp-…, connections:write) for a WebSocket URL and keeps that socket
// open; Slack sends the direct messages and button presses down it, and every envelope is acknowledged at once
// (within 3 s, or Slack sends it again). Slack drops the socket every few hours (disconnect: refresh_requested,
// sometimes a warning first): the app opens a new one. Messages go out with chat.postMessage (bot token xoxb-…).
// No port to open, no public URL. Like the Telegram bot it runs in the main process (the agent never sees the
// tokens, kept encrypted in settings.json) and listens to exactly one person, in a direct message, paired with a
// one-time code; anyone else in the workspace is ignored. <userData>/slack.json keeps the pairing.
import { app, net, powerMonitor } from 'electron'
import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import type { BotStatus } from '@shared/types'
import { push } from './bus'
import { readJson, writeJson } from './projects'
import * as remote from './remote'
import type { Buttons } from './remote'
import { getSettings } from './settings'

// VIDCC_SLACK_API: a stand-in server for testing (like VIDCC_TELEGRAM_API)
const API = process.env.VIDCC_SLACK_API || 'https://slack.com/api'
const CALL_MS = 20_000
const BACKOFF_S = [2, 5, 10, 30, 60, 120, 300]      // between tries while Slack cannot be reached
const HELLO_MS = 30_000                             // a socket that does not say hello by then is dropped
const PAIR_MS = 5 * 60_000
const PAIR_TRIES = 5
const OUTBOX_MAX = 20
const SEEN_MAX = 300                                // event ids remembered, so a redelivery runs nothing twice
const SECTION_MAX = 2900                            // a section's text is at most 3000 characters

/** The app manifest the human pastes at api.slack.com/apps → Create New App → From a manifest. */
export const MANIFEST = {
  display_information: { name: 'VidCC Studio', description: 'Điều khiển VidCC Studio trên máy tính từ xa' },
  features: {
    app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    bot_user: { display_name: 'VidCC Studio', always_online: true }
  },
  oauth_config: { scopes: { bot: ['chat:write', 'im:history', 'users:read'] } },
  settings: {
    event_subscriptions: { bot_events: ['message.im'] },
    interactivity: { is_enabled: true },
    org_deploy_enabled: false,
    socket_mode_enabled: true,
    token_rotation_enabled: false
  }
}

// ------------------------------------------------------------------ stored state
interface Stored {
  /** the one person the bot listens to, and the direct message with them (where notes go) */
  user: { id: string; name: string; dm: string } | null
  /** the workspace and bot user the pairing belongs to: another app or workspace means pairing again */
  team?: string
  botUser?: string
}
const file = () => join(app.getPath('userData'), 'slack.json')
let stored: Stored | null = null
function st(): Stored {
  if (!stored) {
    const s = readJson<Partial<Stored>>(file(), {})
    const u = s.user
    stored = { user: u && typeof u.id === 'string' && typeof u.dm === 'string' ? u : null, team: s.team, botUser: s.botUser }
  }
  return stored
}
function saveStored(): void {
  try { writeJson(file(), st()) } catch (e) { console.warn('slack: saving slack.json failed', e) }
}

// ------------------------------------------------------------------ status
let status: BotStatus = { state: 'off', paired: null }
let pairing: { code: string; until: number; tries: number } | null = null

function publish(patch: Partial<BotStatus>): void {
  status = { ...status, ...patch }
  push({ kind: 'bot', via: 'slack', status: getStatus() })
}

export function getStatus(): BotStatus {
  if (pairing && Date.now() > pairing.until) pairing = null
  const u = st().user
  return { ...status, paired: u ? { name: u.name } : null, pairing: pairing ? { code: pairing.code, until: pairing.until } : undefined }
}

// ------------------------------------------------------------------ calling Slack
class SlackError extends Error {
  constructor(readonly code: string, message: string, readonly method = '', readonly retryAfter?: number) { super(message) }
}

let botToken = ''
let appToken = ''
let gen = 0
let fails = 0
const live = new Set<AbortController>()
const sleepers = new Set<() => void>()
/** closes the open socket, if any (stop, waking from sleep) */
let dropSocket: ((why: 'refresh' | 'closed') => void) | null = null

const clean = (t: string) => [botToken, appToken].filter(Boolean).reduce((s, k) => s.split(k).join('***'), t)

/** A Web API call, form-encoded (every method takes that; objects such as blocks go as JSON strings). */
async function call<T>(method: string, args: Record<string, unknown>, kind: 'bot' | 'app' = 'bot'): Promise<T> {
  const tok = kind === 'app' ? appToken : botToken
  if (!tok) throw new SlackError('not_running', 'bot chưa chạy', method)
  const ac = new AbortController()
  live.add(ac)
  const timer = setTimeout(() => ac.abort(), CALL_MS)
  try {
    const body = new URLSearchParams()
    for (const [k, v] of Object.entries(args)) if (v !== undefined) body.set(k, typeof v === 'string' ? v : JSON.stringify(v))
    // Chromium's network stack: it follows Windows' proxy settings (and a VPN's), as the browser does
    const res = await net.fetch(`${API}/${method}`, {
      method: 'POST', signal: ac.signal, body: body.toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8', authorization: `Bearer ${tok}` }
    })
    if (res.status === 429) throw new SlackError('ratelimited', 'Slack giới hạn tần suất', method, Number(res.headers.get('retry-after')) || 30)
    const j = await res.json().catch(() => null) as ({ ok?: boolean; error?: string } & T) | null
    if (!j?.ok) throw new SlackError(j?.error ?? `http_${res.status}`, clean(j?.error ?? `HTTP ${res.status}`), method)
    return j
  } catch (e) {
    if (e instanceof SlackError) throw e
    throw new SlackError('network', clean(ac.signal.aborted ? 'hết thời gian chờ' : (e as Error).message), method)
  } finally {
    clearTimeout(timer)
    live.delete(ac)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); sleepers.delete(done); resolve() }
    const t = setTimeout(done, ms)
    sleepers.add(done)
  })
}

// ------------------------------------------------------------------ start / stop
let watching = false
/** Apply Settings (at start and after every settings save): restarts only when something changed. */
export function reconfigure(): void {
  if (!watching) {
    watching = true
    // a socket can die silently while the PC sleeps: open a fresh one on waking
    powerMonitor.on('resume', () => dropSocket?.('refresh'))
  }
  const s = getSettings()
  const b = s.slackEnabled ? s.slackBotToken.trim() : ''
  const a = s.slackEnabled ? s.slackAppToken.trim() : ''
  if (b && a && b === botToken && a === appToken) return   // already running with them
  stop()
  if (!s.slackEnabled) return publish({ state: 'off', reason: undefined, bot: undefined })
  if (!b || !a) return publish({ state: 'no-token', reason: 'Cần cả Bot token (xoxb-…) và App-level token (xapp-…).', bot: undefined })
  botToken = b
  appToken = a
  fails = 0
  publish({ state: 'starting', reason: undefined, bot: undefined })
  void loop(gen)
}

export function stop(): void {
  gen++
  botToken = ''
  appToken = ''
  pairing = null
  for (const ac of live) ac.abort()
  for (const wake of [...sleepers]) wake()
  dropSocket?.('closed')
}

/** Why a token was refused, in the words of the Settings page; null when it is not a token problem. */
function tokenProblem(e: SlackError): string | null {
  const auth = ['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'no_permission', 'not_allowed_token_type'].includes(e.code)
  if (e.method === 'apps.connections.open' && auth) {
    return 'App-level token (xapp-…) không đúng hoặc không có quyền connections:write. Tạo lại ở Basic Information → App-Level Tokens, dán vào rồi lưu cài đặt.'
  }
  if (auth) return 'Bot token (xoxb-…) không đúng, hoặc app đã bị gỡ khỏi workspace. Lấy lại ở OAuth & Permissions → Bot User OAuth Token, dán vào rồi lưu cài đặt.'
  if (e.code === 'missing_scope') return 'App Slack thiếu quyền. Tạo app lại từ manifest trong Cài đặt (nút Copy manifest), cài vào workspace rồi dán token mới.'
  return null
}

async function loop(my: number): Promise<void> {
  while (my === gen) {
    try {
      if (!status.bot) {
        const me = await call<{ team_id: string; user_id: string; user?: string; team?: string }>('auth.test', {})
        if (my !== gen) return
        const s = st()
        if (s.team !== me.team_id || s.botUser !== me.user_id) {
          // another app or workspace: the person and the direct message are others
          stored = { user: null, team: me.team_id, botUser: me.user_id }
          saveStored()
          pairing = null
          remote.reset(bot)
          outbox.length = 0
        }
        publish({ bot: `${me.user ?? 'bot'}${me.team ? ` · ${me.team}` : ''}` })
      }
      const { url } = await call<{ url: string }>('apps.connections.open', {}, 'app')
      if (my !== gen) return
      const why = await runSocket(url)
      if (my !== gen) return
      if (why === 'disabled') {
        botToken = appToken = ''
        return publish({ state: 'stopped', reason: 'Socket Mode đang tắt trong cài đặt app Slack. Bật lại (Settings → Socket Mode) rồi tắt / bật nút gạt.' })
      }
      if (why === 'refresh') continue   // a new socket right away
      throw new SlackError('network', 'mất kết nối với Slack')
    } catch (e) {
      if (my !== gen) return
      const err = e instanceof SlackError ? e : new SlackError('network', String(e))
      const bad = tokenProblem(err)
      if (bad) { botToken = appToken = ''; return publish({ state: 'stopped', reason: bad }) }
      if (err.code === 'ratelimited') { await sleep(((err.retryAfter ?? 30) + 1) * 1000); continue }
      const wait = BACKOFF_S[Math.min(fails, BACKOFF_S.length - 1)]
      fails++
      if (status.state !== 'retrying') console.warn('slack: cannot reach Slack, retrying', err.code, err.message)
      publish({ state: 'retrying', reason: `Không kết nối được Slack (${err.message}). Thử lại sau ${wait} giây.` +
        (fails >= 3 ? ' Kiểm tra trình duyệt trên máy này mở được https://slack.com không.' : '') })
      await sleep(wait * 1000)
    }
  }
}

/** One socket, until it closes: 'refresh' (Slack asked, or the PC woke up), 'disabled' (Socket Mode switched off), 'closed'. */
function runSocket(url: string): Promise<'refresh' | 'closed' | 'disabled'> {
  return new Promise((resolve) => {
    let done = false
    const sock = new WebSocket(url)
    const finish = (why: 'refresh' | 'closed' | 'disabled') => {
      if (done) return
      done = true
      clearTimeout(helloTimer)
      if (dropSocket === finish) dropSocket = null
      try { sock.close() } catch { /* already closed */ }
      resolve(why)
    }
    const helloTimer = setTimeout(() => finish('closed'), HELLO_MS)
    dropSocket = finish
    sock.onmessage = (ev) => {
      let m: { type?: string; envelope_id?: string; reason?: string; payload?: unknown }
      try { m = JSON.parse(String(ev.data)) } catch { return }
      if (m.envelope_id) { try { sock.send(JSON.stringify({ envelope_id: m.envelope_id })) } catch { /* closing */ } }   // acknowledge first
      if (m.type === 'hello') {
        clearTimeout(helloTimer)
        fails = 0
        if (status.state !== 'running') { publish({ state: 'running', reason: undefined }); void flushOutbox() }
      } else if (m.type === 'disconnect') {
        finish(m.reason === 'link_disabled' ? 'disabled' : 'refresh')   // "warning" too: reconnect before it drops
      } else if (m.type === 'events_api') {
        onEvent(m.payload as EventPayload).catch((e) => console.warn('slack: handling an event failed', clean(String(e))))
      } else if (m.type === 'interactive') {
        onInteractive(m.payload as InteractivePayload).catch((e) => console.warn('slack: handling a button failed', clean(String(e))))
      }
    }
    sock.onclose = () => finish('closed')
    sock.onerror = () => finish('closed')
  })
}

// ------------------------------------------------------------------ receiving
interface EventPayload {
  event_id?: string
  event?: { type?: string; channel_type?: string; subtype?: string; bot_id?: string; user?: string; text?: string; channel?: string }
}
interface InteractivePayload {
  type?: string
  user?: { id?: string }
  actions?: { value?: string; action_ts?: string }[]
  container?: { channel_id?: string; message_ts?: string }
  message?: { ts?: string; text?: string; blocks?: { type?: string }[] }
}

const seen = new Set<string>()
function firstTime(id: string | undefined): boolean {
  if (!id) return true
  if (seen.has(id)) return false
  seen.add(id)
  if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string)
  return true
}

/** Slack's markup back to what was typed: <https://…|label> → the URL, &amp; &lt; &gt; → & < >. */
const plain = (t: string) => t.replace(/<((?:https?|mailto):[^>|]+)(?:\|[^>]*)?>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

async function userName(id: string): Promise<string> {
  try {
    const r = await call<{ user?: { name?: string; real_name?: string; profile?: { display_name?: string; real_name?: string } } }>('users.info', { user: id })
    const u = r.user
    return u?.profile?.display_name || u?.real_name || u?.profile?.real_name || u?.name || id
  } catch {
    return id
  }
}

async function onEvent(p: EventPayload): Promise<void> {
  const ev = p?.event
  // only what a person types in the direct message with the bot (not its own messages, edits or joins)
  if (!ev || ev.type !== 'message' || ev.channel_type !== 'im' || ev.subtype || ev.bot_id || !ev.user || !ev.channel || typeof ev.text !== 'string') return
  if (!firstTime(p.event_id)) return
  const text = plain(ev.text).trim()
  const s = st()
  if (!s.user || s.user.id !== ev.user) {
    // nobody is answered but the one who sends the code shown in Settings, while it is valid
    const code = /^gh[eé]p\s*n[oốô]i\s+(\d{6})$/i.exec(text)?.[1]
    if (!code || s.user || !pairing || Date.now() > pairing.until) return
    if (code !== pairing.code) {
      if (++pairing.tries >= PAIR_TRIES) { pairing = null; publish({}) }
      return
    }
    pairing = null
    s.user = { id: ev.user, name: await userName(ev.user), dm: ev.channel }
    saveStored()
    publish({})
    await send(ev.channel, `✓ Đã ghép nối với VidCC Studio. Từ giờ bot chỉ nghe tài khoản này.\n\n${remote.help(bot)}`)
    void flushOutbox()
    return
  }
  if (s.user.dm !== ev.channel) { s.user.dm = ev.channel; saveStored() }
  return remote.onText(bot, text)
}

async function onInteractive(p: InteractivePayload): Promise<void> {
  if (p?.type !== 'block_actions') return
  const u = st().user
  if (!u || p.user?.id !== u.id) return   // not ours
  const a = p.actions?.[0]
  if (!a?.value || !firstTime(`a:${a.action_ts}:${a.value}`)) return
  // a pressed message loses its buttons, so it cannot be pressed again
  const channel = p.container?.channel_id
  const ts = p.container?.message_ts ?? p.message?.ts
  if (channel && ts && p.message?.blocks) {
    await call('chat.update', { channel, ts, text: p.message.text ?? '', blocks: p.message.blocks.filter((b) => b.type !== 'actions') }).catch(() => undefined)
  }
  return remote.onButton(bot, a.value)
}

// ------------------------------------------------------------------ sending
function blocks(text: string, buttons?: Buttons): unknown[] {
  const out: unknown[] = []
  for (let i = 0; i < text.length; i += SECTION_MAX) {
    out.push({ type: 'section', text: { type: 'plain_text', text: text.slice(i, i + SECTION_MAX), emoji: true } })
  }
  const flat = (buttons ?? []).flat().slice(0, 25)
  if (flat.length) {
    out.push({
      type: 'actions',
      elements: flat.map((b, i) => ({ type: 'button', action_id: `b${i}`, value: b.data, text: { type: 'plain_text', text: remote.cut(b.text, 75), emoji: true } }))
    })
  }
  return out
}

async function send(channel: string, text: string, buttons?: Buttons): Promise<void> {
  const t = text.trim() || '…'
  // plain-text blocks: nothing the bot says is read as Slack markup; `text` is the notification's preview
  await call('chat.postMessage', { channel, text: remote.cut(t, 3000), blocks: blocks(t, buttons), unfurl_links: false, unfurl_media: false })
}

const outbox: { text: string; buttons?: Buttons }[] = []
function notify(text: string, buttons?: Buttons): void {
  if (!getSettings().slackEnabled || !st().user) return
  outbox.push({ text, buttons })
  while (outbox.length > OUTBOX_MAX) outbox.shift()
  if (status.state === 'running') void flushOutbox()
}
let flushing = false
async function flushOutbox(): Promise<void> {
  if (flushing) return
  flushing = true
  try {
    while (outbox.length && status.state === 'running') {
      const u = st().user
      if (!u) { outbox.length = 0; break }
      try { await send(u.dm, outbox[0].text, outbox[0].buttons); outbox.shift() } catch (e) {
        const code = e instanceof SlackError ? e.code : 'network'
        if (code !== 'network' && code !== 'ratelimited') { console.warn('slack: a note was not sent', code); outbox.shift() }   // refused: do not retry it
        else break   // no connection: the next hello flushes again
      }
    }
  } finally {
    flushing = false
  }
}

// ------------------------------------------------------------------ pairing
/** "Ghép nối" in Settings: a one-time code, valid 5 minutes, sent to the bot in a direct message as `ghepnoi <code>`. */
export function startPairing(): BotStatus {
  if (status.state !== 'running') throw new Error('Bot chưa chạy: bật nút gạt, dán 2 token và lưu cài đặt trước.')
  pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), until: Date.now() + PAIR_MS, tries: 0 }
  publish({})
  setTimeout(() => publish({}), PAIR_MS + 1000)
  return getStatus()
}

export function unpair(): BotStatus {
  st().user = null
  saveStored()
  pairing = null
  remote.reset(bot)
  outbox.length = 0
  publish({})
  return getStatus()
}

export async function sendTest(): Promise<void> {
  const u = st().user
  if (!u) throw new Error('Chưa ghép nối tài khoản Slack nào.')
  if (status.state !== 'running') throw new Error('Bot chưa kết nối được Slack.')
  await send(u.dm, '✓ Tin nhắn thử từ VidCC Studio. Bot đang chạy trên máy tính của bạn.')
}

// ------------------------------------------------------------------ as remote.ts sees it
const bot: remote.Bot = {
  via: 'slack', p: '', wizard: null, stopAsk: null,
  send: async (text: string, buttons?: Buttons) => {
    const u = st().user
    if (!u) throw new Error('Chưa ghép nối tài khoản Slack nào.')
    await send(u.dm, text, buttons)
  },
  notify: (text: string, buttons?: Buttons) => notify(text, buttons)
}
remote.register(bot)
