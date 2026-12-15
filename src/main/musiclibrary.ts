// The app's background-music library (one for every channel): <projectsRoot>/_music/library.json + files/<uid>.<ext>.
// The "Thư viện nhạc" screen imports folders (each file measured and, when its group is not in its name, given a
// suggested group the human accepts), edits clips one by one or many at once, and groups them in sets. A channel picks
// the sets its videos draw from (ChannelConfig.musicSets); a project gets those clips as channel/music/ (hard links,
// named GROUP-NN title.ext + a .json with uid, mood, tags, loop and how often each was used), which
// toolkit/musiclib.py reads. Files a human copies into <channel>/music/ by hand are taken into the library (a set named
// after the channel). Only the main process writes library.json.
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { extname, join, parse } from 'node:path'
import { promisify } from 'node:util'
import type { MusicClip, MusicClipEdit, MusicClipMood, MusicGroup, MusicLibraryState, MusicSet, MusicUse } from '@shared/types'
import { push } from './bus'
import { editChannel, getChannel, listChannels } from './channels'
import { toolEnv, toolkitDir, toolkitPython, toolkitReady } from './env'
import { channelIdOfDir, listProjects, readJson, readMeta, writeJson } from './projects'
import { getSettings } from './settings'

const pexec = promisify(execFile)
export const MUSIC = 'music'   // <channel>/music/ (by hand) and the project's channel/music/
export const MUSIC_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus']
const GROUPS: Record<MusicGroup, { mood: MusicClipMood; loop: boolean }> = {
  BED: { mood: 'investigation', loop: true }, TEN: { mood: 'tension', loop: true }, REV: { mood: 'reveal', loop: false },
  AFT: { mood: 'aftermath', loop: true }, STING: { mood: 'sting', loop: false }
}
const NAME = /^([A-Za-z]+)-(\d+)\b\s*[-_ ]*(.*)$/   // as toolkit/musiclib.py NAME

interface Lib { clips: (MusicClip & { hash?: string })[]; sets: MusicSet[]; imported: string[] }

export const libraryDir = () => join(getSettings().projectsRoot, '_music')
const libFile = () => join(libraryDir(), 'library.json')
const filesDir = () => join(libraryDir(), 'files')
const fileOf = (c: MusicClip) => join(filesDir(), c.uid + c.ext)

function read(): Lib {
  const l = readJson<Partial<Lib>>(libFile(), {}) ?? {}
  return { clips: Array.isArray(l.clips) ? l.clips : [], sets: Array.isArray(l.sets) ? l.sets : [], imported: Array.isArray(l.imported) ? l.imported : [] }
}
function save(l: Lib): void {
  mkdirSync(libraryDir(), { recursive: true })
  writeJson(libFile(), l)
  push({ kind: 'music-library' })
}

const pad = (n: number) => String(n).padStart(2, '0')
export const clipId = (c: Pick<MusicClip, 'group' | 'num'>) => (c.group ? `${c.group}-${pad(c.num)}` : '')
const isAudio = (f: string) => MUSIC_EXT.includes(extname(f).slice(1).toLowerCase())
/** A title safe in a Windows file name. */
const cleanTitle = (t: string) => t.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60)
const parseName = (stem: string) => {
  const m = NAME.exec(stem)
  const g = m?.[1].toUpperCase() as MusicGroup | undefined
  return m && g && g in GROUPS ? { group: g, num: Number(m[2]), title: m[3].trim() } : null
}
function nextNum(l: Lib, g: MusicGroup, want?: number): number {
  const used = new Set(l.clips.filter((c) => c.group === g).map((c) => c.num))
  if (want && !used.has(want)) return want
  let n = 1
  while (used.has(n)) n++
  return n
}

// ------------------------------------------------------------------ reading (with where each clip was used)
/** Which videos used which clip: work/audio/music.json of every project built from the library ("uids"). */
function usage(): Map<string, MusicUse[]> {
  const out = new Map<string, MusicUse[]>()
  for (const p of listProjects()) {
    const m = readJson<{ source?: string; uids?: Record<string, string>; composedAt?: number } | null>(join(p.dir, 'work', 'audio', 'music.json'), null)
    if (m?.source !== 'library' || !m.uids) continue
    for (const uid of new Set(Object.values(m.uids))) {
      const list = out.get(uid) ?? []
      list.push({ project: p.id, name: p.name, at: (m.composedAt ?? 0) * 1000 })
      out.set(uid, list)
    }
  }
  for (const l of out.values()) l.sort((a, b) => b.at - a.at)
  return out
}

