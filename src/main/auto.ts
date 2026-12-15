// Fully autonomous mode (0.5): the agent works from the inputs to a finished delivery without asking
// anything; the human only watches. The app checks the project before the run, nudges the agent when a
// turn ends before the delivery is complete, ends the run (delivered, failed, stalled) and hands the
// project back to guided mode. project.json "mode" / "autoRun" are the source of truth.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { autoRunning, descriptionProblems, STAGES } from '@shared/types'
import type { Asset, AutoRun, Plan, ProjectMeta, ProjectState, TitleFile } from '@shared/types'
import * as agent from './agent'
import { push } from './bus'
import { toolkitReady } from './env'
import { agentProblem } from './backend'
import { projectDir, readJson, readMeta, writeJson } from './projects'

export const STAGE_VI: Record<string, string> = {
  ingest: 'Tiếp nhận', analyze: 'Phân tích', research: 'Tìm tư liệu', review_assets: 'Duyệt tư liệu',
  plan: 'Kế hoạch cảnh', render: 'Dựng video', qa: 'Kiểm tra', deliver: 'Bàn giao'
}
const NUDGE_DELAY_MS = 5000
const MAX_IDLE_NUDGES = 3        // in a row with nothing changing on disk
const MAX_NUDGES = 40            // over the whole run
/** Stages whose failure usually means "not enough archival material": in autonomous mode that is never the end of a
 * run (other sources, then generated visuals: playbook "Autonomous mode"). The app sends the agent back this many
 * times before it accepts the failure. */
const MATERIAL_STAGES = new Set(['research', 'review_assets', 'plan'])
const MAX_MATERIAL_RETRIES = 2
/** report.md must say what the agent decided in the human's place. */
const DECISIONS_HEADING = /^#{1,3}\s*(Quyết định tự đưa ra|Autonomous decisions)/im

function meta(id: string): ProjectMeta | null {
  try { return readMeta(projectDir(id)) } catch { return null }
}

function patchMeta(id: string, patch: Partial<ProjectMeta>): ProjectMeta | null {
  const dir = projectDir(id)
  const m = readMeta(dir)
  if (!m) return null
  const next = { ...m, ...patch }
  writeJson(join(dir, 'project.json'), next)
  push({ kind: 'project-changed', projectId: id, what: ['meta'] })
  push({ kind: 'projects-changed' })
  return next
}

export function isAutoRunning(id: string): boolean {
  return autoRunning(meta(id))
}

/** Refuse a human edit while the run goes on (main-side, whatever the UI shows). */
export function assertNotAuto(id: string): void {
  if (isAutoRunning(id)) {
    throw new Error('Dự án đang chạy ở chế độ tự động: bạn chỉ xem được. Muốn can thiệp, bấm “Dừng & chuyển sang thủ công”.')
  }
}

/** The agent is talked to only in guided mode or by the run itself: a blocked run is retried or
 * left (banner), not chatted into an unwatched autonomous session. */
export function assertAgentAllowed(id: string): void {
  assertNotAuto(id)
  if (meta(id)?.mode === 'auto') throw new Error('Dự án đang chờ chạy tự động: bấm “Thử lại” hoặc “Chuyển sang chế độ có duyệt”.')
}

/** What stops a run from starting: missing inputs, toolkit, intro/outro files. */
export function preflight(id: string): string[] {
  const dir = projectDir(id)
  const m = readMeta(dir)
  const out: string[] = []
  if (m?.import && m.import.status !== 'done') out.push('Chưa nhập xong đầu vào (tab Đầu vào → Nhập lại từ nguồn).')
  let names: string[] = []
  try { names = readdirSync(join(dir, 'input')) } catch { /* no input folder */ }
  if (!names.some((n) => /\.(mp3|wav|m4a|aac|flac)$/i.test(n))) out.push('Thiếu audio thuyết minh (.mp3/.wav/.m4a) trong đầu vào.')
  if (!names.some((n) => /\.srt$/i.test(n))) out.push('Thiếu phụ đề .srt khớp audio trong đầu vào.')
  if (!toolkitReady()) out.push('Chưa cài bộ công cụ Python (Cài đặt → Cài bộ công cụ).')
  const ap = agentProblem(agent.agentFor(dir, m))   // Git Bash for Claude Code, a login for Codex
  if (ap) out.push(ap)
  for (const k of ['intro', 'outro'] as const) {
    const c = m?.[k]
    if (c && !existsSync(c.path)) out.push(`Không tìm thấy file ${k} “${c.name}” (${c.path}).`)
  }
  return out
}

