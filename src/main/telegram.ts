// Telegram bot (3.6): a small remote control for when the human is away from the PC. It does few things
// on purpose: create ONE fully autonomous project from a Google Drive link and start it, show what runs,
// stop the autonomous run, and send a note when a run starts, waits for the plan's limit or ends.
// No queue, no guided projects, no approvals, no chat with the agent, no uploads (those stay on the PC).
//
// The bot runs in the main process like the Google sign-in, so the agent never sees its token (kept
// encrypted in settings.json, which the deny rules and guard.py already fence off). It long-polls Telegram
// (getUpdates with a 50 s wait): no port to open, about one request a minute while nothing happens.
// It listens to exactly one Telegram account, paired with a one-time code shown in Settings; everyone
// else is ignored without an answer. <userData>/telegram.json keeps the pairing and the update offset.
import { app, net } from 'electron'
import { randomBytes, randomInt } from 'node:crypto'
import { join } from 'node:path'
import { autoRunning, STAGES } from '@shared/types'
import type { AutoRun, ChannelSummary, NewProjectInput, ProjectState, ProjectSummary, TelegramStatus } from '@shared/types'
import * as agent from './agent'
import * as auto from './auto'
import { push } from './bus'
import * as channels from './channels'
import { gitBashProblem, toolkitReady } from './env'
import * as google from './google'
import { runningJobs } from './jobs'
import { listProjects, projectDir, readJson, readMeta, writeJson } from './projects'
import * as queue from './queue'
import { getSettings } from './settings'
import { getLimits, videoMinutes } from './usage'

// VIDCC_TELEGRAM_API: a stand-in server for testing (like VIDCC_UPDATE_URL)
const API = process.env.VIDCC_TELEGRAM_API || 'https://api.telegram.org'
const POLL_S = 50                                   // how long Telegram holds a getUpdates open
const CALL_MS = 20_000                              // any other call
const BACKOFF_S = [2, 5, 10, 30, 60, 120, 300]      // between tries while Telegram cannot be reached
const CONFLICTS_BEFORE_STOP = 4                     // 409 in a row: another copy polls with this token
const PAIR_MS = 5 * 60_000
const PAIR_TRIES = 5                                // wrong codes before the pairing is cancelled
const WIZARD_MS = 10 * 60_000                       // a /moi left alone this long is dropped
const OUTBOX_MAX = 20
const TEXT_MAX = 3800                               // Telegram's limit is 4096

/** What index.ts lends the bot (creating a project lives there, with the UI's). */
export interface Deps {
  createProject: (input: NewProjectInput) => Promise<string>
  /** a project's inputs are being copied / downloaded right now */
  importing: () => string[]
}
let deps: Deps | null = null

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
let status: TelegramStatus = { state: 'off', paired: null }
let pairing: { code: string; until: number; tries: number } | null = null

function publish(patch: Partial<TelegramStatus>): void {
  status = { ...status, ...patch }
  push({ kind: 'telegram', telegram: getStatus() })
}

