// Optional second path for thumbnails: the skill's thumbnail stays the default; the human can
// take a prompt to another image AI, bring the picture back, and the skill puts the channel's
// text and brand on it (make.py --background) and checks it (check.py). When the human turned on
// an OpenAI-compatible image API in Settings, the app can send the same prompt + references itself.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import type { ThumbImport, ThumbPrompt, ThumbText } from '@shared/types'
import { skillsDir } from './env'
import { runPython, startAbortableJob, updateJob } from './jobs'
import { projectDir, readJson, safeJoin, writeJson } from './projects'
import { getSettings } from './settings'

const script = (name: string) => join(skillsDir(), 'yt-thumbnail', 'scripts', name)
const OUT_PROMPT = 'output/thumbnail_prompt'

/** The spec a thumbnail was made from (its .layout.json), tolerant of a moved project folder. */
function specFor(dir: string, thumb: string): string {
  const lay = readJson<{ spec?: string }>(safeJoin(dir, thumb.replace(/\.jpg$/i, '.layout.json')), {})
  if (!lay.spec) throw new Error(`${thumb} không được dựng bằng skill yt-thumbnail (thiếu .layout.json)`)
  if (existsSync(lay.spec)) return lay.spec
  const name = basename(lay.spec.replace(/\\/g, '/'))
  for (const sub of ['work', '.', 'output']) {
    const p = join(dir, sub, name)
    if (existsSync(p)) return p
  }
  throw new Error(`Không tìm thấy spec ${name} của ${thumb}`)
}

export async function thumbPrompt(id: string, thumb: string): Promise<ThumbPrompt> {
  const dir = projectDir(id)
  const spec = specFor(dir, thumb)
  const lines: string[] = []
  const ok = await runPython(id, dir, script('prompt.py'),
    [spec, '--thumb', safeJoin(dir, thumb), '--out', join(dir, OUT_PROMPT)], 'thumbnail', 'Viết prompt tạo ảnh bằng AI',
    (l) => lines.push(l))
  if (!ok) throw new Error(lines.slice(-4).join('\n') || 'prompt.py lỗi')
  const read = (f: string) => readFileSync(join(dir, OUT_PROMPT, f), 'utf8')
  const meta = JSON.parse(read('prompt.json')) as { attach: string[] }
  return { prompt: read('prompt.txt'), withText: read('prompt_with_text.txt'),
    attach: meta.attach.map((f) => `${OUT_PROMPT}/${f}`), source: thumb }
}

/** Put the channel's text + brand on a picture made by another AI, then check it. The picture gets
 * its own spec next to the original (<spec>_ai_<n>.json, with "background"), so where its subject
 * really is ("ai_subject", marked later by the agent) belongs to that picture alone. */