type RunStart = (id: string, blocked?: string) => void
const startListeners: RunStart[] = []
/** Called when a run starts, or with the pre-flight's reason when it could not (the Telegram bot, 3.6). */
export function onRunStart(cb: RunStart): void { startListeners.push(cb) }
function runStarted(id: string, blocked?: string): void {
  setTimeout(() => { for (const cb of startListeners) { try { cb(id, blocked) } catch (e) { console.error(e) } } }, 0)
}

/** Begin (or retry) a run: check the project, then hand the agent the job. */
export function startAuto(id: string): void {
  const m = meta(id)
  if (!m || m.mode !== 'auto' || autoRunning(m)) return
  const problems = preflight(id)
  const run: AutoRun = { startedAt: Date.now(), nudges: 0, idle: 0 }
  if (problems.length) {
    patchMeta(id, { autoRun: { ...run, outcome: 'blocked', endedAt: Date.now(), reason: problems.join(' ') } })
    agent.record(id, { type: 'error', text: `Chưa chạy được chế độ tự động:\n${problems.map((p) => `• ${p}`).join('\n')}\nSửa xong bấm “Thử lại”, hoặc chuyển sang chế độ có duyệt.` })
    runStarted(id, problems.join(' '))
    return
  }
  patchMeta(id, { autoRun: run })
  runStarted(id)
  agent.record(id, { type: 'app', text: 'Bắt đầu chế độ tự động: agent làm từ đầu tới khi bàn giao, không hỏi bạn. Bạn chỉ xem được; muốn can thiệp thì bấm “Dừng & chuyển sang thủ công”.' })
  const started = existsSync(join(projectDir(id), '.vidcc', 'session.json'))
  agent.sendMessage(id, started ? continuePrompt('Chế độ tự động bắt đầu từ trạng thái hiện tại của dự án.') : agent.kickoffPrompt(id), { silent: started })
}

function continuePrompt(why: string, missing: string[] = []): string {
  return [
    `[APP] ${why}`,
    'Dự án đang ở chế độ TỰ ĐỘNG: người dùng không trả lời. Làm tiếp tới khi bàn giao xong, theo mục "Autonomous mode" trong playbook:',
    'không hỏi, không chờ duyệt, tự quyết và ghi lại quyết định. Kiểm tra .vidcc/state.json và các file trong work/, output/ để biết còn gì phải làm.',
    ...(missing.length ? ['', 'Còn thiếu để bàn giao:', ...missing.map((x) => `- ${x}`)] : []),
    'Thiếu hoặc không tải được tư liệu KHÔNG phải lý do dừng: đổi nguồn/truy vấn, rồi tự tạo hình minh hoạ cho phần còn thiếu (mục "Not enough material" trong playbook).',
    'Chỉ khi đầu vào hỏng hoặc bộ công cụ lỗi mà không vượt qua được mới đánh dấu công đoạn failed kèm lý do (state.py . stage <tên> failed --message "...") rồi kết thúc lượt.'
  ].join('\n')
}