export function getStatus(): TelegramStatus {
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
          wizard = null
          stopAsk = null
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
type Buttons = { text: string; data: string }[][]
const keyboard = (b?: Buttons) => (b ? { inline_keyboard: b.map((row) => row.map((x) => ({ text: x.text, callback_data: x.data }))) } : undefined)
const cut = (t: string, n = TEXT_MAX) => (t.length > n ? t.slice(0, n - 1) + '…' : t)

async function send(chatId: number, text: string, buttons?: Buttons): Promise<void> {
  await call('sendMessage', { chat_id: chatId, text: cut(text), reply_markup: keyboard(buttons), link_preview_options: { is_disabled: true } })
}

/** Notes for the paired account. Kept (a few) while Telegram cannot be reached, sent when it can. */
const outbox: string[] = []
function notify(text: string): void {
  const s = getSettings()
  if (!s.telegramEnabled || !st().chat) return
  outbox.push(text)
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
      try { await send(chat.id, outbox[0]); outbox.shift() } catch (e) {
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
export function startPairing(): TelegramStatus {
  if (status.state !== 'running') throw new Error('Bot chưa chạy: bật nút gạt, dán token và lưu cài đặt trước.')
  pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), until: Date.now() + PAIR_MS, tries: 0 }
  publish({})
  setTimeout(() => publish({}), PAIR_MS + 1000)   // the UI drops the code once it expired
  return getStatus()
}

export function unpair(): TelegramStatus {
  st().chat = null
  saveStored()
  pairing = null
  wizard = null
  stopAsk = null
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

const HELP = [
  'Các lệnh:',
  '/moi: tạo một dự án Tự động hoàn toàn từ link Google Drive và chạy ngay',
  '/trangthai: dự án đang chạy, công đoạn, hạn mức gói Claude',
  '/dung: dừng dự án đang chạy tự động (chuyển sang thủ công)',
  '/huy: huỷ /moi đang làm dở',
  '',
  'Bot chỉ tạo dự án Tự động, mỗi lần một dự án. Duyệt, sửa và tải lên Drive làm trên máy tính.'
].join('\n')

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
    await send(m.chat.id, `✓ Đã ghép nối với VidCC Studio. Từ giờ bot chỉ nghe tài khoản này.\n\n${HELP}`)
    void flushOutbox()
    return
  }
  const cmd = /^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(text)?.[1]?.toLowerCase()
  if (cmd === 'start' || cmd === 'help' || cmd === 'trogiup') return send(chat.id, HELP)
  if (cmd === 'moi') return startWizard(chat.id)
  if (cmd === 'trangthai') return send(chat.id, statusText())
  if (cmd === 'dung') return askStop(chat.id)
  if (cmd === 'huy') {
    const had = !!wizard
    wizard = null
    return send(chat.id, had ? 'Đã huỷ tạo dự án.' : 'Không có gì đang làm dở.')
  }
  if (cmd) return send(chat.id, `Không có lệnh /${cmd}.\n\n${HELP}`)
  if (wizard) return wizardText(chat.id, text)
  return send(chat.id, HELP)
}

async function onButton(q: NonNullable<Update['callback_query']>): Promise<void> {
  const chat = st().chat
  if (!chat || q.from.id !== chat.id) return   // not ours: no answer at all
  await call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined)
  // a pressed keyboard goes away, so an old message cannot be pressed again
  if (q.message) await call('editMessageReplyMarkup', { chat_id: chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => undefined)
  const [kind, nonce, ...rest] = (q.data ?? '').split(':')
  if (kind === 'w') return wizardButton(chat.id, nonce, rest)
  if (kind === 's') return stopButton(chat.id, nonce, rest[0])
}

// ------------------------------------------------------------------ what is running
const AGENT_VI: Record<string, string> = {
  stopped: 'đã tắt', starting: 'đang khởi động', working: 'đang làm việc', idle: 'chờ lượt tiếp', error: 'gặp lỗi', limited: 'chờ hạn mức gói Claude'
}

/** Why a new project cannot start now, or null. Anything working counts, on any channel: the plan's limits
 * and the PC are shared, so the bot never starts a second thing. */
export function busyReason(projects: ProjectSummary[] = listProjects({ assistants: true })): string | null {
  for (const p of projects) {
    const name = p.kind === 'channel-assistant' ? 'trợ lý kênh' : `“${p.name}”`
    if (autoRunning(p)) return `Dự án ${name} đang chạy tự động.`
    if (p.agent === 'working' || p.agent === 'starting') return `Agent của ${name} đang làm việc.`
    if (p.agent === 'limited') return `Agent của ${name} đang chờ hạn mức gói Claude để làm tiếp.`
  }
  const q = queue.getQueue()
  if (q.running || q.items.some((i) => i.status === 'running')) return 'Hàng đợi sản xuất đang chạy.'
  const imp = deps?.importing() ?? []
  if (imp.length) {
    const p = projects.find((x) => x.id === imp[0])
    return `Đang nhập đầu vào cho ${p ? `“${p.name}”` : 'một dự án'}.`
  }
  const job = runningJobs()[0]
  if (job) {
    const p = projects.find((x) => x.id === job.projectId)
    return `Đang chạy tác vụ “${job.job.label}”${p ? ` của “${p.name}”` : ''}.`
  }
  return null
}

