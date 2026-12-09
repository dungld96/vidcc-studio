import { useEffect, useState } from 'react'
import type { ChannelStyle, ChannelSummary, MusicMood, SfxSound, SfxStyle, StyleTemplate } from '@shared/types'
import { api, errMsg } from '../lib'
import { PALETTES, soundName } from '../sounds'
import ConfirmModal, { type ConfirmState } from './ConfirmModal'

const COLORS: [string, string][] = [
  ['title', 'Tiêu đề mở đầu'], ['subtitle', 'Phụ đề mở đầu'], ['chapter_number', 'Số chương'], ['chapter_title', 'Tên chương'],
  ['chapter_rule', 'Vạch thẻ chương'], ['label_bg', 'Nền nhãn tên'], ['label_bar', 'Vạch nhãn tên'], ['label_text', 'Chữ nhãn tên'],
  ['sub_text', 'Chữ phụ đề'], ['sub_stroke', 'Viền phụ đề']
]
const MOOD_VI: [MusicMood, string][] = [['somber', 'Trầm buồn'], ['tense', 'Căng thẳng'], ['hopeful', 'Hy vọng / vui'], ['calm', 'Êm dịu']]
const MOMENTS: [keyof SfxStyle['accents'], string][] = [['opening', 'Tiêu đề mở đầu'], ['chapter', 'Thẻ chương'], ['map', 'Bản đồ'], ['label', 'Nhãn tên']]

// One player for the "▶" buttons: a new click stops the sound still playing.
const player = new Audio()

/** "⚙ Kênh → Phong cách sản xuất" (1.9): the channel's look, music and sound effects (style.json) and the guide the agent
 * follows (guide.md). New projects copy it; existing ones take it with "Cập nhật theo kênh". */
