// Telegram transport for the remote control (3.6, remote.ts holds the commands and notes). It runs in the main
// process like the Google sign-in, so the agent never sees its token (kept encrypted in settings.json, which the
// deny rules and guard.py already fence off). It long-polls Telegram (getUpdates with a 50 s wait): no port to
// open, about one request a minute while nothing happens. It listens to exactly one Telegram account, paired with
// a one-time code shown in Settings; everyone else is ignored without an answer. <userData>/telegram.json keeps
// the pairing, the update offset and the bot's id.
import { app, net } from 'electron'
import { randomInt } from 'node:crypto'
import { join } from 'node:path'
import type { BotStatus } from '@shared/types'
import { push } from './bus'
import { readJson, writeJson } from './projects'
import * as remote from './remote'
import type { Buttons } from './remote'
import { getSettings } from './settings'

// VIDCC_TELEGRAM_API: a stand-in server for testing (like VIDCC_UPDATE_URL)
const API = process.env.VIDCC_TELEGRAM_API || 'https://api.telegram.org'
const POLL_S = 50                                   // how long Telegram holds a getUpdates open
const CALL_MS = 20_000                              // any other call
const BACKOFF_S = [2, 5, 10, 30, 60, 120, 300]      // between tries while Telegram cannot be reached
const CONFLICTS_BEFORE_STOP = 4                     // 409 in a row: another copy polls with this token
const PAIR_MS = 5 * 60_000
const PAIR_TRIES = 5                                // wrong codes before the pairing is cancelled
const OUTBOX_MAX = 20
const TEXT_MAX = 3800                               // Telegram's limit is 4096

// ------------------------------------------------------------------ stored state
interface Stored {
  chat: { id: number; name: string } | null
  offset: number
  /** the bot (Telegram's id, from getMe) the pairing belongs to: another bot means pairing again */
  botId?: number
}
const file = () => join(app.getPath('userData'), 'telegram.json')
let stored: Stored | null = null
function st(): Stored {
  if (!stored) {
    const s = readJson<Partial<Stored>>(file(), {})
    stored = { chat: s.chat && typeof s.chat.id === 'number' ? s.chat : null, offset: Number(s.offset) || 0, botId: typeof s.botId === 'number' ? s.botId : undefined }
  }
  return stored
}
function saveStored(): void {
  try { writeJson(file(), st()) } catch (e) { console.warn('telegram: saving telegram.json failed', e) }
}

// ------------------------------------------------------------------ status
let status: BotStatus = { state: 'off', paired: null }
let pairing: { code: string; until: number; tries: number } | null = null

function publish(patch: Partial<BotStatus>): void {
  status = { ...status, ...patch }
  push({ kind: 'bot', via: 'telegram', status: getStatus() })
}

export function getStatus(): BotStatus {
  if (pairing && Date.now() > pairing.until) pairing = null
  const chat = st().chat
  return { ...status, paired: chat ? { name: chat.name } : null, pairing: pairing ? { code: pairing.code, until: pairing.until } : undefined }
}

// ------------------------------------------------------------------ calling Telegram
class TgError extends Error {
  constructor(readonly code: number, message: string, readonly retryAfter?: number) { super(message) }
}

let token = ''                                       // the token the running loop uses ('' = not running)
let gen = 0                                          // bumped by every stop: an older loop sees it and ends
const live = new Set<AbortController>()
const sleepers = new Set<() => void>()

/** Never let the token reach a log or the UI (it is part of every URL). */
const clean = (t: string) => (token ? t.split(token).join('***') : t)

async function call<T>(method: string, body: Record<string, unknown>, ms = CALL_MS): Promise<T> {
  if (!token) throw new TgError(0, 'bot chưa chạy')
  const ac = new AbortController()
  live.add(ac)
  const timer = setTimeout(() => ac.abort(), ms)
  try {
    // Chromium's network stack, not Node's fetch: it follows Windows' proxy settings (and a VPN's), as the browser does
    const res = await net.fetch(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal
    })
    const j = await res.json().catch(() => null) as { ok?: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } } | null
    if (!j?.ok) throw new TgError(j?.error_code ?? res.status, clean(j?.description ?? `HTTP ${res.status}`), j?.parameters?.retry_after)
    return j.result as T
  } catch (e) {
    if (e instanceof TgError) throw e
    const cause = (e as { cause?: { code?: string; message?: string } }).cause
    throw new TgError(0, clean(ac.signal.aborted ? 'hết thời gian chờ' : cause?.code || cause?.message || (e as Error).message))
  } finally {
    clearTimeout(timer)
    live.delete(ac)
  }
}