export async function importAiThumb(id: string, thumb: string, picture: string): Promise<ThumbImport> {
  const dir = projectDir(id)
  const spec = specFor(dir, thumb)
  mkdirSync(join(dir, 'work', 'thumb_ai'), { recursive: true })
  const taken = new Set(readdirSync(join(dir, 'output')))
  let n = 1
  while (taken.has(`thumbnail_ai_${n}.jpg`)) n++
  const src = join(dir, 'work', 'thumb_ai', `ai_${n}${extname(picture).toLowerCase() || '.png'}`)
  copyFileSync(picture, src)
  const { ai_subject: _old, ...base } = readJson<Record<string, unknown>>(spec, {})
  const own = join(dirname(spec), `${basename(spec).replace(/\.json$/i, '').replace(/_ai_\d+$/, '')}_ai_${n}.json`)
  writeJson(own, { ...base, background: relative(dirname(own), src).replace(/\\/g, '/') })
  const out = `output/thumbnail_ai_${n}.jpg`
  const errs: string[] = []
  if (!(await runPython(id, dir, script('make.py'), [own, '--out', join(dir, out)],
    'thumbnail', 'Chèn chữ lên ảnh AI', (l) => errs.push(l)))) {
    return { file: null, ok: false, report: errs.slice(-6) }
  }
  const report: string[] = []
  const ok = await runPython(id, dir, script('check.py'), [join(dir, out)], 'thumbnail', 'Kiểm tra thumbnail',
    (l) => { if (/^[✓✗!]|^KẾT QUẢ/.test(l.trim())) report.push(l.trim()) })
  return { file: out, ok, report }
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const API_SIZE = '1536x1024'          // landscape; make.py crops to 1280x720
const API_TIMEOUT = 5 * 60_000

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

/** One call to an OpenAI-compatible images endpoint; resolves with the picture's bytes. */
async function callImageApi(endpoint: 'edits' | 'generations', prompt: string, refs: string[], withSize: boolean,
  signal: AbortSignal): Promise<Buffer> {
  const s = getSettings()
  const url = `${s.imageApiBaseUrl.trim().replace(/\/+$/, '')}/images/${endpoint}`
  const headers: Record<string, string> = { authorization: `Bearer ${s.imageApiKey.trim()}` }
  let body: FormData | string
  if (endpoint === 'edits') {
    const form = new FormData()
    form.append('model', s.imageApiModel.trim())
    form.append('prompt', prompt)
    if (withSize) form.append('size', API_SIZE)
    for (const f of refs) {
      form.append('image[]', new Blob([readFileSync(f)], { type: MIME[extname(f).toLowerCase()] ?? 'image/png' }), basename(f))
    }
    body = form
  } else {
    headers['content-type'] = 'application/json'
    body = JSON.stringify({ model: s.imageApiModel.trim(), prompt, n: 1, ...(withSize ? { size: API_SIZE } : {}) })
  }
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT)]) })
  const text = await res.text()
  if (!res.ok) {
    let msg = text.slice(0, 400)
    try { msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message || msg } catch { /* not JSON */ }
    throw new ApiError(res.status, `${endpoint}: HTTP ${res.status} ${msg}`.trim())
  }
  let item: { b64_json?: string; url?: string } | undefined
  try { item = (JSON.parse(text) as { data?: { b64_json?: string; url?: string }[] }).data?.[0] } catch { /* below */ }
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64')
  if (item?.url) {
    const img = await fetch(item.url, { signal })
    if (!img.ok) throw new ApiError(img.status, `Không tải được ảnh từ ${new URL(item.url).host}: HTTP ${img.status}`)
    return Buffer.from(await img.arrayBuffer())
  }
  throw new ApiError(0, `${endpoint}: API không trả về ảnh (thiếu data[0].b64_json / url)`)
}

function pictureExt(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png'
  if (b[0] === 0xff && b[1] === 0xd8) return '.jpg'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp'
  return null
}

/** Make the picture with the image API from Settings (the no-text prompt + the reference images,
 * falling back to the prompt alone when the server takes no references), then bring it in like a
 * picture the human chose (importAiThumb). Started by a human click; the key never leaves main. */