let importing: { done: number; total: number } | null = null

export function getLibrary(): MusicLibraryState {
  try { absorbChannelFolders() } catch (e) { console.warn('music: channel folders', e) }
  const l = read()
  const u = usage()
  return {
    clips: l.clips.map(({ hash: _h, ...c }) => ({ ...c, id: clipId(c), uses: u.get(c.uid) ?? [] })),
    sets: l.sets, dir: libraryDir(), importing, analyzer: toolkitReady()
  }
}

// ------------------------------------------------------------------ importing
function walk(path: string, out: string[]): void {
  let st
  try { st = statSync(path) } catch { return }
  if (st.isDirectory()) {
    for (const n of readdirSync(path)) if (!n.startsWith('.')) walk(join(path, n), out)
  } else if (isAudio(path)) out.push(path)
}

const sha1 = (f: string) => createHash('sha1').update(readFileSync(f)).digest('hex')

/** Take files (or whole folders) into the library: copied in at once (a file already there, same content, is skipped),
 * then measured and labelled in the background. Returns how many were added and how many were already there. */
export function importPaths(paths: string[], o: { sets?: string[] } = {}): { added: number; known: number } {
  const files: string[] = []
  for (const p of paths) walk(p, files)
  if (!files.length) throw new Error('Không có file nhạc nào (mp3, wav, m4a…) trong những gì bạn chọn.')
  const l = read()
  mkdirSync(filesDir(), { recursive: true })
  const hashes = new Set(l.clips.map((c) => c.hash).filter(Boolean))
  const added: string[] = []
  let known = 0
  for (const f of files) {
    const h = sha1(f)
    if (hashes.has(h)) {
      known++
      const c = l.clips.find((x) => x.hash === h)
      if (c && o.sets?.length) c.sets = [...new Set([...c.sets, ...o.sets])]
      continue
    }
    hashes.add(h)
    const c = newClip(l, f, h, o.sets ?? [])
    copyFileSync(f, fileOf(c))
    l.clips.push(c)
    added.push(c.uid)
  }
  save(l)
  if (added.length) void analyzeLater(added)
  return { added: added.length, known }
}

function newClip(l: Lib, src: string, hash: string, sets: string[]): MusicClip & { hash: string } {
  const stem = parse(src).name
  const own = parseName(stem)
  const group = own?.group ?? null
  return {
    uid: randomBytes(6).toString('hex'), num: group ? nextNum(l, group, own!.num) : 0, group,
    title: cleanTitle(own ? own.title : stem), mood: group ? GROUPS[group].mood : 'investigation', tags: [],
    loop: group ? GROUPS[group].loop : true, gain_db: 0, sets, ext: extname(src).toLowerCase(), origin: parse(src).base,
    length: null, lufs: null, addedAt: Date.now(), suggest: null, hash
  }
}

const pending: string[] = []
let running = false
/** Measure (length by decoding, loudness) and suggest a group: toolkit/musiclib.py --analyze, a few files at a time. */
async function analyzeLater(uids: string[]): Promise<void> {
  pending.push(...uids)
  if (running) { importing = { done: importing?.done ?? 0, total: (importing?.total ?? 0) + uids.length }; return }
  if (!toolkitReady()) { importing = null; return }   // measured at the next import / app start once the toolkit is there
  running = true
  importing = { done: 0, total: pending.length }
  push({ kind: 'music-library' })
  try {
    while (pending.length) {
      const batch = pending.splice(0, 6)
      const files = batch.map((uid) => { const c = read().clips.find((x) => x.uid === uid); return c ? fileOf(c) : null }).filter((x): x is string => !!x)
      let lines: string[] = []
      try {
        const { stdout } = await pexec(toolkitPython(), [join(toolkitDir(), 'musiclib.py'), '--analyze', ...files],
          { env: toolEnv(), windowsHide: true, timeout: 600000, maxBuffer: 16 * 1024 * 1024 })
        lines = stdout.split('\n').filter((x) => x.startsWith('{'))
      } catch (e) { console.warn('music: analysis failed', e) }
      const l = read()
      for (const line of lines) {
        let r: { file: string; length?: number; lufs?: number | null; group?: MusicGroup; suggest?: { group: MusicGroup; why: string } | null }
        try { r = JSON.parse(line) } catch { continue }
        const c = l.clips.find((x) => fileOf(x) === r.file || r.file.endsWith(x.uid + x.ext))
        if (!c) continue
        if (r.length) c.length = r.length
        if (r.lufs !== undefined) c.lufs = r.lufs
        if (!c.group && r.suggest) c.suggest = r.suggest
      }
      save(l)
      importing = { done: (importing?.done ?? 0) + batch.length, total: importing?.total ?? batch.length }
      push({ kind: 'music-library' })
    }
  } finally {
    running = false
    importing = null
    push({ kind: 'music-library' })
  }
}

