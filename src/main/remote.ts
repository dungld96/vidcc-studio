// Remote control (3.6): what the chat bots do, whatever carries them (Telegram: telegram.ts, Slack: slack.ts).
// It does few things on purpose: create ONE fully autonomous project from a Google Drive link and start it,
// show what runs, stop the autonomous run, start a stopped one again, and send a note when a run starts, waits for the plan's limit or
// ends. The delivery note carries a "Tải lên Drive" button when the project has a Drive destination and its channel's
// Google account is connected: the upload starts only when the paired person presses it (a human click, as on the PC).
// No queue, no guided projects, no approvals, no chat with the agent, no other uploads (those stay on the PC).
// A transport handles its own connection, pairing (one person) and buttons, and hands this module the paired
// person's texts and button presses; every note goes to every transport that is on and paired.
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { autoRunning, STAGES } from '@shared/types'
import type { AgentKind, AutoRun, ChannelSummary, NewProjectInput, ProjectState, ProjectSummary } from '@shared/types'
import * as agent from './agent'
import * as auto from './auto'
import * as channels from './channels'
import { toolkitReady } from './env'
import { agentKindOf, agentProblem, newProjectAgent, planOf } from './backend'
import * as google from './google'
import { runningJobs } from './jobs'
import { channelIdOfDir, listProjects, projectDir, readJson, readMeta, writeJson } from './projects'
import * as queue from './queue'
import { getSettings } from './settings'
import { getLimits, readUsage, totalTokens, videoMinutes } from './usage'
import { checkForUpdate, onUpdateReady, updateReady, updateState } from './updater'

const WIZARD_MS = 10 * 60_000                       // a "moi" left alone this long is dropped; old buttons expire too
const TEXT_MAX = 2900                               // fits a Telegram message (4096) and a Slack text block (3000)

/** What index.ts lends the bots (creating a project lives there, with the UI's). */
export interface Deps {
  createProject: (input: NewProjectInput) => Promise<string>
  /** a project's inputs are being copied / downloaded right now */
  importing: () => string[]
  /** quit, install the downloaded update and start again, the way "Khởi động lại để cập nhật" does; false (nothing
   * happens) when something runs or no update is ready, since nobody is at the PC to answer the quit confirmation */
  restartToUpdate: () => boolean
  /** upload output files (relative paths) to the project's Drive destination, as the Delivery tab's button does */
  upload: (id: string, files: string[]) => Promise<string[]>
}
let deps: Deps | null = null

/** Rows of buttons; `data` comes back to onButton when pressed. */
export type Buttons = { text: string; data: string }[][]

/** One transport, as this module sees it. */
export interface Bot {
  via: 'telegram' | 'slack'
  /** what commands start with: '/' on Telegram; nothing on Slack (Slack takes "/…" for its own slash commands) */
  p: '/' | ''
  /** to the paired person; throws when it could not be sent */
  send(text: string, buttons?: Buttons): Promise<void>
  /** a note for the paired person: kept while offline, sent when it can be (never throws) */
  notify(text: string, buttons?: Buttons): void
  /** this transport's "moi" in progress and "dung" question (one person each) */
  wizard: Wizard | null
  stopAsk: { nonce: string; ids: string[]; at: number } | null
  /** "tieptuc" question: the stopped autonomous projects offered */
  resumeAsk?: { nonce: string; ids: string[]; at: number } | null
  /** "Khởi động lại để cập nhật" pressed, waiting for the confirmation */
  updateAsk?: { nonce: string; version: string; at: number } | null
}
const bots: Bot[] = []
export function register(b: Bot): void { if (!bots.includes(b)) bots.push(b) }
function notifyAll(text: string, buttons?: Buttons): void {
  for (const b of bots) { try { b.notify(text, buttons) } catch (e) { console.warn(`${b.via}: a note failed`, e) } }
}

export const cut = (t: string, n = TEXT_MAX) => (t.length > n ? t.slice(0, n - 1) + '…' : t)

export function help(ch: Bot): string {
  return [
    'Các lệnh:',
    `${ch.p}moi: tạo một dự án Tự động hoàn toàn từ link Google Drive và chạy ngay`,
    `${ch.p}trangthai: dự án đang chạy, công đoạn, hạn mức của gói`,
    `${ch.p}dung: dừng dự án đang chạy tự động (chuyển sang thủ công)`,
    `${ch.p}tieptuc: chạy tự động lại một dự án đã dừng (sau ${ch.p}dung, thất bại hoặc không tiến triển)`,
    `${ch.p}huy: huỷ ${ch.p}moi đang làm dở`,
    `${ch.p}capnhat: phiên bản app, kiểm tra và cài bản mới (khởi động lại app)`,
    '',
    'Bot chỉ tạo dự án Tự động, mỗi lần một dự án. Duyệt và sửa làm trên máy tính. Tin báo bàn giao có nút tải lên Drive khi kênh đã kết nối Google Drive.'
  ].join('\n')
}