/** A material stage was marked failed in autonomous mode: go on with other sources and generated visuals. */
function materialPrompt(stage: string, message: string): string {
  return [
    `[APP] Bạn đã đánh dấu công đoạn "${stage}" là failed${message ? ` ("${message}")` : ''}. Ở chế độ TỰ ĐỘNG, thiếu tư liệu không phải lý do dừng: video vẫn phải được làm xong.`,
    `Đặt lại công đoạn (state.py . stage ${stage} running --message "...") rồi làm theo mục "Not enough material" trong playbook, theo thứ tự:`,
    '1. Nguồn khác và truy vấn khác: nguồn bị chặn (403, 429 kéo dài) thì chuyển hẳn sang nguồn còn lại và openverse; truy vấn rộng hơn, chủ đề liên quan (nơi chốn, đồ vật, chân dung, văn bản, tranh của thời kỳ), loc_film; dùng lại ảnh đã có hợp lý hơn.',
    '2. Tự tạo hình minh hoạ cho phần còn thiếu: bản đồ (maps.py), thẻ chữ/trích dẫn/mốc thời gian/sơ đồ/bảng số liệu vẽ bằng Python theo màu và font của kênh, đoạn chuyển động ngắn bằng ffmpeg; đăng ký bằng assets.py . add ... --source generated. Không bao giờ làm giả "ảnh chụp" sự kiện thật.',
    '3. Làm tiếp các công đoạn sau tới khi bàn giao; ghi trong output/report.md (mục "## Quyết định tự đưa ra") nguồn nào bị chặn và phần nào dùng hình tự tạo.'
  ].join('\n')
}

/** What output/ still lacks for a complete delivery. */
export function missingOutputs(dir: string): string[] {
  const out = join(dir, 'output')
  const has = (n: string) => { try { return statSync(join(out, n)).size > 0 } catch { return false } }
  const miss: string[] = []
  if (!has('final.mp4')) miss.push('output/final.mp4')
  if (!has('thumbnail.jpg')) miss.push('output/thumbnail.jpg (skill yt-thumbnail, đạt check.py)')
  if (!has('description.txt')) miss.push('output/description.txt')
  else {
    let desc = ''
    try { desc = readFileSync(join(out, 'description.txt'), 'utf-8') } catch { /* unreadable */ }
    const bad = descriptionProblems(desc)
    if (bad.length) miss.push(`output/description.txt ${bad.join('; ')}: rút gọn / sửa lại (giữ phần nguồn/ghi công)`)
  }
  // the YouTube title (3.7): written with title.py and passing its hard checks (a title the human chose stands as it is)
  const title = readJson<TitleFile | null>(join(out, 'titles.json'), null)
  if (!has('title.txt') || !title?.title) miss.push('output/title.txt (title.py . set --file <candidates> --pick <n>)')
  else if (title.by !== 'human') {
    const bad = (title.check ?? []).filter((c) => !c.ok && c.hard).map((c) => c.text)
    if (bad.length) miss.push(`tiêu đề chưa đạt title.py check: ${bad.join('; ')}`)
  }
  const plan = readJson<Plan | null>(join(dir, 'work', 'plan.json'), null)
  if (plan?.chapters?.length && !has('chapters.txt')) miss.push('output/chapters.txt')
  let report = ''
  try { report = readFileSync(join(out, 'report.md'), 'utf-8') } catch { /* missing */ }
  if (!report) miss.push('output/report.md')
  else if (!DECISIONS_HEADING.test(report)) miss.push('mục "## Quyết định tự đưa ra" trong output/report.md')
  const soft = unsharpened(dir, plan)
  if (soft.length) {
    miss.push(`${soft.length} ảnh mờ trong video chưa làm nét (${soft.slice(0, 5).join(', ')}${soft.length > 5 ? ' …' : ''}): ` +
      'chạy enhance.py . run, xem các tờ trước/sau, rồi render và ghép lại')
  }
  return miss
}

/** Pictures on screen that enhance.py has not dealt with: never measured, or soft/blurry with no sharpened
 * copy, no "too degraded" verdict and no revert. Mirrors `unsharpened` in toolkit/vidcc/common.py. */