export async function generateAiThumb(id: string, thumb: string): Promise<ThumbImport> {
  const s = getSettings()
  if (!s.imageApiEnabled) throw new Error('Chưa bật API tạo ảnh trong Cài đặt')
  if (!s.imageApiBaseUrl.trim() || !s.imageApiKey.trim() || !s.imageApiModel.trim()) {
    throw new Error('Thiếu Base URL, API key hoặc model của API tạo ảnh trong Cài đặt')
  }
  const p = await thumbPrompt(id, thumb)
  const dir = projectDir(id)
  const refs = p.attach.map((a) => safeJoin(dir, a))
  const { job, signal, end } = startAbortableJob(id, 'thumbnail', `Tạo ảnh bằng API (${s.imageApiModel.trim()})`)
  // edits takes the references; servers / models without it (404, 400, ...) get the prompt alone.
  // A size the model refuses is retried without one. Auth, quota and server errors stop at once.
  const tries: ['edits' | 'generations', boolean][] = refs.length
    ? [['edits', true], ['edits', false], ['generations', true], ['generations', false]]
    : [['generations', true], ['generations', false]]
  const errs: string[] = []
  let pic: Buffer | null = null
  let used = ''
  try {
    for (const [endpoint, withSize] of tries) {
      updateJob(id, job, { message: endpoint === 'edits' ? `Gửi prompt + ${refs.length} ảnh tham chiếu…` : 'Gửi prompt (không ảnh tham chiếu)…' })
      try {
        pic = await callImageApi(endpoint, p.prompt, refs, withSize, signal)
        used = endpoint
        break
      } catch (e) {
        if (signal.aborted) throw new Error('Đã huỷ')
        const st = e instanceof ApiError ? e.status : -1
        const msg = e instanceof Error ? (e.name === 'TimeoutError' ? `${endpoint}: quá ${API_TIMEOUT / 60_000} phút không có ảnh` : e.message) : String(e)
        errs.push(msg)
        if (st < 400 || st >= 500 || st === 401 || st === 403 || st === 429) throw new Error(msg)
      }
    }
    if (!pic) throw new Error(errs.join('\n'))
    const ext = pictureExt(pic)
    if (!ext) throw new Error('API trả về dữ liệu không phải ảnh PNG/JPG/WebP')
    const tmp = join(tmpdir(), `vidcc_api_${Date.now()}${ext}`)
    writeFileSync(tmp, pic)
    updateJob(id, job, { status: 'done', progress: 1, message: 'Đã có ảnh' })
    try {
      const res = await importAiThumb(id, thumb, tmp)
      const note = used === 'edits' ? `Tạo bằng ${s.imageApiModel.trim()} với ${refs.length} ảnh tham chiếu.`
        : `Tạo bằng ${s.imageApiModel.trim()} chỉ từ prompt${refs.length ? ' — server/model không nhận ảnh tham chiếu, nhân vật có thể khác ảnh gốc' : ''}.`
      return { ...res, note }
    } finally {
      rmSync(tmp, { force: true })
    }
  } catch (e) {
    if (job.status === 'running') updateJob(id, job, { status: 'failed', message: e instanceof Error ? e.message : String(e) })
    throw e
  } finally {
    end()
  }
}

/** The message that asks the agent to mark where the subject really is on an AI picture
 * ("ai_subject" in that picture's spec) and to re-make + re-check the thumbnail. */
export function subjectRequest(id: string, thumb: string): string {
  const dir = projectDir(id)
  const lay = readJson<{ spec?: string; background?: string | null }>(safeJoin(dir, thumb.replace(/\.jpg$/i, '.layout.json')), {})
  if (!lay.background) throw new Error(`${thumb} không phải thumbnail dựng trên ảnh AI`)
  const rel = (p: string) => relative(dir, p).replace(/\\/g, '/')
  const spec = rel(specFor(dir, thumb))
  const bg = basename(lay.background.replace(/\\/g, '/'))
  return `Khoanh nhân vật trên ảnh AI của ${thumb} (skill yt-thumbnail, mục "Re-making the picture with another AI"): ` +
    `xem ảnh work/thumb_ai/${bg}, ghi "ai_subject": [x0, y0, x1, y1] (tỉ lệ 0–1 của ảnh đó, khoanh chặt quanh nhân vật chính) ` +
    `vào ${spec}, rồi chạy lại make.py ${spec} --out ${thumb} và check.py ${thumb}. Không đổi chữ, bố cục hay ảnh; ` +
    `nếu check.py báo chữ che nhân vật hoặc nhân vật không nổi, nói rõ và đề xuất cách sửa để người dùng quyết.`
}

/** Make `thumb` the delivered output/thumbnail.jpg; the skill's original is kept as thumbnail_A.jpg. */
export function setMainThumb(id: string, thumb: string): void {
  const dir = projectDir(id)
  if (thumb === 'output/thumbnail.jpg') return
  const main = join(dir, 'output', 'thumbnail.jpg')
  const keep = join(dir, 'output', 'thumbnail_A.jpg')
  if (existsSync(main) && !existsSync(keep)) {
    copyFileSync(main, keep)
    const lay = main.replace(/\.jpg$/, '.layout.json')
    if (existsSync(lay)) copyFileSync(lay, keep.replace(/\.jpg$/, '.layout.json'))
  }
  copyFileSync(safeJoin(dir, thumb), main)
  const lay = safeJoin(dir, thumb).replace(/\.jpg$/i, '.layout.json')
  if (existsSync(lay)) copyFileSync(lay, main.replace(/\.jpg$/, '.layout.json'))
}