/** Forget what the person had in progress (unpaired, another bot). */
export function reset(ch: Bot): void {
  ch.wizard = null
  ch.stopAsk = null
  ch.resumeAsk = null
  ch.updateAsk = null
}

/** A text from the paired person. A command is the whole message (a name or a brief is never taken for one). */
export async function onText(ch: Bot, raw: string): Promise<void> {
  const text = raw.trim()
  const cmd = /^\/?(\w+)(?:@\w+)?$/.exec(text)?.[1]?.toLowerCase()
  const known = ['start', 'help', 'trogiup', 'moi', 'trangthai', 'dung', 'tieptuc', 'huy', 'capnhat']
  if (cmd && known.includes(cmd) && (text.startsWith('/') || ch.p === '')) {
    if (cmd === 'moi') return startWizard(ch)
    if (cmd === 'trangthai') return ch.send(statusText(ch))
    if (cmd === 'dung') return askStop(ch)
    if (cmd === 'tieptuc') return askResume(ch)
    if (cmd === 'capnhat') return updateCommand(ch)
    if (cmd === 'huy') {
      const had = !!ch.wizard
      ch.wizard = null
      return ch.send(had ? 'Đã huỷ tạo dự án.' : 'Không có gì đang làm dở.')
    }
    return ch.send(help(ch))
  }
  if (ch.p === '/' && /^\/\w+/.test(text)) return ch.send(`Không có lệnh ${text.split(/\s/)[0]}.\n\n${help(ch)}`)
  if (ch.wizard) return wizardText(ch, text)
  return ch.send(help(ch))
}

/** A button the paired person pressed (its `data`). */
export async function onButton(ch: Bot, data: string): Promise<void> {
  const [kind, nonce, ...rest] = data.split(':')
  if (kind === 'w') return wizardButton(ch, nonce, rest)
  if (kind === 's') return stopButton(ch, nonce, rest[0])
  if (kind === 'r') return resumeButton(ch, nonce, rest[0])
  if (kind === 'u') return updateButton(ch, nonce, rest[0])
  if (kind === 'd') return driveButton(ch, nonce)
}

// ------------------------------------------------------------------ capnhat (self-update from afar)
// The bots never install by themselves: the paired person presses "Khởi động lại để cập nhật", confirms, and only
// while nothing runs (busyReason, then index.ts checks again). The installer runs silently and starts the new version
// (a per-user install needs no UAC prompt); the bots reconnect and <userData>/remote-update.json says how it went.
const pendingFile = () => join(app.getPath('userData'), 'remote-update.json')
const restartButton = (version: string): Buttons => [[{ text: `🔄 Khởi động lại để cập nhật ${version}`, data: `u:ask:${version}` }]]

function updateLine(): string {
  const u = updateState()
  const now = `Phiên bản đang chạy: ${u.current}.`
  switch (u.status) {
    case 'off': return `${now} Bản này không tự cập nhật${u.reason ? `: ${u.reason}` : '.'}`
    case 'checking': return `${now} Đang kiểm tra bản mới…`
    case 'downloading': return `${now} Đang tải bản ${u.version ?? 'mới'}${u.progress != null ? ` (${Math.round(u.progress * 100)}%)` : ''}. Bot báo khi tải xong.`
    case 'ready': return `${now} Bản ${u.version} đã tải xong, sẵn sàng cài.`
    case 'latest': return `${now} Đây là bản mới nhất.`
    case 'error': return `${now} Kiểm tra cập nhật bị lỗi: ${(u.error ?? 'không rõ').replace(/[.\s]+$/, '')}.`
    default: return now
  }
}

async function updateCommand(ch: Bot): Promise<void> {
  const u = updateState()
  if (u.status === 'idle' || u.status === 'latest' || u.status === 'error') {
    await ch.send('Đang kiểm tra bản mới…')
    await checkForUpdate()
  }
  const now = updateState()
  await ch.send(updateLine(), now.status === 'ready' && now.version ? restartButton(now.version) : undefined)
}