export default function StyleEditor(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [st, setSt] = useState<ChannelStyle | null>(null)
  const [guide, setGuide] = useState('')
  const [templates, setTemplates] = useState<StyleTemplate[]>([])
  const [sounds, setSounds] = useState<SfxSound[]>([])
  const [dirty, setDirty] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const listen = (name: string | null | undefined) => {
    if (!name) return
    setErr('')
    api.audio.sfxSample(name).then((url) => { player.pause(); player.src = url; return player.play() }).catch((e) => setErr(errMsg(e)))
  }
  const load = () => api.style.get(ch.id).then((r) => { setSt(r.style); setGuide(r.guide); setDirty(false) }).catch((e) => setErr(errMsg(e)))
  useEffect(() => {
    load()
    api.style.templates().then(setTemplates).catch(() => {})
    api.audio.sfxCatalog().then(setSounds).catch(() => {})
  }, [ch.id])
  if (!st) return err ? <div className="banner error">{err}</div> : null

  const look = st.look ?? {}
  const music = st.music ?? {}
  const sfx = (st.sfx ?? {}) as SfxStyle
  const set = (patch: Partial<ChannelStyle>) => { setSt({ ...st, ...patch }); setDirty(true) }
  const setLook = (patch: Partial<NonNullable<ChannelStyle['look']>>) => set({ look: { ...look, ...patch } })
  const setSfx = (patch: Partial<SfxStyle>) => set({ sfx: { ...sfx, ...patch } })
  const save = async () => {
    setErr('')
    try {
      await api.style.save(ch.id, st, guide)
      await load()
      setMsg(ch.projects ? 'Đã lưu. Dự án đã có giữ phong cách cũ tới khi bạn bấm “Cập nhật theo kênh” trong dự án.' : 'Đã lưu')
      setTimeout(() => setMsg(''), 6000)
    } catch (e) { setErr(errMsg(e)) }
  }
  const useTemplate = (t: StyleTemplate) => setConfirm({
    title: `Dùng mẫu “${t.name}”?`,
    body: <p>Diện mạo video, nhạc nền, sound effect và hướng dẫn sản xuất (guide.md) của kênh trở về mẫu “{t.name}”. Bản hiện tại được lưu trong thư mục versions/ của kênh.</p>,
    cancel: 'Giữ phong cách hiện tại', confirm: 'Dùng mẫu',
    onConfirm: async () => { try { await api.style.reset(ch.id, t.id); await load() } catch (e) { setErr(errMsg(e)) } }
  })
  const grade = look.grade ?? {}
  const moods = music.moods ?? []
  const allowed = sfx.sounds ?? []
  const accentSounds = sounds.filter((x) => !x.bed)

  return (
    <section className="card style-editor">
      <div className="row">
        <h2 className="grow">Phong cách sản xuất</h2>
        <select value="" onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) useTemplate(t) }}>
          <option value="">Đổi sang mẫu…</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.id === st.template ? ' (đang dùng)' : ''}</option>)}
        </select>
      </div>
      <p className="small muted">Bản sắc của kênh: video trông thế nào, nhạc và sound effect ra sao, và hướng dẫn agent làm video (chọn tư liệu, loại gì, dùng âm thế nào). Bắt đầu từ mẫu “{templates.find((t) => t.id === st.template)?.name ?? st.template}”. Thư mục: <code>{ch.dir}/style</code></p>

      <h3>Hình</h3>
      <div className="grid3">
        <label className="field"><span>Độ bão hoà màu: {Number(grade.saturation ?? 1).toFixed(2)} {Number(grade.saturation ?? 1) < 0.85 ? '(ngả cũ)' : ''}</span>
          <input type="range" min={0} max={1.3} step={0.02} value={Number(grade.saturation ?? 1)} onChange={(e) => setLook({ grade: { ...grade, saturation: Number(e.target.value) } })} /></label>
        <label className="field"><span>Ấm / lạnh: {warmth(grade.tint)}</span>
          <input type="range" min={-0.12} max={0.12} step={0.01} value={warmthValue(grade.tint)} onChange={(e) => setLook({ grade: { ...grade, tint: tintOf(Number(e.target.value)) } })} /></label>
        <label className="field"><span>Tối viền khung (vignette): {Number(look.vignette ?? 0).toFixed(2)}</span>
          <input type="range" min={0} max={0.8} step={0.05} value={Number(look.vignette ?? 0)} onChange={(e) => setLook({ vignette: Number(e.target.value) })} /></label>
      </div>
      <div className="grid3">
        {(['card', 'label', 'subtitle'] as const).map((k) => (
          <label key={k} className="field"><span>Font {k === 'card' ? 'thẻ chương, tiêu đề' : k === 'label' ? 'nhãn tên' : 'phụ đề'}</span>
            <select value={look.fonts?.[k] ?? 'serif'} onChange={(e) => setLook({ fonts: { ...look.fonts, [k]: e.target.value as 'serif' | 'sans' } })}>
              <option value="serif">Có chân</option>
              <option value="sans">Không chân (đậm)</option>
            </select></label>
        ))}
      </div>
      <div className="row color-row">
        {COLORS.map(([k, label]) => (
          <label key={k} className="color-pick small">
            <input type="color" value={look.colors?.[k] ?? '#ffffff'} onChange={(e) => setLook({ colors: { ...look.colors, [k]: e.target.value.toUpperCase() } })} />
            {label}
          </label>
        ))}
      </div>
      <p className="small muted">Đổi hình thì lần render sau các đoạn video được dựng lại theo diện mạo mới.</p>

      <h3>Nhạc nền tự soạn</h3>
      <div className="grid2">
        <label className="field"><span>Bảng âm</span>
          <select value={String(music.palette ?? 'chamber')} onChange={(e) => set({ music: { ...music, palette: e.target.value } })}>
            {PALETTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <div className="field"><span>Tâm trạng agent được chọn</span>
          <div className="row">{MOOD_VI.map(([k, l]) => (
            <label key={k} className="check small"><input type="checkbox" checked={moods.includes(k)}
              onChange={(e) => set({ music: { ...music, moods: e.target.checked ? [...moods, k] : moods.filter((x) => x !== k) } })} /> {l}</label>
          ))}</div>
        </div>
      </div>

      <h3>Sound effect</h3>
      <label className="check"><input type="checkbox" checked={!!sfx.enabled} onChange={(e) => setSfx({ enabled: e.target.checked })} /> Kênh dùng sound effect</label>
      {sfx.enabled && <>
        <div className="grid2">
          {MOMENTS.map(([k, label]) => (
            <label key={k} className="field"><span>Tự động ở {label.toLowerCase()}</span>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <select style={{ flex: 1 }} value={sfx.accents?.[k] ?? ''} onChange={(e) => setSfx({ accents: { ...sfx.accents, [k]: e.target.value || null } })}>
                  <option value="">— không —</option>
                  {accentSounds.map((x) => <option key={x.name} value={x.name}>{soundName(x.name)}</option>)}
                </select>
                <button type="button" className="ghost small" title="Nghe thử âm này" disabled={!sfx.accents?.[k]}
                  onClick={(e) => { e.preventDefault(); listen(sfx.accents?.[k]) }}>▶</button>
              </div></label>
          ))}
        </div>
        <div className="grid3">
          <label className="field"><span>Tối đa âm nhấn mỗi phút</span>
            <input type="number" min={0} max={30} value={sfx.max_per_minute ?? 0} onChange={(e) => setSfx({ max_per_minute: Number(e.target.value) })} /></label>
          <label className="field"><span>Âm nhấn so với lời đọc: {sfx.accent_db} dB</span>
            <input type="range" min={-30} max={-6} step={1} value={sfx.accent_db ?? -16} onChange={(e) => setSfx({ accent_db: Number(e.target.value) })} /></label>
          <label className="field"><span>Âm nền so với lời đọc: {sfx.ambience_db} dB</span>
            <input type="range" min={-40} max={-14} step={1} value={sfx.ambience_db ?? -28} onChange={(e) => setSfx({ ambience_db: Number(e.target.value) })} /></label>
        </div>
        <label className="check small"><input type="checkbox" checked={!!sfx.ambience} onChange={(e) => setSfx({ ambience: e.target.checked })} /> Dùng âm nền dưới cảnh (gió, mưa, sóng…), tự hạ khi có lời đọc</label>
        <div className="field"><span>Tải sound effect trên mạng (agent tự tìm theo nội dung)</span>
          <div className="row">
            <label className="check small"><input type="checkbox" checked={!!sfx.online?.enabled}
              onChange={(e) => setSfx({ online: { sources: ['commons', 'freesound'], licenses: ['cc0', 'pd', 'cc-by'], ...sfx.online, enabled: e.target.checked } })} /> Cho phép</label>
            {sfx.online?.enabled && <>
              {([['commons', 'Wikimedia Commons'], ['freesound', 'Freesound (cần API key trong Cài đặt)']] as const).map(([k, l]) => (
                <label key={k} className="check small"><input type="checkbox" checked={sfx.online!.sources.includes(k)}
                  onChange={(e) => setSfx({ online: { ...sfx.online!, sources: e.target.checked ? [...sfx.online!.sources, k] : sfx.online!.sources.filter((x) => x !== k) } })} /> {l}</label>
              ))}
              <span className="small muted">· Giấy phép:</span>
              {([['cc0', 'CC0'], ['pd', 'Public domain'], ['cc-by', 'CC BY (ghi công)'], ['cc-by-sa', 'CC BY-SA']] as const).map(([k, l]) => (
                <label key={k} className="check small"><input type="checkbox" checked={sfx.online!.licenses.includes(k)}
                  onChange={(e) => setSfx({ online: { ...sfx.online!, licenses: e.target.checked ? [...sfx.online!.licenses, k] : sfx.online!.licenses.filter((x) => x !== k) } })} /> {l}</label>
              ))}
            </>}
          </div>
          <span className="small muted">Không bao giờ lấy âm phi thương mại (NC) hay không rõ giấy phép. Âm CC BY được ghi công trong mô tả video. Âm tải về nằm trong dự án; bấm “Lưu vào thư viện kênh” ở tab Âm thanh để các video sau dùng lại.</span>
        </div>
        <div className="field"><span>Âm tự tạo agent được dùng</span>
          <div className="row">{sounds.filter((x) => !x.bed || sfx.ambience).map((x) => (
            <label key={x.name} className="check small" title={x.what}><input type="checkbox" checked={allowed.includes(x.name)}
              onChange={(e) => setSfx({ sounds: e.target.checked ? [...allowed, x.name] : allowed.filter((y) => y !== x.name) })} /> {soundName(x.name)}</label>
          ))}</div>
        </div>
      </>}

      <h3>Hướng dẫn sản xuất cho agent (guide.md)</h3>
      <p className="small muted">Viết bằng lời: giọng điệu, chọn tư liệu nào, loại gì, chọn nhạc và dùng sound effect thế nào, mô tả video ra sao. Agent đọc trước khi làm và theo ở mọi công đoạn.</p>
      <textarea rows={14} value={guide} onChange={(e) => { setGuide(e.target.value); setDirty(true) }} style={{ width: '100%', fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />

      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!dirty} onClick={save}>Lưu phong cách</button>
        {dirty && <button className="ghost" onClick={load}>Bỏ thay đổi</button>}
        {msg && <span className="small">{msg}</span>}
      </div>
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </section>
  )
}

// warmth: red up and blue down by the same amount (the history template: +0.04 / -0.08 reads as "warm")
function warmthValue(t: [number, number, number] | undefined): number {
  return t ? Math.round(((t[0] - 1) - (t[2] - 1)) / 2 * 100) / 100 : 0
}
function tintOf(w: number): [number, number, number] {
  return [Math.round((1 + w) * 100) / 100, 1, Math.round((1 - w) * 100) / 100]
}
function warmth(t: [number, number, number] | undefined): string {
  const w = warmthValue(t)
  return w > 0.02 ? 'ấm (ngả vàng)' : w < -0.02 ? 'lạnh (ngả xanh)' : 'trung tính'
}