type Spec = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** The other thumbnails in output/ drawn from the same spec (e.g. thumbnail.jpg copied from thumbnail_B.jpg). */
function sameSpec(dir: string, spec: string, except: string): string[] {
  const out = join(dir, 'output')
  if (!existsSync(out)) return []
  return readdirSync(out).filter((f) => /\.jpg$/i.test(f) && `output/${f}` !== except).filter((f) => {
    try { return resolve(specFor(dir, `output/${f}`)) === resolve(spec) } catch { return false }
  }).map((f) => `output/${f}`)
}

/** The words of `thumb`, from its spec. */
export function thumbText(id: string, thumb: string): ThumbText {
  const dir = projectDir(id)
  const spec = specFor(dir, thumb)
  const s = readJson<Spec>(spec, {})
  const h = s.headline
  const headline = (Array.isArray(h) ? h : h ? [h] : []).map(str)
  return {
    style: s.headline || !(s.hook || s.title) ? 'headline' : 'classic',
    headline, label: str(s.label), hook: str(s.hook), title: str(s.title), title_accent: str(s.title_accent),
    by: s.text_by === 'human' ? 'human' : 'agent',
    shared: sameSpec(dir, spec, thumb)
  }
}

/** The human's words for `thumb`: written into its spec ("text_by": "human", so the agent keeps them),
 * then every thumbnail drawn from that spec is re-made (make.py) and `thumb` re-checked (check.py).
 * If make.py refuses the words, the spec goes back as it was. No agent turn is spent. */
export async function editThumbText(id: string, thumb: string, t: ThumbText): Promise<ThumbImport> {
  const dir = projectDir(id)
  const spec = specFor(dir, thumb)
  const before = readFileSync(spec, 'utf8')
  const s = JSON.parse(before) as Spec
  const clean = (v: string) => v.replace(/\s+/g, ' ').trim()
  if (t.style === 'headline') {
    const lines = t.headline.map(clean).filter(Boolean)
    if (lines.length < 1 || lines.length > 2) throw new Error('Headline cần 1–2 dòng')
    s.headline = lines
    s.label = clean(t.label)
    if (!s.label) delete s.label
  } else {
    if (!clean(t.title)) throw new Error('Tiêu đề không được để trống')
    s.hook = clean(t.hook)
    s.title = clean(t.title)
    s.title_accent = clean(t.title_accent)
    for (const k of ['hook', 'title_accent']) if (!s[k]) delete s[k]
  }
  s.text_by = 'human'
  writeJson(spec, s)
  const targets = [thumb, ...sameSpec(dir, spec, thumb)]
  const errs: string[] = []
  for (const f of targets) {
    // an AI picture's spec names its background; make.py reads it from the spec
    if (!(await runPython(id, dir, script('make.py'), [spec, '--out', safeJoin(dir, f)], 'thumbnail',
      `Dựng lại ${basename(f)} với chữ mới`, (l) => errs.push(l)))) {
      writeFileSync(spec, before, 'utf8')
      // put back what was already re-made with the refused words
      for (const g of targets.slice(0, targets.indexOf(f))) {
        await runPython(id, dir, script('make.py'), [spec, '--out', safeJoin(dir, g)], 'thumbnail', `Khôi phục ${basename(g)}`)
      }
      return { file: null, ok: false, report: errs.filter((l) => l.trim()).slice(-6) }
    }
  }
  const report: string[] = []
  const ok = await runPython(id, dir, script('check.py'), [safeJoin(dir, thumb)], 'thumbnail', 'Kiểm tra thumbnail',
    (l) => { if (/^[✓✗!]|^KẾT QUẢ/.test(l.trim())) report.push(l.trim()) })
  return { file: thumb, ok, report, note: targets.length > 1 ? `Đã dựng lại cả ${targets.slice(1).join(', ')} (cùng spec).` : undefined }
}