async function updateButton(ch: Bot, nonce: string, arg: string): Promise<void> {
  const u = updateState()
  if (nonce === 'ask') {
    // from a note or from capnhat: good while that version is still the one ready to install
    if (!updateReady() || u.version !== arg) return ch.send(`Nút này đã hết hạn. ${updateLine()}`)
    const why = busyReason()
    if (why) return ch.send(`Chưa khởi động lại được: ${why} Chờ xong rồi gõ ${ch.p}capnhat.`)
    ch.updateAsk = { nonce: randomBytes(4).toString('hex'), version: u.version, at: Date.now() }
    return ch.send(`Khởi động lại app trên máy tính để cài bản ${u.version}? App tắt khoảng 1–2 phút rồi tự mở lại; bot báo khi xong.`,
      [[{ text: '🔄 Khởi động lại', data: `u:${ch.updateAsk.nonce}:yes` }, { text: 'Không', data: `u:${ch.updateAsk.nonce}:no` }]])
  }
  const ask = ch.updateAsk
  if (!ask || ask.nonce !== nonce || Date.now() - ask.at > WIZARD_MS) return ch.send(`Nút này đã hết hạn. Gõ ${ch.p}capnhat lại.`)
  ch.updateAsk = null
  if (arg !== 'yes') return ch.send('Không khởi động lại. Bản mới sẽ được cài khi app được thoát trên máy tính.')
  if (!updateReady() || u.version !== ask.version) return ch.send(`Không còn bản ${ask.version} để cài. ${updateLine()}`)
  const why = busyReason()
  if (why) return ch.send(`Chưa khởi động lại được: ${why} Chờ xong rồi gõ ${ch.p}capnhat.`)
  writeJson(pendingFile(), { from: u.current, to: ask.version, at: Date.now() })
  await ch.send(`🔄 Đang khởi động lại để cài bản ${ask.version}. Bot sẽ nhắn lại sau khoảng 1–2 phút.`).catch(() => undefined)
  if (!deps?.restartToUpdate()) {
    rmSync(pendingFile(), { force: true })
    await ch.send('Không khởi động lại được: trên máy tính vừa có việc bắt đầu chạy, hoặc bản cập nhật không còn sẵn sàng. Thử lại sau.')
  }
}

/** At app start: say how a restart asked from a bot went (the note waits until the bots are connected). */
function reportRestart(): void {
  const p = readJson<{ from?: string; to?: string; at?: number } | null>(pendingFile(), null)
  if (!p) return
  rmSync(pendingFile(), { force: true })
  if (!p.at || Date.now() - p.at > 24 * 3600_000) return
  const now = app.getVersion()
  if (now === p.to) notifyAll(`✅ Đã cập nhật lên ${now}. App đã chạy lại, bot hoạt động bình thường.`)
  else notifyAll(`❌ Cập nhật chưa thành công: app vẫn là bản ${now} (định cài ${p.to}). Bản mới sẽ được thử cài lại khi thoát app; xem trên máy tính.`)
}

// ------------------------------------------------------------------ what is running
const AGENT_VI: Record<string, string> = {
  stopped: 'đã tắt', starting: 'đang khởi động', working: 'đang làm việc', idle: 'chờ lượt tiếp', error: 'gặp lỗi', limited: 'chờ hạn mức'
}

/** Why a new project cannot start now, or null. Anything working counts, on any channel: the plan's limits
 * and the PC are shared, so the bot never starts a second thing. */
