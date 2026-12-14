// A channel's production style (1.9): <channel>/style/ = style.json (the numbers the toolkit reads: the video's look,
// the music's palette and moods, sound effects) + guide.md (how the channel makes its videos: the agent follows it).
// It starts as a copy of a template from toolkit/styles/<id> and is the human's to change. Every project gets its own
// copy (<project>/channel/style/), which the toolkit reads (channel_style in vidcc/common.py): changing the channel
// never changes an existing project until "Cập nhật theo kênh". Channels made before styles get the base template
// (history-doc), which is what every video looked and sounded like then, with sound effects off (they did not exist).
// One template per genre (history, war, mystery, biography, nature, science, sleep, business, myth, explainer): the
// channel assistant may take another one for the draft (channel.py template).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChannelStyle, StyleTemplate } from '@shared/types'
import { skillsDir, toolkitDir } from './env'
import { templateFor } from './thumbprofile'
import { writeJson } from './projects'

export const STYLE = 'style'
export const BASE_TEMPLATE = 'history-doc'
const templates = () => join(toolkitDir(), 'styles')

export function listTemplates(): StyleTemplate[] {
  if (!existsSync(templates())) return []
  return readdirSync(templates()).filter((d) => existsSync(join(templates(), d, 'style.json'))).map((id) => {
    const st = JSON.parse(readFileSync(join(templates(), id, 'style.json'), 'utf-8')) as ChannelStyle
    return { id, name: st.name || id, description: st.description || '' }
  }).sort((a, b) => (a.id === BASE_TEMPLATE ? -1 : b.id === BASE_TEMPLATE ? 1 : a.name.localeCompare(b.name)))
}

function fromTemplate(dir: string, template: string, patch?: (st: ChannelStyle) => void): void {
  const t = join(templates(), template)
  if (!existsSync(join(t, 'style.json'))) throw new Error(`Không có mẫu phong cách “${template}”`)
  const out = join(dir, STYLE)
  mkdirSync(out, { recursive: true })
  const st = JSON.parse(readFileSync(join(t, 'style.json'), 'utf-8')) as ChannelStyle
  st.template = template
  patch?.(st)
  writeJson(join(out, 'style.json'), st)
  writeFileSync(join(out, 'guide.md'), readFileSync(join(t, 'guide.md'), 'utf-8'), 'utf-8')
}

/** A new channel's style, from the template the human picked. */
export function createChannelStyle(dir: string, template = BASE_TEMPLATE): void {
  fromTemplate(dir, template)
  applyThumbAi(dir, template)
  applyThumbGuide(dir, template)
}

/** A channel from before styles keeps making the videos it made: the base template, sound effects off. */
export function ensureChannelStyle(dir: string): boolean {
  if (existsSync(join(dir, STYLE, 'style.json'))) return false
  fromTemplate(dir, BASE_TEMPLATE, (st) => { if (st.sfx) st.sfx.enabled = false })
  return true
}

/** "Sao chép từ kênh …": the other channel's style as it is. */
export function copyChannelStyle(fromDir: string, toDir: string): void {
  const src = join(fromDir, STYLE)
  if (!existsSync(join(src, 'style.json'))) { createChannelStyle(toDir); return }
  rmSync(join(toDir, STYLE), { recursive: true, force: true })
  cpSync(src, join(toDir, STYLE), { recursive: true })
}

export function readStyle(dir: string): { style: ChannelStyle; guide: string } {
  ensureChannelStyle(dir)
  return {
    style: JSON.parse(readFileSync(join(dir, STYLE, 'style.json'), 'utf-8')) as ChannelStyle,
    guide: readFileSync(join(dir, STYLE, 'guide.md'), 'utf-8')
  }
}

export function writeStyle(dir: string, style: ChannelStyle, guide: string): void {
  mkdirSync(join(dir, STYLE), { recursive: true })
  writeJson(join(dir, STYLE, 'style.json'), style)
  writeFileSync(join(dir, STYLE, 'guide.md'), guide.trim() + '\n', 'utf-8')
}

/** Start the channel's style again from a template (the current one, or another genre). */
export function resetStyle(dir: string, template: string): void {
  rmSync(join(dir, STYLE), { recursive: true, force: true })
  fromTemplate(dir, template)
  applyThumbAi(dir, template)
  applyThumbGuide(dir, template)
}