/** Wait, but wake at once when the bot is stopped. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); sleepers.delete(done); resolve() }
    const t = setTimeout(done, ms)
    sleepers.add(done)
  })
}

// ------------------------------------------------------------------ start / stop
/** Apply Settings (called at start and after every settings save): restarts only when something changed. */
export function reconfigure(): void {
  const s = getSettings()
  const want = s.telegramEnabled ? s.telegramBotToken.trim() : ''
  if (want && want === token) return   // already running with it
  stop()
  if (!s.telegramEnabled) return publish({ state: 'off', reason: undefined, bot: undefined })
  if (!want) return publish({ state: 'no-token', reason: undefined, bot: undefined })
  token = want
  publish({ state: 'starting', reason: undefined, bot: undefined })
  void loop(gen)
}

/** Stop polling (switch off, a new token, quitting). Pending calls are aborted. */
export function stop(): void {
  gen++
  token = ''
  pairing = null
  for (const ac of live) ac.abort()
  for (const wake of [...sleepers]) wake()
}

interface Update {
  update_id: number
  message?: Message
  callback_query?: { id: string; from: { id: number }; message?: Message; data?: string }
}
interface Message {
  message_id: number
  chat: { id: number; type: string }
  from?: { id: number; first_name?: string; last_name?: string; username?: string }
  text?: string
}

async function loop(my: number): Promise<void> {
  let fails = 0
  let conflicts = 0
  while (my === gen) {
    try {
      if (!status.bot) {
        const me = await call<{ id: number; username?: string }>('getMe', {})
        if (my !== gen) return
        if (st().botId !== me.id) {
          // another bot (not just a new token of the same one): its chat with the human is another one,
          // and its update ids start over. A mistyped token never gets here (401), so it keeps the pairing.
          stored = { chat: null, offset: 0, botId: me.id }
          saveStored()
          pairing = null
          remote.reset(bot)
          outbox.length = 0
        }
        // Telegram answered with this token: running (the first getUpdates may take its whole 50 s)
        publish({ bot: me.username ?? '', state: 'running', reason: undefined })
        void flushOutbox()
      }
      const ups = await call<Update[]>('getUpdates', { offset: st().offset, timeout: POLL_S, allowed_updates: ['message', 'callback_query'] }, (POLL_S + 15) * 1000)
      if (my !== gen) return
      if (status.state !== 'running') { publish({ state: 'running', reason: undefined }); void flushOutbox() }
      fails = 0
      conflicts = 0
      for (const u of ups) {
        if (my !== gen) return
        // the offset moves on before the update is acted on: a crash mid-way never runs a command twice
        st().offset = u.update_id + 1
        saveStored()
        try { await handle(u) } catch (e) { console.warn('telegram: handling an update failed', clean(String(e))) }
      }
    } catch (e) {
      if (my !== gen) return
      const err = e instanceof TgError ? e : new TgError(0, String(e))
      if (err.code === 401 || err.code === 404) {
        token = ''
        return publish({ state: 'stopped', reason: 'Token không đúng hoặc bot đã bị xoá. Kiểm tra lại token từ @BotFather rồi lưu cài đặt.' })
      }
      if (err.code === 409) {
        if (++conflicts >= CONFLICTS_BEFORE_STOP) {
          token = ''
          return publish({ state: 'stopped', reason: 'Bot đang được dùng ở nơi khác (một app khác dùng cùng token, hoặc bot có webhook). Tắt nơi đó rồi tắt / bật lại nút gạt.' })
        }
        await sleep(15_000)
        continue
      }
      if (err.code === 429) { await sleep(((err.retryAfter ?? 30) + 1) * 1000); continue }
      const wait = BACKOFF_S[Math.min(fails, BACKOFF_S.length - 1)]
      fails++
      if (status.state !== 'retrying') console.warn('telegram: cannot reach Telegram, retrying', err.message)
      const blocked = /TIMED_OUT|TIMEOUT|CONNECTION_(REFUSED|RESET|CLOSED)|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|hết thời gian/i.test(err.message)
      publish({ state: 'retrying', reason: `Không kết nối được Telegram (${err.message}). Thử lại sau ${wait} giây.` +
        (blocked && fails >= 2 ? ' Nếu trình duyệt trên máy này cũng không mở được https://api.telegram.org thì mạng đang chặn Telegram: bật VPN (hoặc proxy trong cài đặt Windows) rồi chờ bot tự kết nối lại.' : '') })
      await sleep(wait * 1000)
    }
  }
}