export function busyReason(projects: ProjectSummary[] = listProjects({ assistants: true })): string | null {
  for (const p of projects) {
    const name = p.kind === 'channel-assistant' ? 'trợ lý kênh' : `“${p.name}”`
    if (autoRunning(p)) return `Dự án ${name} đang chạy tự động.`
    if (p.agent === 'working' || p.agent === 'starting') return `Agent của ${name} đang làm việc.`
    if (p.agent === 'limited') return `Agent của ${name} đang chờ hạn mức ${planOf(agentKindOf(p))} để làm tiếp.`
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
  return agentProblem(newProjectAgent())   // the agent a new project gets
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

const WINDOW_VI: Record<string, string> = { five_hour: 'Hạn mức 5 giờ', seven_day: 'Hạn mức tuần', seven_day_opus: 'Hạn mức tuần (Opus)', seven_day_sonnet: 'Hạn mức tuần (Sonnet)' }

function limitsLines(): string[] {
  // the Claude plan's windows, and the ChatGPT plan's once Codex can be chosen (3.8)
  const kinds: AgentKind[] = getSettings().codexEnabled ? ['claude', 'codex'] : ['claude']
  return kinds.flatMap((k) => {
    const l = getLimits(k)
    if (!l?.windows.length) return []
    const plan = kinds.length > 1 ? ` (${planOf(k)})` : ''
    return l.windows.map((w) => `${WINDOW_VI[w.type] ?? w.type}${plan}: ${Math.round(w.utilization * 100)}%${w.resetsAt ? ` (đặt lại ${hhmm(w.resetsAt)})` : ''}`)
  })
}

export function statusText(ch: Bot): string {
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
    lines.push(why ? `Không có dự án tự động nào chạy, nhưng: ${why}` : `Đang rảnh: không có dự án nào chạy. Gõ ${ch.p}moi để tạo dự án.`, '')
  }
  const lim = limitsLines()
  if (lim.length) lines.push(...lim)
  return lines.join('\n').trim()
}

// ------------------------------------------------------------------ /dung

export async function askStop(ch: Bot): Promise<void> {
  const runs = listProjects().filter((p) => autoRunning(p))
  if (!runs.length) return ch.send('Không có dự án nào đang chạy tự động.')
  ch.stopAsk = { nonce: randomBytes(4).toString('hex'), ids: runs.map((p) => p.id), at: Date.now() }
  const buttons: Buttons = runs.map((p, i) => [{ text: `⏹ Dừng “${cut(p.name, 40)}”`, data: `s:${ch.stopAsk!.nonce}:${i}` }])
  buttons.push([{ text: 'Không dừng', data: `s:${ch.stopAsk.nonce}:no` }])
  await ch.send('Dừng chế độ tự động và chuyển dự án sang thủ công? Agent sẽ dừng; phần đã làm được giữ, bạn làm tiếp trên máy tính.', buttons)
}

async function stopButton(ch: Bot, nonce: string, which: string): Promise<void> {
  const ask = ch.stopAsk
  if (!ask || ask.nonce !== nonce || Date.now() - ask.at > WIZARD_MS) return ch.send(`Nút này đã hết hạn. Gõ ${ch.p}dung lại.`)
  ch.stopAsk = null
  if (which === 'no') return ch.send('Không dừng gì cả.')
  const id = ask.ids[Number(which)]
  if (!id || !auto.isAutoRunning(id)) return ch.send('Dự án này không còn chạy tự động.')
  await auto.handover(id)   // the run-end note follows (onRunEnd: handed_over)
}

// ------------------------------------------------------------------ /tieptuc
// Starts again an autonomous run that ended without a delivery (stopped by /dung or on the PC, failed, stalled,
// blocked): the project goes back to mode "auto" with a fresh run and the agent goes on from the project's files,
// through the production queue (queue.runOrQueue). Same refusals as /moi: one thing at a time.
const RESUME_MAX = 5

function resumable(): ProjectSummary[] {
  return listProjects()
    .filter((p) => p.autoRun?.outcome && p.autoRun.outcome !== 'delivered' && !queue.inQueue(p.id) &&
      (p.state as ProjectState).stages.deliver?.status !== 'done')
    .sort((a, b) => (b.autoRun?.endedAt ?? 0) - (a.autoRun?.endedAt ?? 0))
    .slice(0, RESUME_MAX)
}

/** Why a stopped project cannot start again now, or null. */
function resumeRefusal(ch: Bot): string | null {
  const why = busyReason()
  if (why) return `Chưa chạy tiếp được: ${why} Chờ xong hoặc ${ch.p}dung, rồi gõ ${ch.p}tieptuc lại.`
  const machine = machineProblem()
  return machine ? `Máy tính chưa sẵn sàng chạy dự án: ${machine}` : null
}

export async function askResume(ch: Bot): Promise<void> {
  ch.resumeAsk = null
  const no = resumeRefusal(ch)
  if (no) return ch.send(no)
  const list = resumable()
  if (!list.length) return ch.send('Không có dự án tự động nào đã dừng giữa chừng để chạy tiếp.')
  ch.resumeAsk = { nonce: randomBytes(4).toString('hex'), ids: list.map((p) => p.id), at: Date.now() }
  const lines = list.map((p) => `• ${p.name}: ${OUTCOME_VI[p.autoRun!.outcome!]}${p.autoRun!.endedAt ? ` lúc ${hhmm(p.autoRun!.endedAt)}` : ''} · ${stageLine(p).replace(/^Công đoạn: /, '')}`)
  const buttons: Buttons = list.map((p, i) => [{ text: `▶️ Chạy tiếp “${cut(p.name, 40)}”`, data: `r:${ch.resumeAsk!.nonce}:${i}` }])
  buttons.push([{ text: 'Không chạy', data: `r:${ch.resumeAsk.nonce}:no` }])
  await ch.send(`Chạy tự động lại dự án nào? Agent làm tiếp từ phần đã có, không làm lại phần đã xong.\n\n${lines.join('\n')}`, buttons)
}

async function resumeButton(ch: Bot, nonce: string, which: string): Promise<void> {
  const ask = ch.resumeAsk
  if (!ask || ask.nonce !== nonce || Date.now() - ask.at > WIZARD_MS) return ch.send(`Nút này đã hết hạn. Gõ ${ch.p}tieptuc lại.`)
  ch.resumeAsk = null
  if (which === 'no') return ch.send('Không chạy gì cả.')
  const id = ask.ids[Number(which)]
  const p = id ? resumable().find((x) => x.id === id) : undefined
  if (!p) return ch.send('Dự án này không còn ở trạng thái dừng (đã chạy lại hoặc đã đổi trên máy tính).')
  const no = resumeRefusal(ch)
  if (no) return ch.send(no)
  const run = p.autoRun!
  agent.notifyAgent(id, `Người dùng yêu cầu chạy tự động lại từ xa (lượt trước: ${OUTCOME_VI[run.outcome!]}${run.reason ? `, ${run.reason}` : ''}). ` +
    'Làm tiếp từ các file hiện có. Công đoạn nào đang failed: thử lại theo cách khác và cập nhật trạng thái; nếu vẫn không được thì để failed kèm lý do.')
  queue.runOrQueue(id)   // in its turn (nothing else runs here: resumeRefusal); onRunStart sends the start note
}

// ------------------------------------------------------------------ /moi
export interface Wizard {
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

const activeChannels = (): ChannelSummary[] => channels.listChannels().filter((c) => c.status !== 'draft')

function expired(ch: Bot): boolean {
  if (ch.wizard && Date.now() - ch.wizard.at > WIZARD_MS) { ch.wizard = null; return true }
  return false
}

/** Refused while anything runs or the PC cannot run a project; a refusal ends the ch.wizard. */
function refusal(ch: Bot): string | null {
  const why = busyReason()
  if (why) return `Chưa tạo được dự án mới: ${why} Chờ xong hoặc ${ch.p}dung, rồi gõ ${ch.p}moi lại.`
  const machine = machineProblem()
  return machine ? `Máy tính chưa sẵn sàng chạy dự án: ${machine}` : null
}

export async function startWizard(ch: Bot): Promise<void> {
  const no = refusal(ch)
  if (no) { ch.wizard = null; return ch.send(no) }
  const list = activeChannels()
  if (!list.length) return ch.send('Chưa có kênh nào đã kích hoạt. Tạo và kích hoạt kênh trên máy tính trước.')
  ch.wizard = { nonce: randomBytes(4).toString('hex'), at: Date.now(), step: 'channel', channels: list.map((c) => ({ id: c.id, name: c.name })) }
  if (list.length === 1) return chooseChannel(ch, 0)
  await ch.send(`Tạo dự án Tự động hoàn toàn (gõ ${ch.p}huy để huỷ).\n\nBước 1: chọn kênh.`,
    list.map((c, i) => [{ text: cut(c.name, 50), data: `w:${ch.wizard!.nonce}:ch:${i}` }]))
}

async function chooseChannel(ch: Bot, i: number): Promise<void> {
  const w = ch.wizard!
  const c = w.channels[i]
  if (!c) return ch.send(`Không tìm thấy kênh này. Gõ ${ch.p}moi lại.`)
  w.channelId = c.id
  w.step = 'link'
  await ch.send(`Kênh: ${c.name}\n\nDán link thư mục Google Drive chứa kịch bản, audio thuyết minh và phụ đề .srt.`)
}

async function wizardButton(ch: Bot, nonce: string, rest: string[]): Promise<void> {
  if (expired(ch) || !ch.wizard || ch.wizard.nonce !== nonce) return ch.send(`Nút này đã hết hạn. Gõ ${ch.p}moi để bắt đầu lại.`)
  const w = ch.wizard
  w.at = Date.now()
  const [what, arg] = rest
  if (what === 'cancel') { ch.wizard = null; return ch.send('Đã huỷ tạo dự án.') }
  if (what === 'ch' && w.step === 'channel') return chooseChannel(ch, Number(arg))
  if (what === 'nf' && w.step === 'name') return setName(ch, w.folderName || 'Dự án mới')
  if (what === 'bd' && w.step === 'brief') return setBrief(ch, null)
  if (what === 'go' && w.step === 'confirm') return create(ch)
  await ch.send('Nút này không còn dùng được ở bước này.')
}

async function wizardText(ch: Bot, text: string): Promise<void> {
  if (expired(ch)) return ch.send(`Phiên tạo dự án đã hết hạn (10 phút không có thao tác). Gõ ${ch.p}moi để bắt đầu lại.`)
  const w = ch.wizard!
  w.at = Date.now()
  if (w.step === 'link') return setLink(ch, text)
  if (w.step === 'name') return setName(ch, text)
  if (w.step === 'brief') return setBrief(ch, text)
  await ch.send(`Bấm một nút ở tin nhắn trên, hoặc ${ch.p}huy để huỷ.`)
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_r, rej) => setTimeout(() => rej(new Error('Google Drive không trả lời')), ms))])