export function unsharpened(dir: string, plan: Plan | null): string[] {
  if (!plan) return []
  const used = new Set(plan.shots.map((s) => s.asset).filter(Boolean))
  const man = readJson<{ assets: Asset[] }>(join(dir, 'work', 'assets', 'manifest.json'), { assets: [] })
  return man.assets.filter((x) => used.has(x.id) && x.kind === 'image' && x.file && !x.generated && x.status !== 'rejected'
    && x.quality !== 'ok' && !x.enhanced && !x.enhance_tried && !x.enhance_reverted && existsSync(join(dir, x.file)))
    .map((x) => x.id)
}

/** Anything on disk that moves when the agent works: compared between nudges. */
function progressSig(dir: string): string {
  const files = [
    '.vidcc/state.json', '.vidcc/approvals.json', 'work/structure.json', 'work/keywords.json', 'work/plan.json',
    'work/research/queries.json', 'work/assets/manifest.json', 'work/segments/status.json', 'work/audio.json'
  ]
  const parts = files.map((f) => { try { return statSync(join(dir, f)).mtimeMs } catch { return 0 } })
  try { for (const n of readdirSync(join(dir, 'output')).sort()) parts.push(statSync(join(dir, 'output', n)).mtimeMs) } catch { /* none yet */ }
  return parts.join(',')
}

type RunEnd = (id: string, outcome: NonNullable<AutoRun['outcome']>, reason?: string) => void
const endListeners: RunEnd[] = []
/** Called once a run has ended and the project is back in guided mode (the production queue, 3.1). */
export function onRunEnd(cb: RunEnd): void { endListeners.push(cb) }

/** The production queue (and the bots' "tieptuc") starts a project: autonomous mode with a fresh run (a project that ran
 * before goes on from where it is), then the usual pre-flight and kickoff. Returns how it went:
 * 'running', or 'blocked' with the pre-flight's reason. */
export function startFromQueue(id: string): { started: boolean; reason?: string } {
  if (isAutoRunning(id)) return { started: true }
  patchMeta(id, { mode: 'auto', autoRun: undefined })
  startAuto(id)
  const run = meta(id)?.autoRun
  return run && !run.outcome ? { started: true } : { started: false, reason: run?.reason || 'không bắt đầu được' }
}

function finish(id: string, outcome: NonNullable<AutoRun['outcome']>, reason?: string): void {
  const m = meta(id)
  if (!m?.autoRun || m.autoRun.outcome) return
  patchMeta(id, { mode: 'guided', autoRun: { ...m.autoRun, outcome, endedAt: Date.now(), ...(reason ? { reason } : {}) } })
  const text = {
    delivered: 'Chế độ tự động đã xong: video và các file bàn giao đã sẵn sàng trong output/ (xem tab Bàn giao). Dự án đã về chế độ có duyệt: bạn có thể xem lại, sửa cảnh và tự tải lên.',
    failed: `Chế độ tự động dừng vì agent không làm tiếp được: ${reason}. Dự án đã về chế độ có duyệt để bạn xử lý.`,
    stalled: `Chế độ tự động dừng: ${reason}. Dự án đã về chế độ có duyệt để bạn xem và chỉ hướng cho agent.`,
    handed_over: 'Đã dừng chế độ tự động theo yêu cầu của bạn. Dự án đã về chế độ có duyệt: bạn có thể nhắn cho agent, duyệt và sửa như bình thường.',
    blocked: ''
  }[outcome]
  agent.record(id, { type: outcome === 'delivered' || outcome === 'handed_over' ? 'app' : 'error', text })
  agent.notifyAgent(id, 'Chế độ tự động đã kết thúc; dự án đã về chế độ có duyệt (project.json "mode": "guided"). Từ giờ hỏi người dùng và chờ duyệt như bình thường.')
  setTimeout(() => { for (const cb of endListeners) { try { cb(id, outcome, reason) } catch (e) { console.error(e) } } }, 0)
}