function machineProblem(): string | null {
  if (!toolkitReady()) return 'Máy chưa cài bộ công cụ Python (Cài đặt → Cài bộ công cụ trên máy tính).'
  return gitBashProblem()
}

const hhmm = (t: number) => {
  const d = new Date(t)
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? time : `${time} ngày ${d.toLocaleDateString('vi-VN')}`
}
const span = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 60 ? `${m} phút` : `${Math.floor(m / 60)} giờ ${m % 60} phút`
}

function stageLine(p: ProjectSummary): string {
  const stages = (p.state as ProjectState).stages
  const now = STAGES.find((s) => stages[s]?.status === 'running') ?? STAGES.find((s) => stages[s]?.status === 'interrupted')
  const done = STAGES.filter((s) => stages[s]?.status === 'done').length
  if (!now) return `Công đoạn: ${done}/${STAGES.length} xong`
  const pr = stages[now]?.progress
  return `Công đoạn: ${auto.STAGE_VI[now] ?? now}${pr != null ? ` (${Math.round(pr * 100)}%)` : ''} · ${done}/${STAGES.length} xong`
}

function limitsLines(): string[] {
  const l = getLimits()
  if (!l?.windows.length) return []
  const name: Record<string, string> = { five_hour: 'Hạn mức 5 giờ', seven_day: 'Hạn mức tuần', seven_day_opus: 'Hạn mức tuần (Opus)', seven_day_sonnet: 'Hạn mức tuần (Sonnet)' }
  return l.windows.map((w) => `${name[w.type] ?? w.type}: ${Math.round(w.utilization * 100)}%${w.resetsAt ? ` (đặt lại ${hhmm(w.resetsAt)})` : ''}`)
}

function statusText(): string {
  const projects = listProjects({ assistants: true })
  const lines: string[] = []
  const runs = projects.filter((p) => autoRunning(p))
  for (const p of runs) {
    lines.push(`▶️ ${p.name}${p.channel ? ` · kênh ${p.channel.name}` : ''}`)
    lines.push(stageLine(p))
    const wait = agent.limitWaitOf(p.id)
    lines.push(`Agent: ${AGENT_VI[p.agent] ?? p.agent}${wait ? `, tự chạy tiếp lúc ${hhmm(wait.until)}` : ''}`)
    if (p.autoRun) lines.push(`Đã chạy: ${span(Date.now() - p.autoRun.startedAt)}`)
    lines.push('')
  }
  if (!runs.length) {
    const why = busyReason(projects)
    lines.push(why ? `Không có dự án tự động nào chạy, nhưng: ${why}` : 'Đang rảnh: không có dự án nào chạy. Gõ /moi để tạo dự án.', '')
  }
  const lim = limitsLines()
  if (lim.length) lines.push(...lim)
  return lines.join('\n').trim()
}

// ------------------------------------------------------------------ /dung
let stopAsk: { nonce: string; ids: string[]; at: number } | null = null

async function askStop(chatId: number): Promise<void> {
  const runs = listProjects().filter((p) => autoRunning(p))
  if (!runs.length) return send(chatId, 'Không có dự án nào đang chạy tự động.')
  stopAsk = { nonce: randomBytes(4).toString('hex'), ids: runs.map((p) => p.id), at: Date.now() }
  const buttons: Buttons = runs.map((p, i) => [{ text: `⏹ Dừng “${cut(p.name, 40)}”`, data: `s:${stopAsk!.nonce}:${i}` }])
  buttons.push([{ text: 'Không dừng', data: `s:${stopAsk.nonce}:no` }])
  await send(chatId, 'Dừng chế độ tự động và chuyển dự án sang thủ công? Agent sẽ dừng; phần đã làm được giữ, bạn làm tiếp trên máy tính.', buttons)
}