async function setLink(ch: Bot, text: string): Promise<void> {
  const w = ch.wizard!
  const folderId = google.parseFolderId(text)
  if (!folderId) return ch.send('Đây không phải link thư mục Google Drive. Dán lại link dạng https://drive.google.com/drive/folders/…')
  if (!getSettings().googleClientId) { ch.wizard = null; return ch.send('App chưa cấu hình Google Drive (Cài đặt → Google Drive trên máy tính). Đã huỷ.') }
  const account = google.accountFor(w.channelId)
  if (!google.isConnected(account)) { ch.wizard = null; return ch.send('Kênh này chưa kết nối Google Drive (trên máy tính: Cài đặt → Google Drive, hoặc ⚙ Kênh). Đã huỷ.') }
  await ch.send('Đang kiểm tra thư mục…')
  let name = ''
  let files: { name: string; mimeType: string }[] = []
  try {
    name = await withTimeout(google.folderName(folderId, account), 30_000)
    files = await withTimeout(google.listFolder(folderId, account), 30_000)
  } catch (e) {
    return ch.send(`Không mở được thư mục: ${cut((e as Error).message, 300)}\nKiểm tra link và quyền xem của tài khoản Google mà app dùng, rồi dán lại link.`)
  }
  if (ch.wizard !== w) return   // cancelled meanwhile
  const names = files.filter((f) => f.mimeType !== 'application/vnd.google-apps.folder').map((f) => f.name)
  const miss: string[] = []
  if (!names.some((n) => /\.(mp3|wav|m4a|aac|flac)$/i.test(n))) miss.push('audio thuyết minh (.mp3/.wav/.m4a)')
  if (!names.some((n) => /\.srt$/i.test(n))) miss.push('phụ đề .srt')
  if (miss.length) return ch.send(`Thư mục “${name}” thiếu ${miss.join(' và ')}. Bổ sung rồi dán lại link (hoặc ${ch.p}huy).`)
  w.url = text.trim()
  w.folderName = name
  w.step = 'name'
  await ch.send(`✓ Thư mục “${name}” (${names.length} file).\n\nBước tiếp: gõ tên dự án, hoặc bấm nút.`,
    [[{ text: `Theo tên thư mục: ${cut(name, 40)}`, data: `w:${w.nonce}:nf` }]])
}

