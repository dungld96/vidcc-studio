// Channels (3.5): the workspace between the app and its projects. A channel is a folder in the projects root,
// <projectsRoot>/<channel>/channel.json, holding what is the channel's own (name, language, intro/outro library
// and the clips picked for new projects) and the folders of its projects. Files are the source of truth: the
// whole channel moves to another machine by copying one folder. A project copies what it uses when it is
// created (project.json "channel", "intro", "outro"), so changing the channel never changes an existing
// project until the human asks for it ("Cập nhật theo kênh").
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { CHANNEL_DEFAULTS, snapshotOf, titleRulesOf, titleRulesProblem } from '@shared/types'
import type { ChannelClipRef, ChannelConfig, ChannelDefaults, ChannelEdits, ChannelStyle, ChannelSummary, ProjectMeta, StockClip, StockClipEntry, StockKind, ThumbStyle } from '@shared/types'
import { getSettings, saveSettings } from './settings'
import { push } from './bus'
import { withLock } from './locks'
import { copyOne } from './copy'
import * as thumb from './thumbprofile'
import * as style from './style'
import * as google from './google'
import {
  freeDir, isChannelDir, listProjects, readJson, readJsonStrict, readMeta, setProjectDir, writeJson
} from './projects'

const CLIPS = 'clips'
const channelFile = (dir: string) => join(dir, 'channel.json')

// ------------------------------------------------------------------ reading
const dirs = new Map<string, string>()

function readChannel(dir: string): ChannelConfig | null {
  const c = readJson<Partial<ChannelConfig> | null>(channelFile(dir), null)
  if (!c?.id) return null
  const base: Omit<ChannelConfig, 'id' | 'name' | 'createdAt' | 'updatedAt'> = {
    clips: [], defaultIntro: null, defaultOutro: null, rev: 1, status: 'active', language: 'en', defaults: CHANNEL_DEFAULTS, driveFolder: null
  }
  const out = { ...base, name: c.id, createdAt: 0, updatedAt: 0, ...c } as ChannelConfig
  out.defaults = { ...CHANNEL_DEFAULTS, ...(c.defaults ?? {}) }
  return out
}

export function listChannels(): ChannelSummary[] {
  const root = getSettings().projectsRoot
  if (!existsSync(root)) return []
  const counts = new Map<string, number>()
  for (const p of listProjects()) if (p.channelId) counts.set(p.channelId, (counts.get(p.channelId) ?? 0) + 1)
  const out: ChannelSummary[] = []
  for (const name of readdirSync(root)) {
    const dir = join(root, name)
    if (!isChannelDir(dir)) continue
    const c = readChannel(dir)
    if (!c) continue
    // channels from before 3.5 step 2 (the migrated one gets the examples it was made with)
    try { thumb.ensureChannelProfile(dir, c.name, c.language, c.name === LEGACY_CHANNEL.name) } catch (e) { console.warn('thumbnail profile', dir, e) }
    dirs.set(c.id, dir)
    out.push({ ...c, dir, projects: counts.get(c.id) ?? 0, googleOwn: google.isConnected(c.id) })
  }
  return out.sort((a, b) => a.createdAt - b.createdAt)
}

export function channelDir(id: string): string {
  const d = dirs.get(id)
  if (d && existsSync(channelFile(d))) return d
  listChannels()
  const d2 = dirs.get(id)
  if (!d2) throw new Error('Không tìm thấy kênh (thư mục kênh đã bị xoá hoặc di chuyển?)')
  return d2
}

export function getChannel(id: string): ChannelConfig {
  const c = readChannel(channelDir(id))
  if (!c) throw new Error('Không đọc được channel.json của kênh')
  return c
}

// ------------------------------------------------------------------ writing
/** Read-modify-write of channel.json under the channel's lock (one writer at a time, like a project's files). */
export function editChannel<T>(id: string, fn: (c: ChannelConfig, dir: string) => T): T {
  const dir = channelDir(id)
  const r = withLock(dir, 'channel', () => {
    const c = readJsonStrict<ChannelConfig | null>(channelFile(dir), null)
    if (!c) throw new Error('Không đọc được channel.json của kênh')
    c.defaults = { ...CHANNEL_DEFAULTS, ...(c.defaults ?? {}) }
    const copied = () => JSON.stringify({ name: c.name, language: c.language, notes: c.defaults.notes.trim(), title: titleRulesOf(c.language, c.defaults.title) })
    const before = copied()
    const out = fn(c, dir)
    if (copied() !== before) c.rev = (c.rev ?? 1) + 1   // what projects copy
    c.updatedAt = Date.now()
    writeJson(channelFile(dir), c)
    return out
  })
  push({ kind: 'channels-changed' })
  return r
}