/** The project's own copy of the channel's style (at creation and on "Cập nhật theo kênh"). */
export function copyStyleToProject(channelDir: string, projectDir: string): void {
  ensureChannelStyle(channelDir)
  const dest = join(projectDir, 'channel', STYLE)
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  cpSync(join(channelDir, STYLE), dest, { recursive: true })
  // ... and its sound-effect library (sfxlibrary.ts): lib:<id> in the project's sfx.py
  const lib = join(projectDir, 'channel', 'sfx')
  rmSync(lib, { recursive: true, force: true })
  if (existsSync(join(channelDir, 'sfx', 'library.json'))) cpSync(join(channelDir, 'sfx'), lib, { recursive: true })
  copyMusicToProject(channelDir, projectDir)
}

/** The channel's background-music library (<channel>/music/: BED-01.mp3, TEN-01 Money Trail.mp3…, optional .json next
 * to each), copied as channel/music/ where toolkit/musiclib.py reads it. The human fills the folder by hand. */
export const MUSIC = 'music'
export function copyMusicToProject(channelDir: string, projectDir: string): void {
  const dest = join(projectDir, 'channel', MUSIC)
  rmSync(dest, { recursive: true, force: true })
  if (existsSync(join(channelDir, MUSIC))) cpSync(join(channelDir, MUSIC), dest, { recursive: true })
}

/** The channel has music the project's copy lacks (files dropped in after the project was made): app start copies them. */
export function musicBehind(channelDir: string, projectDir: string): boolean {
  const names = (d: string) => { try { return readdirSync(d).sort().join('|') } catch { return '' } }
  const have = names(join(channelDir, MUSIC))
  return have !== '' && have !== names(join(projectDir, 'channel', MUSIC))
}

/** The genre's picture style for an image-generation AI (style.json "thumbnail_ai" of the template), merged into the
 * channel's thumbnail profile ("ai") when the channel takes the template: the thumbnail profile starts from the language's
 * template, which knows nothing of the genre. */
export function applyThumbAi(dir: string, template: string): void {
  const t = join(templates(), template, 'style.json')
  if (!existsSync(t)) return
  const ai = (JSON.parse(readFileSync(t, 'utf-8')) as ChannelStyle).thumbnail_ai as Record<string, unknown> | undefined
  const f = join(dir, 'thumbnail', 'style.json')
  if (!existsSync(f)) return
  const st = JSON.parse(readFileSync(f, 'utf-8')) as Record<string, unknown>
  // the language template's wording first (what a template without its own, history-doc, was written for)
  const lang = join(skillsDir(), 'yt-thumbnail', 'profiles', templateFor(String(st.language ?? 'ja')), 'style.json')
  const base = existsSync(lang) ? (JSON.parse(readFileSync(lang, 'utf-8')) as Record<string, unknown>).ai as Record<string, unknown> | undefined : undefined
  const own = Object.fromEntries(Object.entries(ai ?? {}).filter(([k]) => !k.startsWith('_')))
  if (!base && !ai) return
  st.ai = { ...(base ?? {}), ...own }
  writeJson(f, st)
}

const GENRE = '\n<!-- genre: from the production style template -->\n'
/** The genre's section of the thumbnail guide (toolkit/styles/<template>/thumbnail.md), after the language template's
 * guide; taking another template replaces it. A template without one (history-doc: the language templates were written
 * for it) removes it. */
export function applyThumbGuide(dir: string, template: string): void {
  const g = join(dir, 'thumbnail', 'guide.md')
  if (!existsSync(g)) return
  const cur = readFileSync(g, 'utf-8')
  const base = cur.includes(GENRE) ? cur.slice(0, cur.indexOf(GENRE)).trimEnd() + '\n' : cur
  const add = join(templates(), template, 'thumbnail.md')
  writeFileSync(g, existsSync(add) ? base + GENRE + '\n' + readFileSync(add, 'utf-8') : base, 'utf-8')
}

export const projectHasStyle = (projectDir: string): boolean => existsSync(join(projectDir, 'channel', STYLE, 'style.json'))