async function setName(ch: Bot, text: string): Promise<void> {
  const w = ch.wizard!
  const name = text.replace(/\s+/g, ' ').trim().slice(0, 120)
  if (!name) return ch.send('Tên trống. Gõ tên dự án.')
  w.name = name
  w.step = 'brief'
  const def = channels.getChannel(w.channelId!).defaults.brief.trim()
  await ch.send(`Tên: ${name}\n\nBước tiếp: gõ mô tả yêu cầu, hoặc dùng mô tả mặc định của kênh:\n\n${def ? cut(def, 1500) : '(kênh không có mô tả mặc định)'}`,
    [[{ text: 'Dùng mặc định của kênh', data: `w:${w.nonce}:bd` }]])
}

async function setBrief(ch: Bot, text: string | null): Promise<void> {
  const w = ch.wizard!
  const chan = channels.getChannel(w.channelId!)
  w.brief = text === null ? chan.defaults.brief : text
  w.step = 'confirm'
  await ch.send([
    'Kiểm tra lại rồi bấm Tạo & chạy:',
    '',
    `Kênh: ${chan.name}`,
    `Đầu vào: thư mục Drive “${w.folderName}”`,
    `Tên: ${w.name}`,
    `Mô tả: ${w.brief.trim() ? cut(w.brief.trim(), 800) : '(không có)'}`,
    'Cách làm: Tự động hoàn toàn',
    'Bàn giao: file trong output/ trên máy tính; tin báo bàn giao có nút tải lên Drive nếu kênh đã kết nối Google Drive.'
  ].join('\n'), [[{ text: '▶️ Tạo & chạy', data: `w:${w.nonce}:go` }, { text: 'Huỷ', data: `w:${w.nonce}:cancel` }]])
}

