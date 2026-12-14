// The channel's background-music library (<channel>/music/): the channel page adds, edits, renames and removes clips,
// the human may also copy files in by hand. Every file is named <GROUP>-<NN>[ title].<ext> (toolkit/musiclib.py reads
// that name); its mood, tags and loop flag sit in <same name>.json. Projects get a copy (style.ts copyMusicToProject):
// new ones at creation, existing ones with "Cập nhật theo kênh" or at the next app start (channels.ensureProjectProfiles).
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join, parse } from 'node:path'
import type { MusicClip, MusicClipEdit, MusicClipMood, MusicGroup } from '@shared/types'
import { channelDir, editChannel } from './channels'
import { readJson, writeJson } from './projects'
import { MUSIC } from './style'

export const MUSIC_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus']
const GROUPS: Record<MusicGroup, { mood: MusicClipMood; loop: boolean }> = {
  BED: { mood: 'investigation', loop: true }, TEN: { mood: 'tension', loop: true }, REV: { mood: 'reveal', loop: false },
  AFT: { mood: 'aftermath', loop: true }, STING: { mood: 'sting', loop: false }
}
const NAME = /^([A-Za-z]+)-(\d+)\b\s*[-_ ]*(.*)$/   // as toolkit/musiclib.py NAME
const MOODS: MusicClipMood[] = ['investigation', 'tension', 'reveal', 'aftermath', 'sting']

interface Parsed { group: MusicGroup; num: number; title: string }
function parseName(stem: string): Parsed | null {
  const m = NAME.exec(stem)
  const g = m?.[1].toUpperCase() as MusicGroup | undefined
  return m && g && g in GROUPS ? { group: g, num: Number(m[2]), title: m[3].trim() } : null
}

const isAudio = (f: string) => MUSIC_EXT.includes(extname(f).slice(1).toLowerCase())
const sidecar = (dir: string, file: string) => join(dir, `${parse(file).name}.json`)
/** A title safe in a Windows file name. */
const cleanTitle = (t: string) => t.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60)
const fileName = (g: MusicGroup, n: number, title: string, ext: string) =>
  `${g}-${String(n).padStart(2, '0')}${title ? ` ${title}` : ''}${ext.toLowerCase()}`

function read(dir: string): MusicClip[] {
  const d = join(dir, MUSIC)
  let names: string[] = []
  try { names = readdirSync(d) } catch { return [] }
  const out: MusicClip[] = []
  for (const file of names.filter(isAudio).sort()) {
    const p = parseName(parse(file).name)
    if (!p) continue
    const side = readJson<Partial<MusicClip>>(sidecar(d, file), {}) ?? {}
    const mood = MOODS.includes(side.mood as MusicClipMood) ? side.mood as MusicClipMood : GROUPS[p.group].mood
    out.push({ id: `${p.group}-${String(p.num).padStart(2, '0')}`, file, group: p.group, title: side.title ?? p.title, mood,
      tags: Array.isArray(side.tags) ? side.tags.map(String) : [], loop: typeof side.loop === 'boolean' ? side.loop : GROUPS[p.group].loop,
      bytes: statSync(join(d, file)).size })
  }
  return out
}

/** Files in the music folder the toolkit cannot use (not named <GROUP>-<NN>…). */
function unnamed(dir: string): string[] {
  try { return readdirSync(join(dir, MUSIC)).filter((f) => isAudio(f) && !parseName(parse(f).name)) } catch { return [] }
}

export function listMusic(cid: string): { clips: MusicClip[]; unnamed: string[]; dir: string } {
  const dir = channelDir(cid)
  return { clips: read(dir), unnamed: unnamed(dir), dir: join(dir, MUSIC) }
}

function nextNum(clips: MusicClip[], g: MusicGroup): number {
  const used = new Set(clips.filter((c) => c.group === g).map((c) => Number(c.id.split('-')[1])))
  let n = 1
  while (used.has(n)) n++
  return n
}

