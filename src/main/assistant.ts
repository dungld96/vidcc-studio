// The channel assistant (3.5 step 5). It works in <channel>/assistant/, a project-like folder (project.json with
// kind 'channel-assistant', .vidcc/ for the session, the feed, its questions as approvals) run by the same agent
// machinery as a video, with playbook/CHANNEL.md. It never touches the channel itself: it fills a draft
// (assistant/draft/, changed only through toolkit/channel.py, which records where every value came from) and the
// human reviews, edits and activates it here. Fields the human edits are theirs: channel.py turns the assistant's
// changes to them into proposals. "Tự điền" uses the same draft and review screen without the assistant.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import type { ChannelConfig, ChannelDraft, ChannelStyle, DraftCheck, DraftField, ProjectMeta, ThumbStyle } from '@shared/types'
import { CHANNEL_DEFAULTS, titleRulesOf } from '@shared/types'
import { backupChannel, channelDir, editChannel, getChannel } from './channels'
import { posix, toolEnv, toolkitDir, toolkitPython, toolkitReady, TOOLKIT_MISSING } from './env'
import { readJson, readMeta, setProjectDir, writeJson } from './projects'
import { withLock } from './locks'
import { getSettings } from './settings'
import { push } from './bus'
import { readProfile, THUMB } from './thumbprofile'
import { ensureChannelStyle, readStyle, STYLE } from './style'
import * as agent from './agent'

const pexec = promisify(execFile)
export const ASSISTANT = 'assistant'
export const FIELDS: DraftField[] = ['name', 'language', 'brief', 'notes', 'title', 'mode', 'light', 'render', 'audio',
  'brand', 'colors', 'fonts', 'text', 'layouts', 'preview', 'guide', 'look', 'music', 'sfx', 'production']
const TEXT_FIELDS: DraftField[] = ['name', 'brief', 'notes', 'brand', 'guide', 'production']
const THUMB_FIELDS: DraftField[] = ['brand', 'colors', 'fonts', 'text', 'layouts', 'preview', 'guide', 'language']

const aDir = (cid: string) => join(channelDir(cid), ASSISTANT)
const draftDir = (cid: string) => join(aDir(cid), 'draft')

export function assistantId(cid: string): string | null {
  try { return readMeta(aDir(cid))?.id ?? null } catch { return null }
}

// ------------------------------------------------------------------ the draft
function channelValues(c: ChannelConfig, style: ThumbStyle, guide: string, prod: ChannelStyle, pguide: string): Record<DraftField, unknown> {
  const d = { ...CHANNEL_DEFAULTS, ...c.defaults }
  return {
    name: c.name, language: c.language, brief: d.brief, notes: d.notes, title: titleRulesOf(c.language, d.title), mode: d.mode, light: d.light, render: d.render, audio: d.audio,
    brand: style.channel ?? '', colors: style.colors ?? {}, fonts: style.font_files ?? {}, text: style.text ?? {}, layouts: style.layouts ?? [],
    preview: style.preview ?? {}, guide, look: prod.look ?? {}, music: prod.music ?? {}, sfx: prod.sfx ?? {}, production: pguide
  }
}

function draftValues(cid: string): Record<DraftField, unknown> {
  const dd = draftDir(cid)
  const ch = readJson<Partial<ChannelConfig>>(join(dd, 'channel.json'), {}) ?? {}
  const style = readJson<ThumbStyle>(join(dd, THUMB, 'style.json'), {}) ?? {}
  let guide = '', pguide = ''
  try { guide = readFileSync(join(dd, THUMB, 'guide.md'), 'utf-8') } catch { /* none */ }
  try { pguide = readFileSync(join(dd, STYLE, 'guide.md'), 'utf-8') } catch { /* none */ }
  const prod = readJson<ChannelStyle>(join(dd, STYLE, 'style.json'), {}) ?? {}
  return channelValues({ ...(ch as ChannelConfig), defaults: { ...CHANNEL_DEFAULTS, ...(ch.defaults ?? {}) } }, style, guide, prod, pguide)
}

function liveValues(cid: string): Record<DraftField, unknown> {
  const p = readProfile(channelDir(cid))
  const s = readStyle(channelDir(cid))
  return channelValues(getChannel(cid), p.style, p.guide, s.style, s.guide)
}

const norm = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'string' ? x.trim() : x))
function pending(cid: string): boolean {
  if (!existsSync(join(draftDir(cid), 'channel.json'))) return false
  const a = draftValues(cid), b = liveValues(cid)
  return FIELDS.some((f) => norm(a[f]) !== norm(b[f]))
}

