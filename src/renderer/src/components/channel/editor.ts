import { useEffect, useRef, useState } from 'react'
import type { ChannelDefaults, ChannelEdits, ChannelStyle, ChannelSummary, ThumbStyle } from '@shared/types'
import { CHANNEL_DEFAULTS } from '@shared/types'
import { api, errMsg } from '../../lib'
import { setUnsavedGuard } from '../../unsaved'

/** Everything the channel page edits, held in one place so one "Lưu" writes it all (channels:save). The parts map to
 * the files: info/defaults/drive → channel.json, style → style/, thumb → thumbnail/. */
export interface ChannelForm {
  name: string
  language: string
  defaults: ChannelDefaults
  drive: string
  style: { style: ChannelStyle; guide: string } | null
  thumb: { style: ThumbStyle; guide: string } | null
}
export type ChannelTab = 'general' | 'content' | 'video' | 'audio' | 'thumbnail'

const fromChannel = (ch: ChannelSummary) => ({
  name: ch.name, language: ch.language, defaults: { ...CHANNEL_DEFAULTS, ...(ch.defaults ?? {}) }, drive: ch.driveFolder?.url ?? ''
})

/** JSON with sorted keys: two values are "the same" whatever order their keys were written in. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x))
}
export const same = (a: unknown, b: unknown) => stable(a) === stable(b)

/** Which tab shows each piece, for the "unsaved" dots and the save bar. */
function slices(f: ChannelForm): Record<ChannelTab, unknown> {
  const { font_files, ...thumbRest } = f.thumb?.style ?? ({} as ThumbStyle)
  const { look, music, sfx, ...styleRest } = f.style?.style ?? ({} as ChannelStyle)
  const d = f.defaults
  return {
    general: [f.name, f.language, f.drive, d.mode, d.light],
    content: [d.brief, d.notes, d.title ?? null, f.style?.guide ?? null, styleRest],
    video: [font_files ?? null, look ?? null, d.render],
    audio: [music ?? null, sfx ?? null, d.audio],
    thumbnail: [thumbRest, f.thumb?.guide ?? null]
  }
}
export const TAB_LABEL: Record<ChannelTab, string> = { general: 'Chung', content: 'Nội dung', video: 'Video', audio: 'Âm thanh', thumbnail: 'Thumbnail' }

export function useChannelEditor(ch: ChannelSummary) {
  const [base, setBase] = useState<ChannelForm>({ ...fromChannel(ch), style: null, thumb: null })
  const [form, setForm] = useState<ChannelForm>(base)
  const [fonts, setFonts] = useState<{ value: string; label: string }[]>([])
  const [invalid, setInvalid] = useState('')   // e.g. the thumbnail's JSON being typed does not parse
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const live = useRef({ base, form })
  live.current = { base, form }

  // channel.json parts follow the channel; an edited part keeps the human's edits
  useEffect(() => {
    const next = fromChannel(ch)
    const { base: b, form: f } = live.current
    setBase((x) => ({ ...x, ...next }))
    setForm((x) => {
      const keep = (k: keyof typeof next) => (same(f[k], b[k]) ? next[k] : x[k])
      return { ...x, name: keep('name') as string, language: keep('language') as string, defaults: keep('defaults') as ChannelDefaults, drive: keep('drive') as string }
    })
  }, [ch.id, ch.updatedAt])

  const loadFiles = async (force = false) => {
    try {
      const [st, th] = await Promise.all([api.style.get(ch.id), api.thumbProfile.get(ch.id)])
      const style = { style: st.style, guide: st.guide }, thumb = { style: th.style, guide: th.guide }
      const { base: b, form: f } = live.current
      setFonts(th.fonts)
      setBase((x) => ({ ...x, style, thumb }))
      setForm((x) => ({ ...x, style: force || same(f.style, b.style) ? style : x.style, thumb: force || same(f.thumb, b.thumb) ? thumb : x.thumb }))
    } catch (e) { setErr(errMsg(e)) }
  }
  useEffect(() => { loadFiles(true) }, [ch.id])
  useEffect(() => { loadFiles() }, [ch.updatedAt])

  const a = slices(base), b = slices(form)
  const dirtyTabs = (Object.keys(a) as ChannelTab[]).filter((t) => !same(a[t], b[t]))
  const dirty = dirtyTabs.length > 0

  useEffect(() => { setUnsavedGuard(() => dirty); return () => setUnsavedGuard(null) }, [dirty])

  const edits = (only?: 'thumb'): ChannelEdits => {
    const e: ChannelEdits = {}
    if (only !== 'thumb') {
      if (form.name !== base.name) e.name = form.name
      if (form.language !== base.language) e.language = form.language
      if (!same(form.defaults, base.defaults)) e.defaults = form.defaults
      if (form.drive !== base.drive) e.driveUrl = form.drive
      if (form.style && !same(form.style, base.style)) e.style = form.style
    }
    if (form.thumb && !same(form.thumb, base.thumb)) e.thumb = form.thumb
    return e
  }
  /** Write what changed (only the thumbnail profile with only = 'thumb', before a preview). */
  const save = async (only?: 'thumb'): Promise<boolean> => {
    if (invalid) { setErr(invalid); return false }
    const e = edits(only)
    if (!Object.keys(e).length) return true
    setErr(''); setSaving(true)
    try {
      await api.channels.save(ch.id, e)
      const saved = { ...form }
      setBase((x) => ({ ...x, ...(only ? { thumb: saved.thumb } : saved) }))
      await loadFiles(!only)
      if (!only) {
        setMsg(ch.projects ? 'Đã lưu. Dự án đã có đổi theo khi bấm “Cập nhật theo kênh” trong dự án.' : 'Đã lưu')
        setTimeout(() => setMsg(''), 6000)
      }
      return true
    } catch (x) { setErr(errMsg(x)); return false } finally { setSaving(false) }
  }
  const discard = () => { setForm(base); setInvalid(''); setErr('') }

  const set = (p: Partial<ChannelForm>) => setForm((x) => ({ ...x, ...p }))
  const setDefaults = (p: Partial<ChannelDefaults>) => setForm((x) => ({ ...x, defaults: { ...x.defaults, ...p } }))
  const setStyle = (p: Partial<ChannelStyle>) => setForm((x) => (x.style ? { ...x, style: { ...x.style, style: { ...x.style.style, ...p } } } : x))
  const setStyleGuide = (guide: string) => setForm((x) => (x.style ? { ...x, style: { ...x.style, guide } } : x))
  const setThumb = (p: Partial<ThumbStyle>) => setForm((x) => (x.thumb ? { ...x, thumb: { ...x.thumb, style: { ...x.thumb.style, ...p } } } : x))
  const setThumbGuide = (guide: string) => setForm((x) => (x.thumb ? { ...x, thumb: { ...x.thumb, guide } } : x))

  return {
    ch, form, base, fonts, dirty, dirtyTabs, saving, err, msg, invalid,
    set, setDefaults, setStyle, setStyleGuide, setThumb, setThumbGuide, setInvalid, setErr,
    save, discard, reloadFiles: () => loadFiles(true), refreshFonts: async () => setFonts((await api.thumbProfile.get(ch.id)).fonts)
  }
}
export type ChannelEditor = ReturnType<typeof useChannelEditor>