/** `draft`: made by the channel assistant or "Tự điền" (3.5 step 5): no project until the human activates it. */
/** `template`: the production style's template (toolkit/styles); null = a channel from before styles (the migration),
 * which keeps making the videos it made. */
export function createChannel(input: { name: string; language: string; examples?: boolean; profileFrom?: string | null; draft?: boolean;
  template?: string | null }): ChannelConfig {
  const name = input.name.trim()
  if (!name) throw new Error('Đặt tên kênh')
  if (!/^[a-z]{2}$/.test(input.language)) throw new Error('Chọn ngôn ngữ của kênh')
  if (listChannels().some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`Đã có kênh tên “${name}”`)
  const root = getSettings().projectsRoot
  mkdirSync(root, { recursive: true })
  const dir = freeDir(root, name, 'channel')
  mkdirSync(join(dir, CLIPS), { recursive: true })
  const now = Date.now()
  const c: ChannelConfig = {
    id: randomUUID(), name, language: input.language || 'en', createdAt: now, updatedAt: now, rev: 1, status: input.draft ? 'draft' : 'active',
    clips: [], defaultIntro: null, defaultOutro: null, defaults: { ...CHANNEL_DEFAULTS }, driveFolder: null
  }
  if (input.profileFrom) {   // a copy of another channel starts with its defaults and Drive folder too
    const src = getChannel(input.profileFrom)
    c.defaults = { ...src.defaults }
    c.driveFolder = src.driveFolder
  }
  writeJson(channelFile(dir), c)
  if (input.profileFrom) thumb.copyChannelProfile(channelDir(input.profileFrom), dir, name)
  else thumb.ensureChannelProfile(dir, name, c.language, input.examples)
  if (input.profileFrom) style.copyChannelStyle(channelDir(input.profileFrom), dir)
  else if (input.template === null) style.ensureChannelStyle(dir)
  else style.createChannelStyle(dir, input.template || style.BASE_TEMPLATE)
  dirs.set(c.id, dir)
  if (!getSettings().currentChannel) saveSettings({ currentChannel: c.id })
  push({ kind: 'channels-changed' })
  return c
}

