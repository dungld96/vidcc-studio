// Production queue (3.1): projects run in autonomous mode one after another, so several videos can
// be left overnight. One at a time (they share the plan's limits and the CPU that renders); a run
// that fails, stalls or cannot start is noted and skipped, and the next one starts. The queue starts
// only when the human presses "Chạy hàng đợi"; "Tạm dừng" lets the current video finish and starts
// no other. State lives in <userData>/queue.json (account-wide, like limits.json) and survives a
// restart: the cut-short run resumes (0.2) and the queue goes on after it.
// Every autonomous start goes through here (a project created in autonomous mode, "Thử lại", the bots):
// `runOrQueue` puts it at the end and switches the queue on, so two runs never work at the same time.
import { app, BrowserWindow, Notification } from 'electron'
import { join } from 'node:path'
import { autoRunning } from '@shared/types'
import type { AutoRun, QueueItem, QueueState } from '@shared/types'
import * as agent from './agent'
import * as auto from './auto'
import { push } from './bus'
import { toolkitReady } from './env'
import { agentProblem } from './backend'
import { isDelivered, listProjects, projectDir, readJson, readMeta, writeJson } from './projects'

const file = () => join(app.getPath('userData'), 'queue.json')
const NEXT_DELAY_MS = 3000   // between one run's end and the next start

let state: QueueState | null = null

function q(): QueueState {
  if (!state) {
    state = readJson<QueueState>(file(), { running: false, items: [] })
    if (!Array.isArray(state.items)) state.items = []
  }
  return state
}

function save(): void {
  const s = q()
  writeJson(file(), s)
  push({ kind: 'queue', queue: s })
}

export const getQueue = (): QueueState => q()

const isOpen = (i: QueueItem) => i.status === 'waiting' || i.status === 'running'
export const inQueue = (id: string) => q().items.some((i) => i.projectId === id && isOpen(i))

function metaOf(id: string) {
  try { return readMeta(projectDir(id)) } catch { return null }
}

// ------------------------------------------------------------------ notifications
function notify(title: string, body: string): void {
  try {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      const w = BrowserWindow.getAllWindows()[0]
      if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus() }
    })
    n.show()
  } catch (e) {
    console.warn('notification failed', e)
  }
}

const OUTCOME_VI: Record<NonNullable<QueueItem['outcome']>, string> = {
  delivered: 'đã bàn giao', failed: 'thất bại', stalled: 'không tiến triển', blocked: 'chưa chạy được',
  handed_over: 'bạn đã chuyển sang thủ công', skipped: 'bỏ qua'
}
export const outcomeLabel = (o: QueueItem['outcome']) => (o ? OUTCOME_VI[o] : '')

// ------------------------------------------------------------------ editing the queue
/** Put projects at the end of the queue. Refused: unknown, already queued, or running on their own. */
export function add(ids: string[]): { added: string[]; refused: string[] } {
  const added: string[] = []
  const refused: string[] = []
  for (const id of ids) {
    const m = metaOf(id)
    if (!m) { refused.push(`${id}: không tìm thấy dự án`); continue }
    if (inQueue(id)) { refused.push(`${m.name}: đã có trong hàng đợi`); continue }
    if (autoRunning(m)) { refused.push(`${m.name}: đang chạy tự động`); continue }
    // a new autonomous run would only spend the plan's limits finding that out, or redo finished work
    if (isDelivered(projectDir(id))) { refused.push(`${m.name}: đã bàn giao xong`); continue }
    q().items.push({ projectId: id, name: m.name, addedAt: Date.now(), status: 'waiting' })
    added.push(id)
  }
  if (added.length) {
    q().finishedAt = undefined
    save()
    advance()   // a running queue that had run out picks them up
  }
  return { added, refused }
}

/** Start an autonomous run for a project, in its turn: it joins the end of the queue (unless already in it) and the
 * queue is switched on. Starts now when nothing else runs; otherwise after the runs before it. Never throws: a
 * machine that is not ready shows as the project's blocked run (pre-flight), like any queued video. */
export function runOrQueue(id: string): { queued: boolean; ahead: number; refused?: string } {
  const s = q()
  if (!inQueue(id)) {
    const m = metaOf(id)
    if (!m) return { queued: false, ahead: 0, refused: 'không tìm thấy dự án' }
    if (autoRunning(m)) return { queued: false, ahead: 0 }
    s.items.push({ projectId: id, name: m.name, addedAt: Date.now(), status: 'waiting' })
  }
  if (!s.running) { s.running = true; s.startedAt = Date.now() }
  s.finishedAt = undefined
  save()
  advance()
  const open = q().items.filter(isOpen)
  const at = open.findIndex((i) => i.projectId === id)
  return { queued: true, ahead: at < 0 || open[at].status === 'running' ? 0 : at }
}

/** Take a waiting project out of the queue (a running one is stopped from its own page). */
export function remove(id: string): void {
  const s = q()
  const i = s.items.findIndex((x) => x.projectId === id && x.status === 'waiting')
  if (i < 0) return
  s.items.splice(i, 1)
  save()
}

/** Move a waiting project up (-1) or down (+1) among the waiting ones. */
export function move(id: string, by: -1 | 1): void {
  const s = q()
  const waiting = s.items.filter((x) => x.status === 'waiting')
  const at = waiting.findIndex((x) => x.projectId === id)
  const other = waiting[at + by]
  if (at < 0 || !other) return
  const a = s.items.indexOf(waiting[at])
  const b = s.items.indexOf(other)
  ;[s.items[a], s.items[b]] = [s.items[b], s.items[a]]
  save()
}