async function create(ch: Bot): Promise<void> {
  const w = ch.wizard!
  ch.wizard = null   // one press only
  const no = refusal(ch)
  if (no) return ch.send(no)
  const chan = channels.getChannel(w.channelId!)
  if (chan.status === 'draft') return ch.send(`Kênh “${chan.name}” không còn kích hoạt. Đã huỷ.`)
  const clip = (id: string | null) => { const c = channels.getClip(id); return c && !c.missing ? c.id : null }
  try {
    await deps!.createProject({
      name: w.name!, brief: w.brief ?? '', source: { kind: 'drive', url: w.url! }, deliverToSourceFolder: true,
      deliverToChannelFolder: !!chan.driveFolder, light: !!chan.defaults.light,
      intro: clip(chan.defaultIntro), outro: clip(chan.defaultOutro), autoStart: true, mode: 'auto', channelId: chan.id
    })
  } catch (e) {
    return ch.send(`Không tạo được dự án: ${cut((e as Error).message, 500)}`)
  }
  await ch.send(`✓ Đã tạo “${w.name}”. App đang tải đầu vào từ Drive; xong sẽ tự chạy. Bot báo khi bắt đầu và khi kết thúc. Gõ ${ch.p}trangthai để xem.`)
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
  if (blocked) return notifyAll(`❌ Chưa chạy được “${nameOf(id)}”: ${blocked}\nSửa trên máy tính rồi bấm “Thử lại”.`)
  notifyAll(`▶️ Bắt đầu chạy tự động: “${nameOf(id)}”${m?.channel ? ` (kênh ${m.channel.name})` : ''}.`)
}