/** Name and language. The folder keeps its name: renaming never moves the projects. */
export function updateChannel(id: string, patch: Partial<Pick<ChannelConfig, 'name' | 'language'>>): ChannelConfig {
  const name = patch.name?.trim()
  if (patch.name !== undefined && !name) throw new Error('Tên kênh không được để trống')
  if (name && listChannels().some((c) => c.id !== id && c.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`Đã có kênh tên “${name}”`)
  return editChannel(id, (c) => {
    if (name) c.name = name
    if (patch.language) c.language = patch.language
    return { ...c }
  })
}

const VERSIONS_KEPT = 20

/** The channel as it was, before an activation or a save replaces it: <channel>/versions/<time>/. */
export function backupChannel(dir: string): void {
  const v = join(dir, 'versions', new Date().toISOString().replace(/[:.]/g, '-'))
  mkdirSync(v, { recursive: true })
  if (existsSync(join(dir, 'channel.json'))) cpSync(join(dir, 'channel.json'), join(v, 'channel.json'))
  if (existsSync(join(dir, thumb.THUMB))) {
    cpSync(join(dir, thumb.THUMB), join(v, thumb.THUMB), { recursive: true, filter: (p) => !['preview', 'examples'].includes(basename(p)) })
  }
  if (existsSync(join(dir, style.STYLE))) cpSync(join(dir, style.STYLE), join(v, style.STYLE), { recursive: true })
  const all = readdirSync(join(dir, 'versions')).sort()
  for (const old of all.slice(0, Math.max(0, all.length - VERSIONS_KEPT))) rmSync(join(dir, 'versions', old), { recursive: true, force: true })
}

/** What new projects start with, and the Drive folder deliveries go to (3.5 step 4). */
export function updateChannelDefaults(id: string, patch: { defaults?: Partial<ChannelDefaults>; driveUrl?: string | null }): ChannelConfig {
  let drive: ChannelConfig['driveFolder'] | undefined
  if (patch.driveUrl !== undefined) {
    const url = (patch.driveUrl ?? '').trim()
    if (!url) drive = null
    else {
      const folderId = google.parseFolderId(url)
      if (!folderId) throw new Error('Link thư mục Google Drive không hợp lệ')
      drive = { folderId, url }
    }
  }
  return editChannel(id, (c, dir) => {
    backupChannel(dir)
    if (patch.defaults) {
      const d = { ...c.defaults, ...patch.defaults }
      if (d.mode !== 'guided' && d.mode !== 'auto') throw new Error('Cách làm không hợp lệ')
      if (d.title) {
        const bad = titleRulesProblem(titleRulesOf(c.language, d.title))
        if (bad) throw new Error(bad)
      }
      c.defaults = d
    }
    if (drive !== undefined) c.driveFolder = drive
    return { ...c }
  })
}

/** "Lấy từ dự án": a project's video and audio settings as the channel's defaults (the human saves them). */
export function defaultsFromProject(projectDir: string): Pick<ChannelDefaults, 'render' | 'audio'> {
  const r = readJson<Record<string, unknown>>(join(projectDir, 'work', 'render.json'), {}) ?? {}
  const a = readJson<Record<string, unknown>>(join(projectDir, 'work', 'audio.json'), {}) ?? {}
  const pick = <T extends object>(o: Record<string, unknown>, keys: string[]) =>
    Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]])) as T
  const audio = pick<ChannelDefaults['audio']>(a, ['music', 'mood', 'level_db', 'duck_db', 'chapter_accents'])
  return { render: pick<ChannelDefaults['render']>(r, ['subtitles', 'sub_size', 'grain', 'crossfade']), audio }
}

/** A new project's own files from the channel's defaults: work/render.json, work/audio.json (only the keys the
 * channel sets: the agent picks the rest, e.g. the music's mood), channel/notes.md and channel/title.json. */
export function applyDefaultsToProject(projectDir: string, channelId: string): void {
  const c = getChannel(channelId)
  const d = c.defaults
  if (Object.keys(d.render).length) writeJson(join(projectDir, 'work', 'render.json'), d.render)
  if (Object.keys(d.audio).length) writeJson(join(projectDir, 'work', 'audio.json'), d.audio)
  writeProjectNotes(projectDir, d.notes)
  writeProjectTitle(projectDir, c)
}

/** The channel's title rules in force (3.7), in the project's copy of the channel (channel/title.json, read by title.py). */
function writeProjectTitle(projectDir: string, c: ChannelConfig): void {
  mkdirSync(join(projectDir, 'channel'), { recursive: true })
  writeJson(join(projectDir, 'channel', 'title.json'), titleRulesOf(c.language, c.defaults.title))
}

/** The channel's standing instructions to the agent, in the project's copy of the channel (channel/notes.md). */
function writeProjectNotes(projectDir: string, notes: string): void {
  const f = join(projectDir, 'channel', 'notes.md')
  if (!notes.trim()) { rmSync(f, { force: true }); return }
  mkdirSync(dirname(f), { recursive: true })
  writeFileSync(f, notes.trim() + '\n', 'utf-8')
}

export function setDefaultClip(id: string, kind: StockKind, clipId: string | null): void {
  editChannel(id, (c) => {
    if (clipId && !c.clips.some((x) => x.id === clipId && x.kind === kind)) throw new Error('Clip không thuộc kênh này')
    if (kind === 'intro') c.defaultIntro = clipId
    else c.defaultOutro = clipId
  })
}

// ------------------------------------------------------------------ intro/outro library
function toClip(e: StockClipEntry, dir: string, channelId: string): StockClip {
  const path = join(dir, e.file)
  return { id: e.id, kind: e.kind, name: e.name, size: e.size, addedAt: e.addedAt, path, missing: !existsSync(path), channelId }
}