/** Forget the finished entries (the summary of an earlier night). */
export function clearFinished(): void {
  const s = q()
  s.items = s.items.filter(isOpen)
  save()
}

export function start(): void {
  const s = q()
  if (!s.items.some((i) => i.status === 'waiting') && !s.items.some((i) => i.status === 'running')) throw new Error('Hàng đợi chưa có video nào đang chờ.')
  // what every video needs: without it each one would be skipped in turn, the whole queue for nothing
  if (!toolkitReady()) throw new Error('Chưa cài bộ công cụ Python (Cài đặt → Cài bộ công cụ).')
  const kinds = new Set(s.items.filter((i) => i.status === 'waiting' || i.status === 'running').map((i) => {
    try { const d = projectDir(i.projectId); return agent.agentFor(d, readMeta(d)) } catch { return null }
  }))
  for (const k of kinds) { const p = k && agentProblem(k); if (p) throw new Error(p) }
  s.running = true
  s.startedAt = Date.now()
  s.finishedAt = undefined
  save()
  advance()
}

/** Start no other video; the one running goes on to its end. */
export function pause(): void {
  q().running = false
  save()
}

// ------------------------------------------------------------------ running
function end(item: QueueItem, outcome: NonNullable<QueueItem['outcome']>, reason?: string): void {
  item.status = outcome === 'delivered' ? 'delivered' : 'failed'
  item.outcome = outcome
  item.reason = reason
  item.endedAt = Date.now()
  save()
  if (outcome === 'delivered') notify(`Đã bàn giao: ${item.name}`, 'Video và các file bàn giao đã sẵn sàng trong output/.')
  else notify(`Hàng đợi bỏ qua: ${item.name}`, `${OUTCOME_VI[outcome]}${reason ? `: ${reason.replace(/[.\s]+$/, '')}` : ''}. Hàng đợi chạy tiếp video kế.`)
}

/** An autonomous run going on outside the queue's running entry (started before this rule, or by an older path). */
function otherAutoRun(): boolean {
  const mine = new Set(q().items.filter((i) => i.status === 'running').map((i) => i.projectId))
  try { return listProjects().some((p) => autoRunning(p) && !mine.has(p.id)) } catch { return false }
}

/** Start the next waiting project if the queue runs and no autonomous run is going on (one at a time, always). */
export function advance(): void {
  const s = q()
  if (!s.running || s.items.some((i) => i.status === 'running')) return
  if (otherAutoRun()) return   // its end (auto.onRunEnd → runEnded) calls back
  for (const item of s.items.filter((i) => i.status === 'waiting')) {
    const m = metaOf(item.projectId)
    if (!m) { end(item, 'skipped', 'không tìm thấy dự án (đã xoá hoặc chuyển thư mục dự án?)'); continue }
    item.name = m.name
    if (m.import?.status === 'running') continue   // still copying / downloading: a later one may go first
    if (m.import && m.import.status !== 'done') { end(item, 'skipped', `nhập đầu vào ${m.import.status === 'cancelled' ? 'đã bị huỷ' : 'thất bại'}${m.import.message ? `: ${m.import.message}` : ''}`); continue }
    const st = agent.agentStatus(item.projectId)
    if (st === 'working' || st === 'starting') { end(item, 'skipped', 'agent đang làm việc với dự án này ở chế độ có duyệt'); continue }
    item.status = 'running'
    item.startedAt = Date.now()
    save()
    const r = auto.startFromQueue(item.projectId)
    if (!r.started) { end(item, 'blocked', r.reason); continue }
    return
  }
  if (s.items.some((i) => i.status === 'waiting')) return   // the rest are still importing: importEnded() calls back
  const done = s.items.filter((i) => i.endedAt && s.startedAt && i.endedAt >= s.startedAt)
  s.running = false
  s.finishedAt = Date.now()
  save()
  const ok = done.filter((i) => i.status === 'delivered').length
  notify('Hàng đợi đã xong', `${ok}/${done.length} video bàn giao xong${done.length > ok ? `, ${done.length - ok} video cần bạn xem lại` : ''}.`)
}

/** An autonomous run ended (auto.onRunEnd): note it, free its Claude Code, start the next. */
async function runEnded(id: string, outcome: NonNullable<AutoRun['outcome']>, reason?: string): Promise<void> {
  const item = q().items.find((i) => i.projectId === id && i.status === 'running')
  if (!item) { setTimeout(advance, NEXT_DELAY_MS); return }   // a run outside the queue ended: the queue may go on
  end(item, outcome, reason)
  // An idle Claude Code per finished project would add up over a night; the project's page starts it again.
  try { await agent.stop(id) } catch (e) { console.error('queue: stopping the agent failed', e) }
  setTimeout(advance, NEXT_DELAY_MS)
}

/** A project's input import ended (done or not): a queue waiting for it goes on. */
export function importEnded(id: string): void {
  if (q().items.some((i) => i.projectId === id && i.status === 'waiting')) advance()
}

/** At app start, after the cut-short runs resumed: settle what ended while the app was away, go on. */
export function afterRestart(): void {
  for (const item of q().items.filter((i) => i.status === 'running')) {
    const m = metaOf(item.projectId)
    if (m && autoRunning(m)) continue   // its run resumes by itself (auto.afterRestart)
    const run = m?.autoRun
    if (run?.outcome && run.startedAt >= (item.startedAt ?? 0)) end(item, run.outcome, run.reason)
    else end(item, 'skipped', m ? 'lượt chạy tự động không còn (app đã bị tắt giữa chừng?)' : 'không tìm thấy dự án')
  }
  advance()
}

export function init(): void {
  auto.onRunEnd((id, outcome, reason) => { void runEnded(id, outcome, reason) })
}
