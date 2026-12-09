// A channel's thumbnail profile (3.5 step 2): <channel>/thumbnail/ = style.json (look, fonts, limits, the brand
// mark, image-AI wording) + guide.md (how the channel writes its headlines) + fonts/ (its own font files, if any)
// + examples/. It starts as a copy of the skill's template for the channel's language
// (skills/yt-thumbnail/profiles/<ja|en>) and is the human's to change. Every project gets its own copy
// (<project>/channel/thumbnail/), which the skill's scripts read: changing the channel never changes how an
// existing project's thumbnails look until "Cập nhật theo kênh".
import { execFile } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ThumbCheckLine, ThumbPreview, ThumbProfile, ThumbStyle } from '@shared/types'
import { skillsDir, toolEnv, toolkitPython, toolkitReady, TOOLKIT_MISSING } from './env'
import { writeJson } from './projects'

const pexec = promisify(execFile)
export const THUMB = 'thumbnail'
const skill = () => join(skillsDir(), 'yt-thumbnail')
const templates = () => join(skill(), 'profiles')

/** The template a language starts from: Japanese for CJK, English (Latin fonts with every Vietnamese diacritic) otherwise. */
export const templateFor = (language: string): 'ja' | 'en' => (['ja', 'zh', 'ko'].includes(language) ? 'ja' : 'en')

/** Fonts the app ships (toolkit/fonts), by the name a profile uses. */
export const BUNDLED_FONTS: [string, string][] = [
  ['noto-sans-jp', 'Noto Sans JP Bold (tiếng Nhật)'], ['noto-serif-jp', 'Noto Serif JP Bold (tiếng Nhật)'],
  ['be-vietnam-pro', 'Be Vietnam Pro ExtraBold (Latin, đủ dấu tiếng Việt)'], ['noto-serif', 'Noto Serif Bold (Latin, đủ dấu tiếng Việt)']
]

function fromTemplate(dir: string, brand: string, language: string, withExamples: boolean): void {
  const t = join(templates(), templateFor(language))
  const out = join(dir, THUMB)
  mkdirSync(out, { recursive: true })
  const st = JSON.parse(readFileSync(join(t, 'style.json'), 'utf-8')) as ThumbStyle
  st.channel = brand
  st.language = language
  writeJson(join(out, 'style.json'), st)
  copyFileSync(join(t, 'guide.md'), join(out, 'guide.md'))
  if (withExamples && existsSync(join(t, 'examples')) && !existsSync(join(out, 'examples'))) {
    cpSync(join(t, 'examples'), join(out, 'examples'), { recursive: true })
  }
}

/** A channel without a profile gets one from its language's template, with its name as the brand mark.
 * `examples`: also the template's example thumbnails (the channel the Japanese template was made for). */
export function ensureChannelProfile(dir: string, name: string, language: string, examples = false): boolean {
  if (existsSync(join(dir, THUMB, 'style.json'))) return false
  fromTemplate(dir, name, language, examples)
  return true
}

/** A new channel that starts from another channel's profile ("Sao chép từ kênh …"): everything but the
 * previews, with the new channel's name as its brand mark. */
export function copyChannelProfile(fromDir: string, toDir: string, brand: string): void {
  const src = join(fromDir, THUMB)
  if (!existsSync(join(src, 'style.json'))) throw new Error('Kênh nguồn chưa có hồ sơ thumbnail')
  const dest = join(toDir, THUMB)
  rmSync(dest, { recursive: true, force: true })
  cpSync(src, dest, { recursive: true, filter: (p) => basename(p) !== 'preview' })
  const st = JSON.parse(readFileSync(join(dest, 'style.json'), 'utf-8')) as ThumbStyle
  st.channel = brand
  writeJson(join(dest, 'style.json'), st)
}

/** "Dùng mẫu …": style.json and guide.md start again from the language's template (the brand mark stays). */
export function resetChannelProfile(dir: string, language: string): void {
  const brand = readProfile(dir).style.channel ?? ''
  fromTemplate(dir, String(brand), language, false)
}

export function readProfile(dir: string): ThumbProfile {
  const d = join(dir, THUMB)
  const style = JSON.parse(readFileSync(join(d, 'style.json'), 'utf-8')) as ThumbStyle
  let guide = ''
  try { guide = readFileSync(join(d, 'guide.md'), 'utf-8') } catch { /* none */ }
  let own: string[] = []
  try { own = readdirSync(join(d, 'fonts')).filter((n) => /\.(ttf|otf|ttc)$/i.test(n)).map((n) => `fonts/${n}`) } catch { /* none */ }
  return { style, guide, fonts: [...BUNDLED_FONTS.map(([v, label]) => ({ value: v, label })), ...own.map((v) => ({ value: v, label: `${basename(v)} (font của kênh)` }))] }
}

/** Written by the caller under the channel's lock. */
export function writeProfile(dir: string, style: ThumbStyle, guide: string): void {
  validate(style)
  const d = join(dir, THUMB)
  mkdirSync(d, { recursive: true })
  writeJson(join(d, 'style.json'), style)
  const tmp = join(d, `guide.md.${process.pid}.tmp`)
  writeFileSync(tmp, guide, 'utf-8')
  rmSync(join(d, 'guide.md'), { force: true })
  cpSync(tmp, join(d, 'guide.md'))
  rmSync(tmp, { force: true })
}