/** A fresh draft: the channel as it is. `sources`: what to record for the current values (a new channel's
 * template values are assumptions to check; an active channel's values are the human's earlier choices). */
function initDraft(cid: string, sources: 'none' | 'template' | 'current', given: { name?: boolean; language?: boolean } = {}): void {
  const c = getChannel(cid)
  const dd = draftDir(cid)
  rmSync(dd, { recursive: true, force: true })
  mkdirSync(join(dd, THUMB), { recursive: true })
  // the title rules in force are written out, so the draft has them to review (and the assistant to refine)
  writeJson(join(dd, 'channel.json'), { name: c.name, language: c.language,
    defaults: { ...CHANNEL_DEFAULTS, ...c.defaults, title: titleRulesOf(c.language, c.defaults.title) } })
  cpSync(join(channelDir(cid), THUMB), join(dd, THUMB), { recursive: true, filter: (p) => basename(p) !== 'preview' })
  ensureChannelStyle(channelDir(cid))
  cpSync(join(channelDir(cid), STYLE), join(dd, STYLE), { recursive: true })
  const prodFields: DraftField[] = ['look', 'music', 'sfx', 'production']
  const src: Record<string, { by: string; note: string }> = {}
  for (const f of FIELDS) {
    if (sources === 'current') src[f] = { by: 'user', note: 'Cấu hình hiện tại của kênh' }
    else if (sources === 'template' && !(['brief', 'notes'] as DraftField[]).includes(f)) {
      src[f] = { by: 'assumption', note: prodFields.includes(f) ? 'Mẫu phong cách đã chọn khi tạo kênh' : 'Mẫu theo ngôn ngữ kênh' }
    }
  }
  if (given.name) src.name = { by: 'user', note: 'Bạn nhập khi tạo kênh' }
  if (given.language) src.language = { by: 'user', note: 'Bạn chọn khi tạo kênh' }
  writeJson(join(dd, 'sources.json'), src)
  writeJson(join(dd, 'proposals.json'), [])
  writeJson(join(aDir(cid), 'human.json'), {})
}

/** The assistant's folder (created once) and a draft to work on (a new one when nothing is waiting to be applied). */
export function ensureWorkspace(cid: string, opts: { autoDecide?: boolean; model?: string; idea?: string; sources?: 'none' | 'template' | 'current';
  given?: { name?: boolean; language?: boolean; template?: boolean } } = {}): string {
  const dir = aDir(cid)
  mkdirSync(join(dir, '.vidcc'), { recursive: true })
  let meta = readMeta(dir)
  const c = getChannel(cid)
  if (!meta) {
    meta = {
      id: randomUUID(), name: `Trợ lý kênh ${c.name}`, brief: '', createdAt: Date.now(), source: { kind: 'local', path: '' }, mode: 'guided',
      kind: 'channel-assistant', assistant: { channelId: cid, autoDecide: false }, import: { status: 'done', at: Date.now() },
      agentKind: getSettings().agentKind
    } satisfies ProjectMeta
  }
  meta = {
    ...meta, name: `Trợ lý kênh ${c.name}`,
    assistant: { channelId: cid, autoDecide: opts.autoDecide ?? meta.assistant?.autoDecide ?? false,
      // a new channel whose production style the human left to the assistant ("Để trợ lý chọn"): channel.py template
      pickTemplate: opts.given ? opts.given.template === false : meta.assistant?.pickTemplate },
    ...(opts.model !== undefined ? { model: opts.model || undefined } : {}),
    ...(opts.idea !== undefined ? { brief: opts.idea } : {})
  }
  writeJson(join(dir, 'project.json'), meta)
  setProjectDir(meta.id, dir)
  if (!existsSync(join(draftDir(cid), 'channel.json')) || !pending(cid)) {
    initDraft(cid, opts.sources ?? (c.status === 'draft' ? 'none' : 'current'), opts.given)
  }
  return meta.id
}

/** Start (or talk to) the assistant: the kickoff the first time, else the human's request as a message. */
export function startAssistant(cid: string, opts: { idea: string; autoDecide?: boolean; model?: string; given?: { name?: boolean; language?: boolean; template?: boolean } }): string {
  const id = ensureWorkspace(cid, { ...opts, sources: getChannel(cid).status === 'draft' ? 'none' : 'current' })
  const started = existsSync(join(aDir(cid), '.vidcc', 'session.json'))
  agent.sendMessage(id, started ? opts.idea : agent.kickoffPrompt(id))
  return id
}