export function listClips(channelId: string): StockClip[] {
  const dir = channelDir(channelId)
  return getChannel(channelId).clips.map((e) => toClip(e, dir, channelId))
}

/** A clip by id, in whichever channel holds it (ids are unique). */
export function getClip(clipId: string | null | undefined): StockClip | null {
  if (!clipId) return null
  for (const c of listChannels()) {
    const e = c.clips.find((x) => x.id === clipId)
    if (e) return toClip(e, c.dir, c.id)
  }
  return null
}

export function clipRef(clipId: string | null | undefined): ChannelClipRef | null {
  const c = getClip(clipId)
  return c ? { id: c.id, name: c.name, path: c.path } : null
}

/** Copied into <channel>/clips so projects keep working if the original is moved. Intros can be large:
 * the copy never blocks the app. */
export async function addClip(channelId: string, kind: StockKind, src: string, name?: string): Promise<StockClip> {
  const dir = channelDir(channelId)
  const id = randomUUID()
  mkdirSync(join(dir, CLIPS), { recursive: true })
  const file = `${CLIPS}/${kind}_${id.slice(0, 8)}${extname(src).toLowerCase() || '.mp4'}`
  await copyOne(src, join(dir, file))
  const e: StockClipEntry = { id, kind, name: name || basename(src, extname(src)), file, size: statSync(join(dir, file)).size, addedAt: Date.now() }
  editChannel(channelId, (c) => { c.clips.push(e) })
  return toClip(e, dir, channelId)
}

export function renameClip(clipId: string, name: string): void {
  const c = getClip(clipId)
  if (!c?.channelId || !name.trim()) return
  editChannel(c.channelId, (ch) => { for (const x of ch.clips) if (x.id === clipId) x.name = name.trim() })
}

/** Projects that chose the clip keep their reference; assemble.py skips a missing file with a warning and
 * the autonomous pre-flight names it. */
export function removeClip(clipId: string): void {
  const c = getClip(clipId)
  if (!c?.channelId) return
  editChannel(c.channelId, (ch) => {
    ch.clips = ch.clips.filter((x) => x.id !== clipId)
    if (ch.defaultIntro === clipId) ch.defaultIntro = null
    if (ch.defaultOutro === clipId) ch.defaultOutro = null
  })
  rmSync(c.path, { force: true })
}

/** A project's intro/outro point at absolute files: after the channel folder moved (another machine, another
 * drive) they are found again by clip id. Changes only references whose file is gone. */
export function relinkClips(): void {
  for (const p of listProjects()) {
    const patch: Partial<ProjectMeta> = {}
    for (const k of ['intro', 'outro'] as const) {
      const ref = p[k]
      if (!ref?.path || existsSync(ref.path)) continue
      const now = clipRef(ref.id)
      if (now && existsSync(now.path)) patch[k] = { ...now, name: ref.name }
    }
    if (Object.keys(patch).length) patchProjectMeta(p.dir, patch)
  }
}

function patchProjectMeta(dir: string, patch: Partial<ProjectMeta>): void {
  const meta = readMeta(dir)
  if (meta) writeJson(join(dir, 'project.json'), { ...meta, ...patch })
}

// ------------------------------------------------------------------ moving projects
/**
 * Move a project folder into a channel folder (a project left in the root: before channels, or a move that
 * failed). Only while nothing works on it: the caller checks. The folder is renamed (same volume, nothing
 * copied); Claude Code's conversation is tied to the old folder, so the agent starts a session briefed from the
 * project files on its next message (`recoveryPrompt` in agent.ts). The project's copy of the channel is set.
 */
export function moveProjectInto(projectDir: string, channelId: string): string {
  const meta = readMeta(projectDir)
  if (!meta) throw new Error('Không đọc được project.json')
  const cdir = channelDir(channelId)
  if (dirname(projectDir) === cdir) return projectDir
  const dest = freeDir(cdir, basename(projectDir))
  renameSync(projectDir, dest)
  setProjectDir(meta.id, dest)
  patchProjectMeta(dest, { channel: snapshotOf(getChannel(channelId)) })
  return dest
}

/** "Cập nhật theo kênh": the project takes the channel's current name, language, thumbnail profile, production style, agent notes and
 * title rules (its own choices, such as its intro/outro, stay). */