/** At app start (toolkit ready): what an earlier run left unmeasured. */
export function measureMissing(): void {
  const l = read()
  const todo = l.clips.filter((c) => c.length == null && existsSync(fileOf(c))).map((c) => c.uid)
  if (todo.length) void analyzeLater(todo)
}

// ------------------------------------------------------------------ editing
function applyEdit(l: Lib, c: MusicClip, e: MusicClipEdit): void {
  let group = e.group ?? c.group
  if (e.acceptSuggestion && c.suggest) group = c.suggest.group
  if (group && group !== c.group) {
    const defaultMood = !c.group || c.mood === GROUPS[c.group].mood
    const defaultLoop = !c.group || c.loop === GROUPS[c.group].loop
    c.num = nextNum(l, group)
    if (defaultMood || group === 'STING' || c.mood === 'sting') c.mood = GROUPS[group].mood
    if (defaultLoop) c.loop = GROUPS[group].loop
    c.group = group
    c.suggest = null
  }
  if (e.title !== undefined) c.title = cleanTitle(e.title)
  if (e.mood && c.group !== 'STING' && e.mood !== 'sting') c.mood = e.mood
  if (e.loop !== undefined) c.loop = e.loop
  if (e.gain_db !== undefined) c.gain_db = Math.max(-20, Math.min(20, Number(e.gain_db) || 0))
  const tag = (t: string) => t.trim().toLowerCase()
  if (e.tags) c.tags = [...new Set(e.tags.map(tag).filter(Boolean))]
  if (e.addTags) c.tags = [...new Set([...c.tags, ...e.addTags.map(tag).filter(Boolean)])]
  if (e.removeTags) c.tags = c.tags.filter((t) => !e.removeTags!.map(tag).includes(t))
  if (e.addSets) c.sets = [...new Set([...c.sets, ...e.addSets])]
  if (e.removeSets) c.sets = c.sets.filter((s) => !e.removeSets!.includes(s))
}

/** One clip or many ("Sửa hàng loạt"). */
export function updateClips(uids: string[], e: MusicClipEdit): void {
  const l = read()
  for (const uid of uids) {
    const c = l.clips.find((x) => x.uid === uid)
    if (c) applyEdit(l, c, e)
  }
  save(l)
}

export function removeClips(uids: string[]): void {
  const l = read()
  for (const c of l.clips.filter((x) => uids.includes(x.uid))) rmSync(fileOf(c), { force: true })
  l.clips = l.clips.filter((x) => !uids.includes(x.uid))
  save(l)   // their content hash goes too: importing the same file again brings it back
}

export function createSet(name: string): MusicSet {
  const n = name.trim()
  if (!n) throw new Error('Đặt tên cho bộ nhạc')
  const l = read()
  if (l.sets.some((s) => s.name.toLowerCase() === n.toLowerCase())) throw new Error(`Đã có bộ “${n}”`)
  const s = { id: randomBytes(4).toString('hex'), name: n }
  l.sets.push(s)
  save(l)
  return s
}

export function renameSet(id: string, name: string): void {
  const l = read()
  const s = l.sets.find((x) => x.id === id)
  if (!s || !name.trim()) return
  s.name = name.trim()
  save(l)
}

/** The set goes; its clips stay in the library (and in their other sets). Channels stop using it. */
export function deleteSet(id: string): void {
  const l = read()
  l.sets = l.sets.filter((s) => s.id !== id)
  for (const c of l.clips) c.sets = c.sets.filter((s) => s !== id)
  save(l)
  for (const ch of listChannels()) if (ch.musicSets?.includes(id)) setChannelSets(ch.id, ch.musicSets.filter((s) => s !== id))
}

/** The channel page: which sets its videos draw from (projects follow at "Cập nhật theo kênh" / next start). */
export function setChannelSets(cid: string, sets: string[]): void {
  editChannel(cid, (c) => {
    c.musicSets = [...new Set(sets)]
    c.rev = (c.rev ?? 1) + 1
  })
}

// ------------------------------------------------------------------ the folder method: <channel>/music/ by hand
/** Files copied into a channel's music folder by hand join the library once, in a set named after the channel, which
 * the channel then uses. Signatures in `imported` keep a file deleted from the library from coming back. */