// ------------------------------------------------------------------ toolkit/channel.py
async function channelPy(cid: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  if (!toolkitReady()) throw new Error(TOOLKIT_MISSING)
  const dir = aDir(cid)
  try {
    const r = await pexec(toolkitPython(), [join(toolkitDir(), 'channel.py'), dir, ...args],
      { cwd: dir, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true, timeout: 120000, maxBuffer: 8 << 20 })
    return { code: 0, stdout: r.stdout, stderr: r.stderr }
  } catch (e) {
    const x = e as { code?: number; stdout?: string; stderr?: string; message: string }
    if (typeof x.code !== 'number') throw new Error(x.message)
    if (x.code !== 1 && x.code !== 3) throw new Error(lastLine(x.stderr || x.stdout || x.message))
    return { code: x.code, stdout: x.stdout ?? '', stderr: x.stderr ?? '' }
  }
}

const lastLine = (s: string) => s.trim().split('\n').pop()?.trim() || s.trim()

function event<T>(stdout: string, kind: string): T | null {
  for (const l of stdout.split('\n').reverse()) {
    if (!l.startsWith('@@vidcc ')) continue
    try { const j = JSON.parse(l.slice(8)); if (j.kind === kind) return j as T } catch { /* other line */ }
  }
  return null
}

/** null only without the toolkit; a check that failed is a problem that says why (e.g. a draft file broken by hand). */
async function runCheck(cid: string): Promise<DraftCheck | null> {
  if (!toolkitReady()) return null
  const failed = (why: string): DraftCheck => ({ ok: false, missing: [], problems: [{ field: 'channel.py check', text: `không chạy được: ${why}` }], assumed: [], proposals: 0 })
  try {
    const r = await channelPy(cid, ['check'])
    return event<DraftCheck>(r.stdout, 'channel_check') ?? failed(lastLine(r.stderr || r.stdout) || 'không rõ lý do')
  } catch (e) { return failed((e as Error).message) }
}

function assertIdle(cid: string): void {
  const id = assistantId(cid)
  const st = id ? agent.agentStatus(id) : 'stopped'
  if (st === 'working' || st === 'starting') throw new Error('Trợ lý đang làm việc trên bản nháp. Chờ trợ lý xong lượt này (hoặc bấm “Dừng lượt này”) rồi sửa.')
}

export async function draftView(cid: string): Promise<ChannelDraft | null> {
  const id = assistantId(cid)
  if (!id || !existsSync(join(draftDir(cid), 'channel.json'))) return null
  const dd = draftDir(cid)
  let research = ''
  try { research = readFileSync(join(aDir(cid), 'research.md'), 'utf-8') } catch { /* none yet */ }
  const human = Object.keys(readJson<Record<string, unknown>>(join(aDir(cid), 'human.json'), {}) ?? {}) as DraftField[]
  return {
    assistantId: id,
    values: draftValues(cid),
    sources: readJson(join(dd, 'sources.json'), {}) ?? {},
    human,
    proposals: readJson(join(dd, 'proposals.json'), []) ?? [],
    preview: readJson(join(dd, 'preview.json'), null),
    check: await runCheck(cid),
    research,
    pending: pending(cid),
    fonts: readProfile(dd).fonts
  }
}

/** The human's edit in the review screen: theirs from now on (the assistant only proposes changes to it). */
export async function saveDraftField(cid: string, field: DraftField, value: unknown): Promise<void> {
  assertIdle(cid)
  if (!FIELDS.includes(field)) throw new Error(`Mục không hợp lệ: ${field}`)
  const args = ['set', field, '--by', 'human']
  if (TEXT_FIELDS.includes(field)) {
    const tmp = join(aDir(cid), '.vidcc', `edit_${field}.txt`)
    writeFileSync(tmp, String(value ?? ''), 'utf-8')
    if (field === 'brand' && !String(value ?? '').trim()) args.push('--value', '""')
    else args.push('--file', tmp)
  } else {
    // objects are merged by channel.py: send the removed keys as null so the human's value is exactly what they see
    const before = draftValues(cid)[field]
    let v = value
    if (v && typeof v === 'object' && !Array.isArray(v) && before && typeof before === 'object') {
      v = { ...Object.fromEntries(Object.keys(before as object).map((k) => [k, null])), ...(v as object) }
    }
    args.push('--value', JSON.stringify(v))
  }
  await channelPy(cid, args)
  // a thumbnail field changed: the sample thumbnails are re-made, so the check stays current without another click
  if (THUMB_FIELDS.includes(field)) await channelPy(cid, ['preview']).catch(() => undefined)
  noteToAssistant(cid, `Người dùng đã sửa tay mục "${field}" trong bản nháp kênh (giờ là của người dùng: chỉ đề xuất nếu muốn đổi).`)
  push({ kind: 'channels-changed' })
}