async function stopButton(chatId: number, nonce: string, which: string): Promise<void> {
  const ask = stopAsk
  if (!ask || ask.nonce !== nonce || Date.now() - ask.at > WIZARD_MS) return send(chatId, 'Nút này đã hết hạn. Gõ /dung lại.')
  stopAsk = null
  if (which === 'no') return send(chatId, 'Không dừng gì cả.')
  const id = ask.ids[Number(which)]
  if (!id || !auto.isAutoRunning(id)) return send(chatId, 'Dự án này không còn chạy tự động.')
  await auto.handover(id)   // the run-end note follows (onRunEnd: handed_over)
}

// ------------------------------------------------------------------ /moi
interface Wizard {
  nonce: string
  at: number
  step: 'channel' | 'link' | 'name' | 'brief' | 'confirm'
  channels: { id: string; name: string }[]
  channelId?: string
  url?: string
  folderName?: string
  name?: string
  brief?: string
}
let wizard: Wizard | null = null

const activeChannels = (): ChannelSummary[] => channels.listChannels().filter((c) => c.status !== 'draft')

function expired(): boolean {
  if (wizard && Date.now() - wizard.at > WIZARD_MS) { wizard = null; return true }
  return false
}

/** Refused while anything runs or the PC cannot run a project; a refusal ends the wizard. */
function refusal(): string | null {
  const why = busyReason()
  if (why) return `Chưa tạo được dự án mới: ${why} Chờ xong hoặc /dung, rồi gõ /moi lại.`
  const machine = machineProblem()
  return machine ? `Máy tính chưa sẵn sàng chạy dự án: ${machine}` : null
}

async function startWizard(chatId: number): Promise<void> {
  const no = refusal()
  if (no) { wizard = null; return send(chatId, no) }
  const list = activeChannels()
  if (!list.length) return send(chatId, 'Chưa có kênh nào đã kích hoạt. Tạo và kích hoạt kênh trên máy tính trước.')
  wizard = { nonce: randomBytes(4).toString('hex'), at: Date.now(), step: 'channel', channels: list.map((c) => ({ id: c.id, name: c.name })) }
  if (list.length === 1) return chooseChannel(chatId, 0)
  await send(chatId, 'Tạo dự án Tự động hoàn toàn (gõ /huy để huỷ).\n\nBước 1: chọn kênh.',
    list.map((c, i) => [{ text: cut(c.name, 50), data: `w:${wizard!.nonce}:ch:${i}` }]))
}

async function chooseChannel(chatId: number, i: number): Promise<void> {
  const w = wizard!
  const c = w.channels[i]
  if (!c) return send(chatId, 'Không tìm thấy kênh này. Gõ /moi lại.')
  w.channelId = c.id
  w.step = 'link'
  await send(chatId, `Kênh: ${c.name}\n\nDán link thư mục Google Drive chứa kịch bản, audio thuyết minh và phụ đề .srt.`)
}

async function wizardButton(chatId: number, nonce: string, rest: string[]): Promise<void> {
  if (expired() || !wizard || wizard.nonce !== nonce) return send(chatId, 'Nút này đã hết hạn. Gõ /moi để bắt đầu lại.')
  const w = wizard
  w.at = Date.now()
  const [what, arg] = rest
  if (what === 'cancel') { wizard = null; return send(chatId, 'Đã huỷ tạo dự án.') }
  if (what === 'ch' && w.step === 'channel') return chooseChannel(chatId, Number(arg))
  if (what === 'nf' && w.step === 'name') return setName(chatId, w.folderName || 'Dự án mới')
  if (what === 'bd' && w.step === 'brief') return setBrief(chatId, null)
  if (what === 'go' && w.step === 'confirm') return create(chatId)
  await send(chatId, 'Nút này không còn dùng được ở bước này.')
}

async function wizardText(chatId: number, text: string): Promise<void> {
  if (expired()) return send(chatId, 'Phiên tạo dự án đã hết hạn (10 phút không có thao tác). Gõ /moi để bắt đầu lại.')
  const w = wizard!
  w.at = Date.now()
  if (w.step === 'link') return setLink(chatId, text)
  if (w.step === 'name') return setName(chatId, text)
  if (w.step === 'brief') return setBrief(chatId, text)
  await send(chatId, 'Bấm một nút ở tin nhắn trên, hoặc /huy để huỷ.')
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_r, rej) => setTimeout(() => rej(new Error('Google Drive không trả lời')), ms))])

