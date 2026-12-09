// The channel's sound-effect library (1.9): <channel>/sfx/library.json + files. The human adds their own files here and
// keeps sounds the agent fetched for a video ("Lưu vào thư viện kênh"); every project gets a copy (channel/sfx/, with the
// production style) where toolkit/sfx.py finds them as lib:<id>. The agent only reads it (deny rules in guard.ts).
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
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

const AUDIO = ['.wav', '.mp3', '.ogg', '.oga', '.flac', '.m4a', '.aac', '.opus']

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