/** A turn ended (or Claude Code exited) during a run: finished, failed, or nudge the agent on. */
export function onTurnEnd(id: string): void {
  const m = meta(id)
  if (!autoRunning(m)) return
  const st = agent.agentStatus(id)
  if (st === 'limited' || st === 'working' || st === 'starting') return // the limit wait resumes it; or it already goes on
  const dir = projectDir(id)
  const state = readJson<ProjectState>(join(dir, '.vidcc', 'state.json'), { stages: {} })
  const failed = STAGES.find((s) => state.stages[s]?.status === 'failed')
  const run = m!.autoRun!
  if (failed && MATERIAL_STAGES.has(failed) && (run.materialRetries ?? 0) < MAX_MATERIAL_RETRIES) {
    const n = (run.materialRetries ?? 0) + 1
    const msg = state.stages[failed]?.message || ''
    patchMeta(id, { autoRun: { ...run, materialRetries: n, nudges: run.nudges + 1, idle: 0, sig: progressSig(dir) } })
    setTimeout(() => {
      if (!isAutoRunning(id)) return
      const now = agent.agentStatus(id)
      if (now === 'working' || now === 'starting' || now === 'limited') return
      agent.record(id, { type: 'app', text: `Chế độ tự động: không dừng vì thiếu tư liệu (${STAGE_VI[failed]}${msg ? `: ${msg}` : ''}). Nhắc agent tìm nguồn khác và tự tạo hình minh hoạ cho phần còn thiếu (lần ${n}/${MAX_MATERIAL_RETRIES}).` })
      agent.sendMessage(id, materialPrompt(failed, msg), { silent: true })
    }, NUDGE_DELAY_MS)
    return
  }
  if (failed) return finish(id, 'failed', `${STAGE_VI[failed]}: ${state.stages[failed]?.message || 'không rõ lý do'}`)
  let missing: string[] = []
  if (state.stages.deliver?.status === 'done') {
    missing = missingOutputs(dir)
    if (!missing.length) return finish(id, 'delivered')
  }
  const sig = progressSig(dir)
  const idle = sig === run.sig ? run.idle + 1 : 0
  if (idle >= MAX_IDLE_NUDGES) return finish(id, 'stalled', `agent dừng ${idle} lần liền mà không có tiến triển`)
  if (run.nudges >= MAX_NUDGES) return finish(id, 'stalled', `đã nhắc agent ${run.nudges} lần mà vẫn chưa bàn giao xong`)
  patchMeta(id, { autoRun: { ...run, nudges: run.nudges + 1, idle, sig } })
  const why = missing.length ? 'Công đoạn bàn giao đã đánh dấu xong nhưng còn thiếu file.'
    : st === 'error' || st === 'stopped' ? 'Lượt trước kết thúc với lỗi hoặc agent đã dừng.'
    : 'Lượt trước đã kết thúc nhưng video chưa bàn giao xong.'
  setTimeout(() => {
    if (!isAutoRunning(id)) return
    const now = agent.agentStatus(id)
    if (now === 'working' || now === 'starting' || now === 'limited') return
    agent.record(id, { type: 'app', text: `Chế độ tự động: nhắc agent làm tiếp (lần ${run.nudges + 1}).${missing.length ? ` Còn thiếu: ${missing.join(', ')}.` : ''}` })
    agent.sendMessage(id, continuePrompt(why, missing), { silent: true })
  }, NUDGE_DELAY_MS)
}

/** "Dừng & chuyển sang thủ công": end the run first (so the turn the stop ends is not nudged), then stop. */
export async function handover(id: string): Promise<void> {
  if (!isAutoRunning(id)) return
  finish(id, 'handed_over')
  await agent.stop(id)
}

/** Leave a blocked run: guided mode, nothing else changes. */
export function toGuided(id: string): void {
  const m = meta(id)
  if (!m || autoRunning(m)) return
  patchMeta(id, { mode: 'guided' })
}

/** At app start, after the cut-short turns resumed: a run whose turn had ended gets its nudge. */
export function afterRestart(ids: string[], resumed: string[]): void {
  for (const id of ids) if (!resumed.includes(id)) onTurnEnd(id)
}