async function setLink(chatId: number, text: string): Promise<void> {
  const w = wizard!
  const folderId = google.parseFolderId(text)
  if (!folderId) return send(chatId, 'Đây không phải link thư mục Google Drive. Dán lại link dạng https://drive.google.com/drive/folders/…')
  if (!getSettings().googleClientId) { wizard = null; return send(chatId, 'App chưa cấu hình Google Drive (Cài đặt → Google Drive trên máy tính). Đã huỷ.') }
  const account = google.accountFor(w.channelId)
  if (!google.isConnected(account)) { wizard = null; return send(chatId, 'Kênh này chưa kết nối Google Drive (trên máy tính: Cài đặt → Google Drive, hoặc ⚙ Kênh). Đã huỷ.') }
  await send(chatId, 'Đang kiểm tra thư mục…')
  let name = ''
  let files: { name: string; mimeType: string }[] = []
  try {
    name = await withTimeout(google.folderName(folderId, account), 30_000)
    files = await withTimeout(google.listFolder(folderId, account), 30_000)
  } catch (e) {
    return send(chatId, `Không mở được thư mục: ${cut((e as Error).message, 300)}\nKiểm tra link và quyền xem của tài khoản Google mà app dùng, rồi dán lại link.`)
  }
  if (wizard !== w) return   // cancelled meanwhile
  const names = files.filter((f) => f.mimeType !== 'application/vnd.google-apps.folder').map((f) => f.name)
  const miss: string[] = []
  if (!names.some((n) => /\.(mp3|wav|m4a|aac|flac)$/i.test(n))) miss.push('audio thuyết minh (.mp3/.wav/.m4a)')
  if (!names.some((n) => /\.srt$/i.test(n))) miss.push('phụ đề .srt')
  if (miss.length) return send(chatId, `Thư mục “${name}” thiếu ${miss.join(' và ')}. Bổ sung rồi dán lại link (hoặc /huy).`)
  w.url = text.trim()
  w.folderName = name
  w.step = 'name'
  await send(chatId, `✓ Thư mục “${name}” (${names.length} file).\n\nBước tiếp: gõ tên dự án, hoặc bấm nút.`,
    [[{ text: `Theo tên thư mục: ${cut(name, 40)}`, data: `w:${w.nonce}:nf` }]])
}

async function setName(chatId: number, text: string): Promise<void> {
  const w = wizard!
  const name = text.replace(/\s+/g, ' ').trim().slice(0, 120)
  if (!name) return send(chatId, 'Tên trống. Gõ tên dự án.')
  w.name = name
  w.step = 'brief'
  const def = channels.getChannel(w.channelId!).defaults.brief.trim()
  await send(chatId, `Tên: ${name}\n\nBước tiếp: gõ mô tả yêu cầu, hoặc dùng mô tả mặc định của kênh:\n\n${def ? cut(def, 1500) : '(kênh không có mô tả mặc định)'}`,
    [[{ text: 'Dùng mặc định của kênh', data: `w:${w.nonce}:bd` }]])
}

async function setBrief(chatId: number, text: string | null): Promise<void> {
  const w = wizard!
  const ch = channels.getChannel(w.channelId!)
  w.brief = text === null ? ch.defaults.brief : text
  w.step = 'confirm'
  await send(chatId, [
    'Kiểm tra lại rồi bấm Tạo & chạy:',
    '',
    `Kênh: ${ch.name}`,
    `Đầu vào: thư mục Drive “${w.folderName}”`,
    `Tên: ${w.name}`,
    `Mô tả: ${w.brief.trim() ? cut(w.brief.trim(), 800) : '(không có)'}`,
    'Cách làm: Tự động hoàn toàn',
    'Bàn giao: file trong output/ trên máy tính; tải lên Drive bấm trên máy tính.'
  ].join('\n'), [[{ text: '▶️ Tạo & chạy', data: `w:${w.nonce}:go` }, { text: 'Huỷ', data: `w:${w.nonce}:cancel` }]])
}