/** "Giữ nguyên": the human looked at a value (e.g. an assumption) and keeps it. */
export async function confirmDraftField(cid: string, field: DraftField): Promise<void> {
  assertIdle(cid)
  await channelPy(cid, ['keep', field, '--by', 'human', '--note', 'Bạn đã xem và giữ'])
  // keeping the language brings the thumbnail profile to it (channel.py): the sample thumbnails follow
  if (field === 'language') await channelPy(cid, ['preview']).catch(() => undefined)
  push({ kind: 'channels-changed' })
}

export async function resolveProposal(cid: string, field: DraftField, accept: boolean): Promise<void> {
  assertIdle(cid)
  const dir = aDir(cid)
  const file = join(dir, 'draft', 'proposals.json')
  const prop = (readJson<ChannelDraft['proposals']>(file, []) ?? []).find((p) => p.field === field)
  if (!prop) return
  if (accept) await saveDraftField(cid, field, prop.value)   // the human chose it: theirs now
  else {
    withLock(dir, 'draft', () => writeJson(file, (readJson<ChannelDraft['proposals']>(file, []) ?? []).filter((p) => p.field !== field)))
    noteToAssistant(cid, `Người dùng đã bỏ đề xuất của bạn cho mục "${field}".`)
  }
  push({ kind: 'channels-changed' })
}

export async function previewDraft(cid: string): Promise<void> {
  assertIdle(cid)
  await channelPy(cid, ['preview'])
  push({ kind: 'channels-changed' })
}

function noteToAssistant(cid: string, text: string): void {
  const id = assistantId(cid)
  if (id && existsSync(join(aDir(cid), '.vidcc', 'session.json'))) agent.notifyAgent(id, text)
}

// ------------------------------------------------------------------ activating
/** "Kích hoạt kênh" / "Áp dụng vào kênh": only a complete draft (channel.py check), only by the human. */
export async function applyDraft(cid: string): Promise<void> {
  assertIdle(cid)
  const chk = await runCheck(cid)
  if (!chk) throw new Error('Không chạy được bước kiểm tra bản nháp (channel.py check).')
  if (!chk.ok) throw new Error(`Bản nháp chưa đủ: ${[...chk.missing, ...chk.problems].map((x) => x.text).slice(0, 6).join('; ')}`)
  const dd = draftDir(cid)
  const v = draftValues(cid)
  const wasDraft = getChannel(cid).status === 'draft'
  editChannel(cid, (c, dir) => {
    backupChannel(dir)
    c.name = String(v.name)
    c.language = String(v.language)
    c.defaults = { ...CHANNEL_DEFAULTS, ...(readJson<Partial<ChannelConfig>>(join(dd, 'channel.json'), {})?.defaults ?? {}) }
    const live = join(dir, THUMB)
    for (const n of readdirSync(join(dd, THUMB))) {
      if (n === 'preview') continue
      rmSync(join(live, n), { recursive: true, force: true })
      cpSync(join(dd, THUMB, n), join(live, n), { recursive: true })
    }
    if (existsSync(join(dd, STYLE, 'style.json'))) {     // the production style (1.9)
      rmSync(join(dir, STYLE), { recursive: true, force: true })
      cpSync(join(dd, STYLE), join(dir, STYLE), { recursive: true })
    }
    c.status = 'active'
    c.rev = (c.rev ?? 1) + 1   // the thumbnail profile and the notes may have changed: projects offer "Cập nhật theo kênh"
  })
  noteToAssistant(cid, wasDraft ? 'Người dùng đã kích hoạt kênh với bản nháp hiện tại.' : 'Người dùng đã áp dụng bản nháp vào kênh.')
  push({ kind: 'channels-changed' })
}

/** "Tự điền": the same draft and review screen, no assistant; the template's values are assumptions to check. */
export function startManual(cid: string): string {
  return ensureWorkspace(cid, { sources: 'template' })
}

export const assistantPath = (cid: string) => posix(aDir(cid))
