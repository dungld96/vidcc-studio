// The channel's sound-effect library (1.9): <channel>/sfx/library.json + files. The human adds their own files here and
// keeps sounds the agent fetched for a video ("Lưu vào thư viện kênh"); many files or whole folders go in at once
// (addChannelSfxPaths: same content skipped); every project gets a copy (channel/sfx/, with the
// production style) where toolkit/sfx.py finds them as lib:<id>. The agent only reads it (deny rules in guard.ts).
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, join, parse } from 'node:path'
import type { SfxLibEntry } from '@shared/types'
import { channelDir, editChannel } from './channels'
import { projectDir, readJson, writeJson } from './projects'

export const SFX = 'sfx'
const lib = (dir: string) => join(dir, SFX, 'library.json')
const read = (dir: string): SfxLibEntry[] => readJson<{ sounds?: SfxLibEntry[] }>(lib(dir), {})?.sounds ?? []

export function listChannelSfx(cid: string): SfxLibEntry[] {
  return read(channelDir(cid))
}

function nextId(list: SfxLibEntry[]): string {
  let n = 1
  while (list.some((e) => e.id === String(n))) n++
  return String(n)
}

/** Saved under the channel's lock; projects see it after "Cập nhật theo kênh" (rev bumped). */
function edit(cid: string, fn: (list: SfxLibEntry[], dir: string) => void): void {
  editChannel(cid, (c, dir) => {
    mkdirSync(join(dir, SFX), { recursive: true })
    const list = read(dir)
    fn(list, dir)
    writeJson(lib(dir), { sounds: list })
    c.rev = (c.rev ?? 1) + 1
  })
}

export const AUDIO = ['.wav', '.mp3', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.opus']
const isAudio = (f: string) => AUDIO.includes(extname(f).toLowerCase())
/** One import at most: a library is a list the agent reads whole (sfx.py sounds). */
export const MAX_IMPORT = 300

/** A file of the human's own (their licence: "own"). */
export function addChannelSfx(cid: string, src: string, o: { name: string; what: string; bed: boolean }): void {
  if (!AUDIO.includes(extname(src).toLowerCase())) throw new Error('Chọn file âm thanh (wav, mp3, ogg, flac, m4a…)')
  edit(cid, (list, dir) => {
    const id = nextId(list)
    const file = `own_${id}${extname(src).toLowerCase()}`
    copyFileSync(src, join(dir, SFX, file))
    list.push({ id, name: o.name.trim() || basename(src), what: o.what.trim() || o.name.trim(), bed: o.bed, file, source: 'channel',
      title: basename(src), author: '', license: 'own', at: Date.now() / 1000 })
  })
}

function walk(path: string, out: { file: string; folder: string }[], folder: string): void {
  let st
  try { st = statSync(path) } catch { return }
  if (st.isDirectory()) {
    for (const n of readdirSync(path).sort()) if (!n.startsWith('.')) walk(join(path, n), out, basename(path))
  } else if (isAudio(path)) out.push({ file: path, folder })
}

const sha1 = (f: string) => createHash('sha1').update(readFileSync(f)).digest('hex')
/** "temple_bell-01" → "temple bell 01" */
const nameOf = (f: string) => parse(f).name.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim() || basename(f)

/** Many files, or whole folders (their audio files, subfolders included), in one go. Each one's name is its file
 * name; `what` is the description the human typed, else the name plus the folder it came from (what the agent reads
 * to choose). A file whose content is already in the library is skipped. */
export function addChannelSfxPaths(cid: string, paths: string[], o: { what: string; bed: boolean }): { added: number; known: number } {
  const files: { file: string; folder: string }[] = []
  for (const p of paths) walk(p, files, '')
  if (!files.length) throw new Error('Không có file âm thanh nào (wav, mp3, ogg, flac, m4a…) trong những gì bạn chọn.')
  if (files.length > MAX_IMPORT) throw new Error(`Có ${files.length} file, mỗi lần thêm tối đa ${MAX_IMPORT}. Chọn ít file hoặc thư mục nhỏ hơn.`)
  let added = 0
  let known = 0
  edit(cid, (list, dir) => {
    const have = new Set<string>()
    for (const e of list) { try { have.add(sha1(join(dir, SFX, e.file))) } catch { /* missing file */ } }
    for (const { file, folder } of files) {
      const h = sha1(file)
      if (have.has(h)) { known++; continue }
      have.add(h)
      const id = nextId(list)
      const out = `own_${id}${extname(file).toLowerCase()}`
      copyFileSync(file, join(dir, SFX, out))
      const name = nameOf(file)
      list.push({ id, name, what: o.what.trim() || (folder ? `${name} (${folder})` : name), bed: o.bed, file: out,
        source: 'channel', title: basename(file), author: '', license: 'own', at: Date.now() / 1000 })
      added++
    }
  })
  return { added, known }
}

export function removeChannelSfx(cid: string, id: string): void {
  edit(cid, (list, dir) => {
    const i = list.findIndex((e) => e.id === id)
    if (i < 0) return
    rmSync(join(dir, SFX, list[i].file), { force: true })
    list.splice(i, 1)
  })
}

/** "Lưu vào thư viện kênh": a sound fetched for one video (dl:<id>) kept for the channel's next videos, licence and
 * credit included. */
export function promoteDownload(projectId: string, channelId: string, dlId: string): SfxLibEntry {
  const pdir = projectDir(projectId)
  const src = readJson<{ sounds?: SfxLibEntry[] }>(join(pdir, 'work', SFX, 'library.json'), {})?.sounds?.find((e) => e.id === dlId)
  if (!src || !existsSync(join(pdir, 'work', SFX, src.file))) throw new Error('Không tìm thấy âm đã tải')
  let out: SfxLibEntry | null = null
  edit(channelId, (list, dir) => {
    const same = list.find((e) => e.ref && e.ref === src.ref)
    if (same) { out = same; return }
    const id = nextId(list)
    const file = `dl_${id}${extname(src.file)}`
    copyFileSync(join(pdir, 'work', SFX, src.file), join(dir, SFX, file))
    out = { ...src, id, file }
    list.push(out)
  })
  return out!
}