/** Keeps what else the .json holds (gain_db written by hand). `from`: the file's name before a rename. */
function writeSide(d: string, file: string, c: { title: string; mood: MusicClipMood; tags: string[]; loop: boolean }, from = file): void {
  const old = readJson<Record<string, unknown>>(sidecar(d, from), {}) ?? {}
  writeJson(sidecar(d, file), { ...old, title: c.title, mood: c.mood, tags: c.tags, loop: c.loop })
  if (from !== file) rmSync(sidecar(d, from), { force: true })
}

/** Under the channel's lock; rev bumped so projects show "Cập nhật theo kênh". */
function edit<T>(cid: string, fn: (d: string, clips: MusicClip[]) => T): T {
  return editChannel(cid, (c, dir) => {
    const d = join(dir, MUSIC)
    mkdirSync(d, { recursive: true })
    const r = fn(d, read(dir))
    c.rev = (c.rev ?? 1) + 1
    return r
  })
}

/** "Thêm file nhạc…": each file copied in under the next free number of its group. A file already named by the
 * convention keeps its group and title; otherwise `group` (the form's) and the file's own name as title. */
export function addMusic(cid: string, files: string[], o: { group: MusicGroup; mood?: MusicClipMood; tags?: string[] }): MusicClip[] {
  for (const f of files) if (!isAudio(f)) throw new Error(`${basename(f)}: chọn file âm thanh (mp3, wav, m4a…)`)
  return edit(cid, (d) => {
    const added: string[] = []
    for (const src of files) {
      const own = parseName(parse(src).name)
      const group = own?.group ?? o.group
      const title = cleanTitle(own ? own.title : parse(src).name)
      const file = fileName(group, nextNum(read(join(d, '..')), group), title, extname(src))
      copyFileSync(src, join(d, file))
      writeSide(d, file, { title, mood: own || group === 'STING' ? GROUPS[group].mood : (o.mood ?? GROUPS[group].mood),
        tags: o.tags ?? [], loop: GROUPS[group].loop })
      added.push(file)
    }
    return read(join(d, '..')).filter((c) => added.includes(c.file))
  })
}

/** Change a clip: group / title rename the file (a new group takes its next free number), mood / tags / loop the .json. */
export function updateMusic(cid: string, file: string, e: MusicClipEdit): void {
  edit(cid, (d, clips) => {
    const c = clips.find((x) => x.file === file)
    if (!c) throw new Error('Không tìm thấy file nhạc này (đã bị xoá hoặc đổi tên?)')
    const group = e.group ?? c.group
    const title = e.title !== undefined ? cleanTitle(e.title) : c.title
    const num = group === c.group ? Number(c.id.split('-')[1]) : nextNum(clips, group)
    const name = fileName(group, num, title, extname(file))
    if (name !== file) {
      if (existsSync(join(d, name)) && name.toLowerCase() !== file.toLowerCase()) throw new Error(`Đã có file ${name}`)
      renameSync(join(d, file), join(d, name))
    }
    const mood = e.mood ?? (group !== c.group && c.mood === GROUPS[c.group].mood ? GROUPS[group].mood : c.mood)
    writeSide(d, name, { title, mood: group === 'STING' ? 'sting' : mood === 'sting' ? GROUPS[group].mood : mood,
      tags: e.tags ?? c.tags, loop: e.loop ?? (group !== c.group ? GROUPS[group].loop : c.loop) }, file)
  })
}

export function removeMusic(cid: string, file: string): void {
  edit(cid, (d, clips) => {
    if (!clips.some((x) => x.file === file)) return
    rmSync(join(d, file), { force: true })
    rmSync(sidecar(d, file), { force: true })
  })
}

/** A file copied in by hand without the convention: give it a group (and so a number), keeping its name as title. */
export function adoptMusic(cid: string, file: string, group: MusicGroup): void {
  edit(cid, (d, clips) => {
    if (!existsSync(join(d, file)) || parseName(parse(file).name)) return
    const title = cleanTitle(parse(file).name)
    const n = nextNum(clips, group)
    const name = fileName(group, n, title, extname(file))
    renameSync(join(d, file), join(d, name))
    writeSide(d, name, { title, mood: GROUPS[group].mood, tags: [], loop: GROUPS[group].loop })
  })
}