export function refreshProjectChannel(projectDir: string, channelId: string): void {
  thumb.copyProfileToProject(channelDir(channelId), projectDir)
  style.copyStyleToProject(channelDir(channelId), projectDir)
  writeProjectNotes(projectDir, getChannel(channelId).defaults.notes)
  writeProjectTitle(projectDir, getChannel(channelId))
  patchProjectMeta(projectDir, { channel: snapshotOf(getChannel(channelId)) })
}

/** Projects in a channel that have no copy of its thumbnail profile yet (made before 3.5 step 2) get one: the
 * profile they always used (the channel's is the old style.json for the channel it was migrated from). */
export function ensureProjectProfiles(): void {
  for (const c of listChannels()) {
    try { style.ensureChannelStyle(channelDir(c.id)) } catch (e) { console.warn('channel style', c.name, e) }
  }
  for (const p of listProjects()) {
    if (!p.channelId) continue
    if (!thumb.projectHasProfile(p.dir)) {
      try { thumb.copyProfileToProject(channelDir(p.channelId), p.dir) } catch (e) { console.warn('thumbnail profile copy', p.dir, e) }
    }
    // a project from before styles: the channel's style, which for an older channel is what the project always had
    if (!style.projectHasStyle(p.dir)) {
      try { style.copyStyleToProject(channelDir(p.channelId), p.dir) } catch (e) { console.warn('style copy', p.dir, e) }
    } else if (style.musicBehind(channelDir(p.channelId), p.dir)) {
      try { style.copyMusicToProject(channelDir(p.channelId), p.dir) } catch (e) { console.warn('music copy', p.dir, e) }
    }
  }
}

/** The channel page's "Lưu": every changed part checked first, then written together under the channel's lock with
 * one backup in versions/. Projects see it after "Cập nhật theo kênh" (rev bumped by editChannel / here). */