async function create(chatId: number): Promise<void> {
  const w = wizard!
  wizard = null   // one press only
  const no = refusal()
  if (no) return send(chatId, no)
  const ch = channels.getChannel(w.channelId!)
  if (ch.status === 'draft') return send(chatId, `Kênh “${ch.name}” không còn kích hoạt. Đã huỷ.`)
  const clip = (id: string | null) => { const c = channels.getClip(id); return c && !c.missing ? c.id : null }
  try {
    await deps!.createProject({
      name: w.name!, brief: w.brief ?? '', source: { kind: 'drive', url: w.url! }, deliverToSourceFolder: true,
      deliverToChannelFolder: !!ch.driveFolder, light: !!ch.defaults.light,
      intro: clip(ch.defaultIntro), outro: clip(ch.defaultOutro), autoStart: true, mode: 'auto', channelId: ch.id
    })
  } catch (e) {
    return send(chatId, `Không tạo được dự án: ${cut((e as Error).message, 500)}`)
  }
  await send(chatId, `✓ Đã tạo “${w.name}”. App đang tải đầu vào từ Drive; xong sẽ tự chạy. Bot báo khi bắt đầu và khi kết thúc. Gõ /trangthai để xem.`)
}

// ------------------------------------------------------------------ notes about autonomous runs
function metaOf(id: string) {
  try { return readMeta(projectDir(id)) } catch { return null }
}
const nameOf = (id: string) => metaOf(id)?.name ?? id

const OUTCOME_VI: Record<NonNullable<AutoRun['outcome']>, string> = {
  delivered: 'đã bàn giao', failed: 'thất bại', stalled: 'không tiến triển', blocked: 'chưa chạy được', handed_over: 'đã chuyển sang thủ công'
}

function runStarted(id: string, blocked?: string): void {
  const m = metaOf(id)
  if (blocked) return notify(`❌ Chưa chạy được “${nameOf(id)}”: ${blocked}\nSửa trên máy tính rồi bấm “Thử lại”.`)
  notify(`▶️ Bắt đầu chạy tự động: “${nameOf(id)}”${m?.channel ? ` (kênh ${m.channel.name})` : ''}.`)
}

function runEnded(id: string, outcome: NonNullable<AutoRun['outcome']>, reason?: string): void {
  const m = metaOf(id)
  const took = m?.autoRun?.endedAt && m.autoRun.startedAt ? span(m.autoRun.endedAt - m.autoRun.startedAt) : null
  const name = nameOf(id)
  if (outcome === 'delivered') {
    let min: number | null = null
    try { min = videoMinutes(projectDir(id)) } catch { /* folder gone */ }
    return notify(`✅ Đã bàn giao “${name}”${min ? `: video ${Math.round(min)} phút` : ''}${took ? `, làm trong ${took}` : ''}.\nMở app trên máy tính để xem và tải lên Drive.`)
  }
  if (outcome === 'handed_over') return notify(`⏹ Đã dừng “${name}” và chuyển sang thủ công. Làm tiếp trên máy tính.`)
  notify(`❌ “${name}” không hoàn thành (${OUTCOME_VI[outcome]})${reason ? `: ${reason}` : ''}.\nDự án đã về chế độ có duyệt; xem trên máy tính.`)
}

function limitHit(id: string, until: number): void {
  if (!auto.isAutoRunning(id)) return
  notify(`⏳ Hết hạn mức gói Claude. “${nameOf(id)}” tự chạy tiếp lúc ${hhmm(until)}.`)
}

/** An autonomous project's inputs could not be imported (index.ts): it never started, so say why. */
export function importFailed(id: string, message: string): void {
  const m = metaOf(id)
  if (m?.mode !== 'auto' || queue.inQueue(id)) return
  notify(`❌ Không nhập được đầu vào cho “${m.name}”: ${message}\nSửa trên máy tính (tab Đầu vào → Nhập lại từ nguồn).`)
}

/** Once, at app start: hooks first (so no note is missed), polling after the restart recovery. */
export function init(d: Deps): void {
  deps = d
  auto.onRunStart(runStarted)
  auto.onRunEnd(runEnded)
  agent.onLimitHit(limitHit)
}