const HEX = /^#[0-9a-f]{6}$/i
export function validate(st: ThumbStyle): void {
  const need = ['canvas', 'colors', 'fonts', 'sizes', 'image', 'rules', 'headline', 'text', 'font_files']
  const miss = need.filter((k) => !(k in st))
  if (miss.length) throw new Error(`style.json thiếu mục: ${miss.join(', ')}`)
  const bad = Object.entries(st.colors ?? {}).filter(([k, v]) => !k.startsWith('_') && !HEX.test(String(v))).map(([k]) => k)
  if (bad.length) throw new Error(`Màu không hợp lệ (cần dạng #RRGGBB): ${bad.join(', ')}`)
  const t = st.text ?? {}
  if (t.count !== 'chars' && t.count !== 'words') throw new Error('Cách đếm chữ phải là "chars" hoặc "words"')
  for (const k of ['headline_max', 'line_max', 'label_max']) {
    if (!(Number(t[k]) > 0)) throw new Error(`Giới hạn chữ “${k}” phải là số dương`)
  }
  const layouts = st.layouts ?? []
  if (!Array.isArray(layouts) || !layouts.length) throw new Error('Cần dùng ít nhất một bố cục')
}

/** A font file of the channel's own, copied into thumbnail/fonts/; the profile names it "fonts/<file>". */
export function addProfileFont(dir: string, src: string): string {
  const d = join(dir, THUMB, 'fonts')
  mkdirSync(d, { recursive: true })
  const name = basename(src).replace(/[^\w.\- ]+/g, '_')
  if (!/\.(ttf|otf|ttc)$/i.test(extname(name))) throw new Error('Chỉ nhận file font .ttf, .otf hoặc .ttc')
  copyFileSync(src, join(d, name))
  return `fonts/${name}`
}

/** The project's own copy of the channel's profile (at creation and on "Cập nhật theo kênh"). */
export function copyProfileToProject(channelDir: string, projectDir: string): void {
  const src = join(channelDir, THUMB)
  if (!existsSync(join(src, 'style.json'))) return
  const dest = join(projectDir, 'channel', THUMB)
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  cpSync(src, dest, { recursive: true, filter: (p) => basename(p) !== 'preview' })
}

export const projectHasProfile = (projectDir: string): boolean => existsSync(join(projectDir, 'channel', THUMB, 'style.json'))

// ------------------------------------------------------------------ preview
/** Thumbnails made with the profile from the skill's sample pictures and the profile's sample words
 * ("preview"), checked with check.py: what the channel's thumbnails will look like, before any video. */
export async function previewProfile(dir: string): Promise<ThumbPreview> {
  if (!toolkitReady()) throw new Error(TOOLKIT_MISSING)
  const st = readProfile(dir).style
  const out = join(dir, THUMB, 'preview')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const src = join(skill(), 'profiles', 'ja', 'examples', 'src')
  const words = { headline: st.preview?.headline ?? ['Headline', 'Punch'], label: st.preview?.label ?? '' }
  const layouts = (st.layouts ?? ['left']) as string[]
  const specs: Record<string, unknown>[] = [
    { layout: layouts.includes('left') ? 'left' : layouts[0], image: join(src, 'matsuyama_painting.jpg'), subject: [0.05, 0.0, 0.95, 0.75], mood: 'neutral', ...words }
  ]
  if (layouts.includes('split')) {
    specs.push({ layout: 'split', image: join(src, 'togo_painting.jpg'), subject: [0.12, 0.02, 0.92, 0.62], mood: 'victory',
      image2: join(src, 'matsuyama_painting.jpg'), subject2: [0.05, 0.0, 0.95, 0.75], mood2: 'tragic', ...words })
  }
  const style = join(dir, THUMB, 'style.json')
  const res: ThumbPreview = { images: [] }
  for (const spec of specs) {
    const name = String(spec.layout)
    const specFile = join(out, `${name}.json`)
    writeJson(specFile, spec)
    const img = join(out, `${name}.jpg`)
    try {
      await pexec(toolkitPython(), [join(skill(), 'scripts', 'make.py'), specFile, '--out', img, '--style', style],
        { env: toolEnv(), windowsHide: true, timeout: 60000 })
    } catch (e) {
      const err = e as { stderr?: string; stdout?: string; message: string }
      throw new Error(`make.py (${name}): ${(err.stderr || err.stdout || err.message).trim().split('\n').pop()}`)
    }
    let stdout = ''
    try {
      stdout = (await pexec(toolkitPython(), [join(skill(), 'scripts', 'check.py'), img, '--style', style],
        { env: toolEnv(), windowsHide: true, timeout: 60000 })).stdout
    } catch (e) { stdout = (e as { stdout?: string }).stdout ?? '' }
    // the facts checks are about a video's subtitles, not about the profile
    const lines: ThumbCheckLine[] = stdout.split('\n').filter((l) => /^[✓✗!] /.test(l) && !/^. (Con số trong headline|Facts có trong)/.test(l))
      .map((l) => ({ ok: l[0] === '✓', hard: l[0] === '✗', text: l.slice(2) }))
    res.images.push({ layout: name, file: `${THUMB}/preview/${name}.jpg`, check: lines })
  }
  return res
}