/** "2,35 triệu" / "840k" tokens. */
const tokensVi = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(2).replace('.', ',')} triệu` : `${Math.round(n / 1000)}k`

/** What the video cost: the project's tokens, their API price, and how much of the plan's 5-hour and weekly
 * windows went by while its agent ran (account-wide: other use of the account at the time counts too). */
function costLines(id: string): string[] {
  const u = readUsage(projectDir(id))
  if (!u?.turns) return []
  const kind = agentKindOf(metaOf(id))
  const lines = [kind === 'codex'
    ? `💰 Chi phí: ${tokensVi(totalTokens(u))} token (Codex; gói ChatGPT không tính tiền theo token)`
    : `💰 Chi phí: ${tokensVi(totalTokens(u))} token · ~$${u.costUsd.toFixed(2)} nếu tính theo giá API (gói Pro/Max không tính tiền theo token)`]
  const now = new Map((getLimits(kind)?.windows ?? []).map((w) => [w.type, w.utilization]))
  const types = ['five_hour', 'seven_day', ...Object.keys(u.limitUse ?? {}).filter((t) => t !== 'five_hour' && t !== 'seven_day')]
  const parts = types.flatMap((t) => {
    const used = u.limitUse?.[t]
    const cur = now.get(t)
    if (used == null && cur == null) return []
    return [`${WINDOW_VI[t] ?? t}: ${used != null ? `video này tốn ~${Math.round(used * 100)}%` : 'chưa đo được'}${cur != null ? ` (hiện đã dùng ${Math.round(cur * 100)}%)` : ''}`]
  })
  if (parts.length) lines.push(parts.join(' · '))
  return lines
}

function runEnded(id: string, outcome: NonNullable<AutoRun['outcome']>, reason?: string): void {
  const m = metaOf(id)
  const took = m?.autoRun?.endedAt && m.autoRun.startedAt ? span(m.autoRun.endedAt - m.autoRun.startedAt) : null
  const name = nameOf(id)
  if (outcome === 'delivered') {
    let min: number | null = null
    try { min = videoMinutes(projectDir(id)) } catch { /* folder gone */ }
    let title = ''
    try { title = readFileSync(join(projectDir(id), 'output', 'title.txt'), 'utf-8').trim() } catch { /* none */ }
    const drive = driveReady(id)
    return notifyAll(`✅ Đã bàn giao “${name}”${min ? `: video ${Math.round(min)} phút` : ''}${took ? `, làm trong ${took}` : ''}.` +
      `${title ? `\nTiêu đề YouTube: ${title}` : ''}` +
      costLines(id).map((l) => `\n${l}`).join('') +
      (drive ? `\nBấm nút để tải lên Drive (${drive}), hoặc mở app trên máy tính để xem.` : '\nMở app trên máy tính để xem và tải lên Drive.'),
      drive ? [[{ text: '☁️ Tải lên Google Drive', data: `d:${id}` }]] : undefined)
  }
  if (outcome === 'handed_over') return notifyAll(`⏹ Đã dừng “${name}” và chuyển sang thủ công. Làm tiếp trên máy tính.`)
  notifyAll(`❌ “${name}” không hoàn thành (${OUTCOME_VI[outcome]})${reason ? `: ${reason}` : ''}.\nDự án đã về chế độ có duyệt; xem trên máy tính.`)
}

// ------------------------------------------------------------------ "Tải lên Drive" on the delivery note
// What the Delivery tab would upload for a finished video; whichever of them exist. The button carries the project id
// (a UUID: fits Telegram's 64-byte callback data) so it still works after the app restarts; a pressed note loses its
// buttons (telegram.ts / slack.ts), and a second press while one upload runs is refused.
const DRIVE_FILES = ['final.mp4', 'thumbnail.jpg', 'title.txt', 'description.txt', 'chapters.txt']
const uploading = new Set<string>()

/** Where the project's outputs would go, when a bot may offer the upload: the project has a Drive destination (the
 * channel's folder or the input's folder) and the account its channel uses is signed in. null: no button. */
function driveReady(id: string): string | null {
  try {
    const dir = projectDir(id)
    const meta = readMeta(dir)
    if (!meta?.deliverTo?.folderId || !getSettings().googleClientId) return null
    if (!google.isConnected(google.accountFor(channelIdOfDir(dir)))) return null
    return meta.source.kind === 'drive' && meta.source.folderId === meta.deliverTo.folderId ? 'thư mục Drive nguồn của dự án' : 'thư mục Drive của kênh'
  } catch { return null }
}

async function driveButton(ch: Bot, id: string): Promise<void> {
  const m = metaOf(id)
  if (!m || !deps) return ch.send('Không tìm thấy dự án này (đã bị xoá hoặc chuyển đi?).')
  const where = driveReady(id)
  if (!where) return ch.send(`Chưa tải lên được “${m.name}”: dự án không có thư mục Drive để giao hoặc tài khoản Google của kênh chưa kết nối. Tải lên trên máy tính (tab Bàn giao).`)
  if (uploading.has(id) || runningJobs().some((j) => j.projectId === id && j.job.kind === 'upload')) {
    return ch.send(`“${m.name}” đang được tải lên Drive rồi.`)
  }
  const dir = projectDir(id)
  const files = DRIVE_FILES.filter((f) => existsSync(join(dir, 'output', f))).map((f) => `output/${f}`)
  if (!files.some((f) => f.endsWith('.mp4'))) return ch.send(`“${m.name}” chưa có output/final.mp4 để tải lên.`)
  uploading.add(id)
  await ch.send(`⏫ Đang tải “${m.name}” lên ${where}: ${files.map((f) => f.slice(7)).join(', ')}. Bot báo khi xong.`).catch(() => undefined)
  // the upload can take long: the transport's button handler is not held up by it
  void deps.upload(id, files).then(
    (links) => ch.notify(links.length
      ? `✅ Đã tải “${m.name}” lên Google Drive:\n${links.join('\n')}`
      : `⏹ Đã huỷ tải “${m.name}” lên Drive (trên máy tính).`),
    (e) => ch.notify(`❌ Tải “${m.name}” lên Drive không được: ${cut((e as Error).message, 500)}\nThử lại trên máy tính (tab Bàn giao).`)
  ).finally(() => uploading.delete(id))
}

function limitHit(id: string, until: number): void {
  if (!auto.isAutoRunning(id)) return
  notifyAll(`⏳ Hết hạn mức ${planOf(agentKindOf(metaOf(id)))}. “${nameOf(id)}” tự chạy tiếp lúc ${hhmm(until)}.`)
}

/** An autonomous project's inputs could not be imported (index.ts): it never started, so say why. */
export function importFailed(id: string, message: string): void {
  const m = metaOf(id)
  if (m?.mode !== 'auto' || queue.inQueue(id)) return
  notifyAll(`❌ Không nhập được đầu vào cho “${m.name}”: ${message}\nSửa trên máy tính (tab Đầu vào → Nhập lại từ nguồn).`)
}

/** Once, at app start: hooks first (so no note is missed), polling after the restart recovery. */
export function init(d: Deps): void {
  deps = d
  onUpdateReady((version) => notifyAll(`⬇️ Có bản mới ${version} đã tải xong (đang chạy ${app.getVersion()}). Bấm để khởi động lại app và cài; chỉ được khi không có việc gì đang chạy.`, restartButton(version)))
  reportRestart()
  auto.onRunStart(runStarted)
  auto.onRunEnd(runEnded)
  agent.onLimitHit(limitHit)
}