export function absorbChannelFolders(): void {
  let l: Lib | null = null
  for (const ch of listChannels()) {
    const d = join(ch.dir, MUSIC)
    let names: string[] = []
    try { names = readdirSync(d).filter(isAudio) } catch { continue }
    for (const n of names) {
      const f = join(d, n)
      const st = statSync(f)
      const sig = `${ch.id}/${n}/${st.size}/${Math.floor(st.mtimeMs)}`
      l ??= read()
      if (l.imported.includes(sig)) continue
      let set = l.sets.find((s) => s.id === `ch-${ch.id}`)
      if (!set) { set = { id: `ch-${ch.id}`, name: ch.name }; l.sets.push(set) }
      const h = sha1(f)
      const had = l.clips.find((c) => c.hash === h)
      if (had) had.sets = [...new Set([...had.sets, set.id])]
      else {
        mkdirSync(filesDir(), { recursive: true })
        const c = newClip(l, f, h, [set.id])
        const side = readJson<Partial<MusicClip>>(join(d, `${parse(n).name}.json`), {}) ?? {}
        if (side.title) c.title = cleanTitle(side.title)
        if (Array.isArray(side.tags)) c.tags = side.tags.map(String)
        if (typeof side.loop === 'boolean') c.loop = side.loop
        if (side.mood && c.group !== 'STING') c.mood = side.mood
        if (typeof side.gain_db === 'number') c.gain_db = side.gain_db
        copyFileSync(f, fileOf(c))
        l.clips.push(c)
        pending.push(c.uid)
      }
      l.imported.push(sig)
      if (!(ch.musicSets ?? []).includes(set.id)) setChannelSets(ch.id, [...(ch.musicSets ?? []), set.id])
    }
  }
  if (l) {
    save(l)
    if (pending.length && !running) void analyzeLater([])
  }
}

// ------------------------------------------------------------------ what a project gets
/** The project's channel/music/: the labelled clips of its channel's sets, as GROUP-NN title.ext (hard links into the
 * library; a copy across drives) + .json, and usage.json (how many videos used each clip: the agent prefers the
 * less used). Rewritten only when what it should hold changed. A project whose channel uses no set keeps no copy. */
export function syncProjectMusic(projectDir: string): void {
  const cid = channelIdOfDir(projectDir)
  const dest = join(projectDir, 'channel', MUSIC)
  const sets = cid ? (getChannel(cid).musicSets ?? []) : []
  const l = read()
  const clips = sets.length ? l.clips.filter((c) => c.group && existsSync(fileOf(c)) && (sets.includes('*') || c.sets.some((s) => sets.includes(s)))) : []
  const u = usage()
  const self = readMeta(projectDir)?.id   // this video's own earlier build does not count
  const uses = Object.fromEntries(clips.map((c) => {
    const list = (u.get(c.uid) ?? []).filter((x) => x.project !== self)
    return [c.uid, { uses: list.length, last: list[0]?.at ?? null }]
  }))
  const want = clips.map((c) => ({ name: `${clipId(c)}${c.title ? ` ${c.title}` : ''}${c.ext}`, side: { uid: c.uid, title: c.title, mood: c.mood, tags: c.tags, loop: c.loop, gain_db: c.gain_db }, uid: c.uid, ext: c.ext }))
  const key = createHash('sha1').update(JSON.stringify([want, uses])).digest('hex')
  const syncFile = join(dest, '.sync.json')
  if (readJson<{ key?: string }>(syncFile, {})?.key === key) return
  if (!clips.length) {
    if (existsSync(syncFile)) rmSync(dest, { recursive: true, force: true })   // ours; a copy made before the library stays
    return
  }
  rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  for (const w of want) {
    const src = join(filesDir(), w.uid + w.ext)
    const to = join(dest, w.name)
    try { linkSync(src, to) } catch { copyFileSync(src, to) }
    writeJson(join(dest, `${parse(w.name).name}.json`), w.side)
  }
  writeJson(join(dest, 'usage.json'), uses)
  writeJson(syncFile, { key, at: Date.now() })
}

/** Every project of a channel (or of all channels): at app start and when the channel's sets change. */
export function syncAllProjects(cid?: string): void {
  for (const p of listProjects()) {
    if (!p.channelId || (cid && p.channelId !== cid)) continue
    try { syncProjectMusic(p.dir) } catch (e) { console.warn('music sync', p.dir, e) }
  }
}