// ------------------------------------------------------------------ sending
const keyboard = (b?: Buttons) => (b ? { inline_keyboard: b.map((row) => row.map((x) => ({ text: x.text, callback_data: x.data }))) } : undefined)
const cut = (t: string, n = TEXT_MAX) => remote.cut(t, n)

async function send(chatId: number, text: string, buttons?: Buttons): Promise<void> {
  await call('sendMessage', { chat_id: chatId, text: cut(text), reply_markup: keyboard(buttons), link_preview_options: { is_disabled: true } })
}

/** Notes for the paired account. Kept (a few) while Telegram cannot be reached, sent when it can. */
const outbox: { text: string; buttons?: Buttons }[] = []
function notify(text: string, buttons?: Buttons): void {
  const s = getSettings()
  if (!s.telegramEnabled || !st().chat) return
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
      const chat = st().chat
      if (!chat) { outbox.length = 0; break }
      try { await send(chat.id, outbox[0].text, outbox[0].buttons); outbox.shift() } catch (e) {
        if (e instanceof TgError && e.code !== 0 && e.code !== 429) { console.warn('telegram: a note was not sent', e.message); outbox.shift() }   // refused: do not retry it
        else break   // no connection: the loop's next success flushes again
      }
    }
  } finally {
    flushing = false
  }
}

// ------------------------------------------------------------------ pairing
/** "Ghép nối" in Settings: a one-time code, valid 5 minutes, sent to the bot as /start <code>. */
export function startPairing(): BotStatus {
  if (status.state !== 'running') throw new Error('Bot chưa chạy: bật nút gạt, dán token và lưu cài đặt trước.')
  pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), until: Date.now() + PAIR_MS, tries: 0 }
  publish({})
  setTimeout(() => publish({}), PAIR_MS + 1000)   // the UI drops the code once it expired
  return getStatus()
}

export function unpair(): BotStatus {
  st().chat = null
  saveStored()
  pairing = null
  remote.reset(bot)
  outbox.length = 0
  publish({})
  return getStatus()
}

/** "Gửi thử" in Settings. */
export async function sendTest(): Promise<void> {
  const chat = st().chat
  if (!chat) throw new Error('Chưa ghép nối tài khoản Telegram nào.')
  if (status.state !== 'running') throw new Error('Bot chưa kết nối được Telegram.')
  await send(chat.id, '✓ Tin nhắn thử từ VidCC Studio. Bot đang chạy trên máy tính của bạn.')
}

function displayName(f: NonNullable<Message['from']>): string {
  return [f.first_name, f.last_name].filter(Boolean).join(' ') || (f.username ? `@${f.username}` : String(f.id))
}

// ------------------------------------------------------------------ handling messages
async function handle(u: Update): Promise<void> {
  if (u.callback_query) return onButton(u.callback_query)
  const m = u.message
  if (!m?.from || m.chat.type !== 'private' || typeof m.text !== 'string') return
  const text = m.text.trim()
  const chat = st().chat
  if (!chat || chat.id !== m.chat.id || m.from.id !== m.chat.id) {
    // nobody is answered but the one who sends the code shown in Settings, while it is valid
    const code = /^\/start(?:@\w+)?\s+(\d{6})$/.exec(text)?.[1]
    if (!code || chat || !pairing || Date.now() > pairing.until) return
    if (code !== pairing.code) {
      if (++pairing.tries >= PAIR_TRIES) { pairing = null; publish({}) }
      return
    }
    pairing = null
    st().chat = { id: m.chat.id, name: displayName(m.from) }
    saveStored()
    publish({})
    await send(m.chat.id, `✓ Đã ghép nối với VidCC Studio. Từ giờ bot chỉ nghe tài khoản này.\n\n${remote.help(bot)}`)
    void flushOutbox()
    return
  }
  return remote.onText(bot, text)
}

async function onButton(q: NonNullable<Update['callback_query']>): Promise<void> {
  const chat = st().chat
  if (!chat || q.from.id !== chat.id) return   // not ours: no answer at all
  await call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined)
  // a pressed keyboard goes away, so an old message cannot be pressed again
  if (q.message) await call('editMessageReplyMarkup', { chat_id: chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => undefined)
  return remote.onButton(bot, q.data ?? '')
}

// ------------------------------------------------------------------ as remote.ts sees it
const bot: remote.Bot = {
  via: 'telegram', p: '/', wizard: null, stopAsk: null,
  send: async (text: string, buttons?: Buttons) => {
    const chat = st().chat
    if (!chat) throw new Error('Chưa ghép nối tài khoản Telegram nào.')
    await send(chat.id, text, buttons)
  },
  notify: (text: string, buttons?: Buttons) => notify(text, buttons)
}
remote.register(bot)

