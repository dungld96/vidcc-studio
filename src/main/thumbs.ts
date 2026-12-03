// Optional second path for thumbnails: the skill's thumbnail stays the default; the human can
// take a prompt to another image AI, bring the picture back, and the skill puts the channel's
// text and brand on it (make.py --background) and checks it (check.py).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ThumbImport, ThumbPrompt } from '@shared/types'
import { skillsDir } from './env'
import { runPython } from './jobs'
import { projectDir, readJson, safeJoin } from './projects'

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

/** Put the channel's text + brand on a picture made by another AI, then check it. */
export async function importAiThumb(id: string, thumb: string, picture: string): Promise<ThumbImport> {
  const dir = projectDir(id)
  const spec = specFor(dir, thumb)
  mkdirSync(join(dir, 'work', 'thumb_ai'), { recursive: true })
  const taken = new Set(readdirSync(join(dir, 'output')))
  let n = 1
  while (taken.has(`thumbnail_ai_${n}.jpg`)) n++
  const src = join(dir, 'work', 'thumb_ai', `ai_${n}${extname(picture).toLowerCase() || '.png'}`)
  copyFileSync(picture, src)
  const out = `output/thumbnail_ai_${n}.jpg`
  const errs: string[] = []
  if (!(await runPython(id, dir, script('make.py'), [spec, '--background', src, '--out', join(dir, out)],
    'thumbnail', 'Chèn chữ lên ảnh AI', (l) => errs.push(l)))) {
    return { file: null, ok: false, report: errs.slice(-6) }
  }
  const report: string[] = []
  const ok = await runPython(id, dir, script('check.py'), [join(dir, out)], 'thumbnail', 'Kiểm tra thumbnail',
    (l) => { if (/^[✓✗!]|^KẾT QUẢ/.test(l.trim())) report.push(l.trim()) })
  return { file: out, ok, report }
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
