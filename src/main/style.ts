// A channel's production style (1.9): <channel>/style/ = style.json (the numbers the toolkit reads: the video's look,
// the music's palette and moods, sound effects) + guide.md (how the channel makes its videos: the agent follows it).
// It starts as a copy of a template from toolkit/styles/<id> and is the human's to change. Every project gets its own
// copy (<project>/channel/style/), which the toolkit reads (channel_style in vidcc/common.py): changing the channel
// never changes an existing project until "Cập nhật theo kênh". Channels made before styles get the base template
// (history-doc), which is what every video looked and sounded like then, with sound effects off (they did not exist).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChannelStyle, StyleTemplate } from '@shared/types'
import { toolkitDir } from './env'
import { writeJson } from './projects'

export const STYLE = 'style'
export const BASE_TEMPLATE = 'history-doc'
const templates = () => join(toolkitDir(), 'styles')

export function listTemplates(): StyleTemplate[] {
  if (!existsSync(templates())) return []
  return readdirSync(templates()).filter((d) => existsSync(join(templates(), d, 'style.json'))).map((id) => {
    const st = JSON.parse(readFileSync(join(templates(), id, 'style.json'), 'utf-8')) as ChannelStyle
    return { id, name: st.name || id }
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
}

/** The project's own copy of the channel's style (at creation and on "Cập nhật theo kênh"). */
export function copyStyleToProject(channelDir: string, projectDir: string): void {
  ensureChannelStyle(channelDir)
  const dest = join(projectDir, 'channel', STYLE)
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  cpSync(join(channelDir, STYLE), dest, { recursive: true })
}

export const projectHasStyle = (projectDir: string): boolean => existsSync(join(projectDir, 'channel', STYLE, 'style.json'))