export function saveChannelEdits(id: string, e: ChannelEdits): ChannelConfig {
  const name = e.name?.trim()
  if (e.name !== undefined && !name) throw new Error('Tên kênh không được để trống')
  if (name && listChannels().some((c) => c.id !== id && c.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`Đã có kênh tên “${name}”`)
  let drive: ChannelConfig['driveFolder'] | undefined
  if (e.driveUrl !== undefined) {
    const url = e.driveUrl.trim()
    if (!url) drive = null
    else {
      const folderId = google.parseFolderId(url)
      if (!folderId) throw new Error('Link thư mục Google Drive không hợp lệ')
      drive = { folderId, url }
    }
  }
  if (e.defaults && e.defaults.mode !== 'guided' && e.defaults.mode !== 'auto') throw new Error('Cách làm không hợp lệ')
  if (e.thumb) thumb.validate(e.thumb.style)
  return editChannel(id, (c, dir) => {
    const language = e.language || c.language
    const title = e.defaults?.title ?? c.defaults.title
    if (title && (e.defaults || e.language)) {
      const bad = titleRulesProblem(titleRulesOf(language, title))
      if (bad) throw new Error(bad)
    }
    backupChannel(dir)
    if (name) c.name = name
    if (e.language) c.language = e.language
    if (e.defaults) c.defaults = { ...c.defaults, ...e.defaults }
    if (drive !== undefined) c.driveFolder = drive
    if (e.style) style.writeStyle(dir, e.style.style, e.style.guide)
    if (e.thumb) thumb.writeProfile(dir, e.thumb.style, e.thumb.guide)
    if (e.style || e.thumb) c.rev = (c.rev ?? 1) + 1
    return { ...c }
  })
}

// ------------------------------------------------------------------ production style (1.9)
export const readStyle = (id: string) => style.readStyle(channelDir(id))
export const styleTemplates = () => style.listTemplates()

/** Saved under the channel's lock; projects see it after "Cập nhật theo kênh" (rev bumped). */
export function saveStyle(id: string, st: ChannelStyle, guide: string): void {
  editChannel(id, (c, dir) => {
    backupChannel(dir)
    style.writeStyle(dir, st, guide)
    c.rev = (c.rev ?? 1) + 1
  })
}

export function resetStyle(id: string, template: string): void {
  editChannel(id, (c, dir) => {
    backupChannel(dir)
    style.resetStyle(dir, template)
    c.rev = (c.rev ?? 1) + 1
  })
}

// ------------------------------------------------------------------ thumbnail profile (3.5 step 2)
export const readThumbProfile = (id: string) => thumb.readProfile(channelDir(id))

/** Saved under the channel's lock; projects see it after "Cập nhật theo kênh" (rev bumped). */
export function saveThumbProfile(id: string, style: ThumbStyle, guide: string): void {
  editChannel(id, (c, dir) => {
    backupChannel(dir)
    thumb.writeProfile(dir, style, guide)
    c.rev = (c.rev ?? 1) + 1
  })
}

export function resetThumbProfile(id: string): void {
  editChannel(id, (c, dir) => {
    backupChannel(dir)
    thumb.resetChannelProfile(dir, c.language)
    c.rev = (c.rev ?? 1) + 1
  })
}

export function addThumbFont(id: string, src: string): string {
  return thumb.addProfileFont(channelDir(id), src)
}

export const previewThumbProfile = (id: string) => thumb.previewProfile(channelDir(id))

// ------------------------------------------------------------------ migration to channels (once)
// Before 3.5 the projects sat directly in the projects root and the intro/outro library in <userData>/stock.
// The first start with channels puts them all in one channel: the one the thumbnail skill was hard-wired to until
// then (its style.json drew this brand on every thumbnail), with that look as its thumbnail profile (the ja
// template and its examples). Done once (<userData>/channels-migrated); a project that could not be moved (a file
// held open) stays in the root, listed with no channel, and is moved by hand.
const migratedFlag = () => join(app.getPath('userData'), 'channels-migrated')
const LEGACY_CHANNEL = { name: '時代の断面', language: 'ja' }

export function migrateToChannels(): { moved: string[]; failed: string[] } | null {
  if (existsSync(migratedFlag())) return null
  const settings = getSettings()
  const oldLib = join(app.getPath('userData'), 'stock', 'library.json')
  const oldClips = readJson<{ id: string; kind: StockKind; name: string; path: string; size: number; addedAt: number }[]>(oldLib, [])
  const loose = listProjects().filter((p) => !p.channelId)
  const res = { moved: [] as string[], failed: [] as string[] }
  if (loose.length || oldClips.length) {
    const existing = listChannels().find((c) => c.name === LEGACY_CHANNEL.name)
    // the ja template's example thumbnails are this channel's own
    const ch = existing ?? createChannel({ ...LEGACY_CHANNEL, examples: true, template: null })
    const dir = channelDir(ch.id)
    // the library: files moved into the channel (copied when on another drive), same clip ids
    const entries: StockClipEntry[] = []
    for (const c of oldClips) {
      if (!existsSync(c.path)) continue
      const file = `${CLIPS}/${basename(c.path)}`
      mkdirSync(join(dir, CLIPS), { recursive: true })
      try { renameSync(c.path, join(dir, file)) } catch {
        try { copyFileSync(c.path, join(dir, file)) } catch { continue }
      }
      entries.push({ id: c.id, kind: c.kind, name: c.name, file, size: c.size, addedAt: c.addedAt })
    }
    editChannel(ch.id, (c) => {
      c.clips.push(...entries.filter((e) => !c.clips.some((x) => x.id === e.id)))
      const has = (id: string | null | undefined) => !!id && c.clips.some((x) => x.id === id)
      if (!c.defaultIntro && has(settings.defaultIntro)) c.defaultIntro = settings.defaultIntro!
      if (!c.defaultOutro && has(settings.defaultOutro)) c.defaultOutro = settings.defaultOutro!
    })
    for (const p of loose) {
      try { moveProjectInto(p.dir, ch.id); res.moved.push(p.name) } catch (e) {
        console.warn('move into channel failed', p.dir, e)
        res.failed.push(p.name)
      }
    }
    relinkClips()   // the moved clips: every project's references follow
    if (!settings.currentChannel) saveSettings({ currentChannel: ch.id })
  }
  writeFileSync(migratedFlag(), new Date().toISOString(), 'utf-8')
  if (res.moved.length || res.failed.length) push({ kind: 'projects-changed' })
  return res
}
