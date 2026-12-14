import { useEffect, useState, type ReactNode } from 'react'
import type { ChannelDefaults, MusicMood, ProjectSummary, SfxSound, SfxStyle, ThumbPreview, ThumbStyle } from '@shared/types'
import { LANGUAGES, languageName, titleRulesOf } from '@shared/types'
import { api, errMsg } from '../../lib'
import { PALETTES, soundName } from '../../sounds'
import { GoogleAccount, TitleRulesForm } from '../ChannelDefaults'
import SfxLibrary from '../SfxLibrary'
import MusicLibrary from '../MusicLibrary'
import StockLibrary from '../StockLibrary'
import { same, type ChannelEditor } from './editor'

// ------------------------------------------------------------------ shared pieces

/** A titled block of the channel page; the longer explanation sits behind ⓘ. */
export function Section(props: { title: ReactNode; hint?: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="card ch-sec">
      <div className="ch-sec-head">
        <h2>{props.title}</h2>
        {props.hint && <span className="ch-info" title={props.hint}>ⓘ</span>}
        <div className="grow" />
        {props.right}
      </div>
      {props.children}
    </section>
  )
}

/** A long text (a guide, the notes): a few lines until opened. */
function LongText(props: { label: string; value: string; onChange: (v: string) => void; rows?: number; mono?: boolean; placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const lines = props.value.split('\n').length
  const rows = open ? Math.max(props.rows ?? 6, Math.min(lines + 2, 40)) : (props.rows ?? 6)
  return (
    <label className="field">
      <span className="row"><span className="grow">{props.label}</span>
        <span className="small muted">{props.value.length.toLocaleString('vi')} ký tự</span>
        {lines > (props.rows ?? 6) && <button type="button" className="ghost small" onClick={(e) => { e.preventDefault(); setOpen(!open) }}>{open ? 'Thu gọn ▴' : 'Mở rộng ▾'}</button>}
      </span>
      <textarea className={props.mono ? 'mono' : ''} rows={rows} value={props.value} placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)} />
    </label>
  )
}

const num = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? undefined : Number(v))
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

// One player for every "▶": a new click stops the sound still playing.
const player = new Audio()
function usePlayer(ed: ChannelEditor) {
  return (name: string | null | undefined) => {
    if (!name) return
    api.audio.sfxSample(name).then((url) => { player.pause(); player.src = url; return player.play() }).catch((e) => ed.setErr(errMsg(e)))
  }
}

// ------------------------------------------------------------------ Chung

export function GeneralTab({ ed }: { ed: ChannelEditor }) {
  const f = ed.form, d = f.defaults
  return <>
    <Section title="Kênh" hint="Đổi tên không di chuyển thư mục kênh. Ngôn ngữ quyết định chữ trên thumbnail, tiêu đề và mô tả video.">
      <div className="grid2">
        <label className="field"><span>Tên kênh</span><input value={f.name} onChange={(e) => ed.set({ name: e.target.value })} /></label>
        <label className="field"><span>Ngôn ngữ</span>
          <select value={f.language} onChange={(e) => ed.set({ language: e.target.value })}>
            {LANGUAGES.map(([c, label]) => <option key={c} value={c}>{label} ({c})</option>)}
          </select></label>
      </div>
    </Section>
    <Section title="Dự án mới" hint="Điền sẵn khi tạo dự án trong kênh; đổi được cho từng video.">
      <div className="grid2">
        <label className="field"><span>Cách làm</span>
          <select value={d.mode} onChange={(e) => ed.setDefaults({ mode: e.target.value as ChannelDefaults['mode'] })}>
            <option value="guided">Có duyệt</option><option value="auto">Tự động hoàn toàn</option>
          </select></label>
        <label className="check" style={{ alignSelf: 'end', marginBottom: 14 }}>
          <input type="checkbox" checked={d.light} onChange={(e) => ed.setDefaults({ light: e.target.checked })} /> Tạo thêm bản nhẹ 720p để xem trước
        </label>
      </div>
    </Section>
    <Section title="Google Drive" hint="Tài khoản dùng để nhập đầu vào từ Drive và tải video lên. Kênh chưa đăng nhập riêng thì dùng tài khoản chung trong Cài đặt. Token được mã hoá, chỉ app dùng; agent không thấy.">
      <GoogleAccount channel={ed.ch} />
      <label className="field" style={{ marginTop: 12 }}><span>Thư mục Drive giao bài (link thư mục; để trống: không có)</span>
        <input value={f.drive} onChange={(e) => ed.set({ drive: e.target.value })} placeholder="https://drive.google.com/drive/folders/..." />
      </label>
      <p className="small muted">Dự án mới được chọn sẵn “tải kết quả lên thư mục này”; bạn vẫn bấm tải lên ở bước Bàn giao.</p>
    </Section>
  </>
}

// ------------------------------------------------------------------ Nội dung

export function ContentTab({ ed }: { ed: ChannelEditor }) {
  const d = ed.form.defaults
  const title = titleRulesOf(ed.form.language, d.title)
  return <>
    <Section title="Mô tả yêu cầu mặc định" hint="Điền sẵn khi tạo dự án; sửa được cho từng video.">
      <LongText label="Mô tả yêu cầu" rows={4} value={d.brief} onChange={(v) => ed.setDefaults({ brief: v })}
        placeholder="Ví dụ: phim tài liệu lịch sử trầm, ưu tiên tư liệu phạm vi công cộng, có thẻ chương…" />
    </Section>
    <Section title="Ghi chú cho agent" hint="Agent đọc ở mọi dự án của kênh. Dự án đã có nhận bản mới khi bấm “Cập nhật theo kênh”.">
      <LongText label="Giọng văn, nguồn nên dùng / tránh, những điều video của kênh luôn / không bao giờ làm" rows={5} value={d.notes}
        onChange={(v) => ed.setDefaults({ notes: v })} />
    </Section>
    <Section title="Tiêu đề video" hint="Agent viết vài phương án tiêu đề YouTube theo hướng dẫn này, chọn một và kiểm tra độ dài; bạn chọn lại hoặc sửa ở tab Bàn giao của dự án.">
      <TitleRulesForm value={title} onChange={(t) => ed.setDefaults({ title: t })} />
    </Section>
    {ed.form.style && (
      <Section title="Hướng dẫn sản xuất (guide.md)" hint="Viết bằng lời: giọng điệu, chọn tư liệu nào, loại gì, chọn nhạc và dùng sound effect thế nào, mô tả video ra sao. Agent đọc trước khi làm và theo ở mọi công đoạn.">
        <LongText label="Hướng dẫn cho agent (tiếng Anh, theo cấu trúc của mẫu)" rows={12} mono value={ed.form.style.guide} onChange={ed.setStyleGuide} />
      </Section>
    )}
  </>
}

// ------------------------------------------------------------------ Video

const TEXT_COLORS: [string, string][] = [
  ['title', 'Tiêu đề mở đầu'], ['subtitle', 'Phụ đề mở đầu'], ['chapter_number', 'Số chương'], ['chapter_title', 'Tên chương'],
  ['chapter_rule', 'Vạch thẻ chương'], ['label_bg', 'Nền nhãn tên'], ['label_bar', 'Vạch nhãn tên'], ['label_text', 'Chữ nhãn tên'],
  ['sub_text', 'Chữ phụ đề'], ['sub_stroke', 'Viền phụ đề']
]
const ADD_FONT = '__add__'

export function VideoTab({ ed }: { ed: ChannelEditor }) {
  const st = ed.form.style?.style
  const th = ed.form.thumb?.style
  const look = st?.look ?? {}
  const grade = look.grade ?? {}
  const r = ed.form.defaults.render
  const setLook = (p: Partial<NonNullable<typeof look>>) => ed.setStyle({ look: { ...look, ...p } })
  const setR = (p: ChannelDefaults['render']) => ed.setDefaults({ render: clean({ ...r, ...p }) })
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  useEffect(() => { api.projects.list().then((l) => setProjects(l.filter((p) => p.channelId === ed.ch.id))) }, [ed.ch.id])
  const fromProject = async (pid: string) => {
    if (!pid) return
    try { const got = await api.channels.defaultsFromProject(pid); ed.setDefaults({ render: got.render, audio: got.audio }) } catch (e) { ed.setErr(errMsg(e)) }
  }
  const fonts = th?.font_files ?? {}
  const pickFont = async (role: 'sans' | 'serif', v: string) => {
    if (v !== ADD_FONT) return ed.setThumb({ font_files: { ...fonts, [role]: v } })
    try {
      const file = await api.thumbProfile.addFont(ed.ch.id)
      if (file) { await ed.refreshFonts(); ed.setThumb({ font_files: { ...fonts, [role]: file } }) }
    } catch (e) { ed.setErr(errMsg(e)) }
  }
  const fontSelect = (role: 'sans' | 'serif', label: string) => (
    <label className="field"><span>{label}</span>
      <select value={fonts[role] ?? ''} onChange={(e) => pickFont(role, e.target.value)}>
        {!ed.fonts.some((x) => x.value === fonts[role]) && <option value={fonts[role] ?? ''}>{fonts[role] || '— chưa chọn —'}</option>}
        {ed.fonts.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
        <option value={ADD_FONT}>+ Tải font lên (.ttf, .otf)…</option>
      </select></label>
  )
  return <>
    {st?.name && <p className="small muted">Phong cách sản xuất bắt đầu từ mẫu <b>{st.name}</b>{st.description ? `: ${st.description}` : '.'} Đổi mẫu khác ở nút ⋯ đầu trang.</p>}
    {th && st && (
      <Section title="Font" hint="Hai font của kênh dùng cho cả video và thumbnail. Đổi font thì các đoạn video có chữ được render lại ở lần sau.">
        <div className="grid2">
          {fontSelect('sans', 'Font không chân (đậm)')}
          {fontSelect('serif', 'Font có chân')}
        </div>
        <div className="grid3">
          {(['card', 'label', 'subtitle'] as const).map((k) => (
            <label key={k} className="field"><span>{k === 'card' ? 'Thẻ chương, tiêu đề' : k === 'label' ? 'Nhãn tên' : 'Phụ đề'} dùng</span>
              <select value={look.fonts?.[k] ?? 'serif'} onChange={(e) => setLook({ fonts: { ...look.fonts, [k]: e.target.value as 'serif' | 'sans' } })}>
                <option value="serif">Font có chân</option>
                <option value="sans">Font không chân</option>
              </select></label>
          ))}
        </div>
      </Section>
    )}
    {st && (
      <Section title="Màu sắc" hint="Đổi hình thì lần render sau các đoạn video được dựng lại theo diện mạo mới.">
        <div className="grid3">
          <label className="field"><span>Độ bão hoà màu: {Number(grade.saturation ?? 1).toFixed(2)} {Number(grade.saturation ?? 1) < 0.85 ? '(ngả cũ)' : ''}</span>
            <input type="range" min={0} max={1.3} step={0.02} value={Number(grade.saturation ?? 1)} onChange={(e) => setLook({ grade: { ...grade, saturation: Number(e.target.value) } })} /></label>
          <label className="field"><span>Ấm / lạnh: {warmth(grade.tint)}</span>
            <input type="range" min={-0.12} max={0.12} step={0.01} value={warmthValue(grade.tint)} onChange={(e) => setLook({ grade: { ...grade, tint: tintOf(Number(e.target.value)) } })} /></label>
          <label className="field"><span>Tối viền khung (vignette): {Number(look.vignette ?? 0).toFixed(2)}</span>
            <input type="range" min={0} max={0.8} step={0.05} value={Number(look.vignette ?? 0)} onChange={(e) => setLook({ vignette: Number(e.target.value) })} /></label>
        </div>
        <div className="field"><span>Màu chữ</span>
          <div className="row color-row">
            {TEXT_COLORS.map(([k, label]) => (
              <label key={k} className="color-pick small">
                <input type="color" value={look.colors?.[k] ?? '#ffffff'} onChange={(e) => setLook({ colors: { ...look.colors, [k]: e.target.value.toUpperCase() } })} />
                {label}
              </label>
            ))}
          </div>
        </div>
      </Section>
    )}
    <Section title="Phụ đề và chuyển cảnh" hint="Thiết lập cho dự án mới; mỗi dự án chỉnh lại được."
      right={<select className="small" value="" onChange={(e) => fromProject(e.target.value)} disabled={!projects.length}
        title="Chép thiết lập hình (ở đây) và âm thanh (tab Âm thanh) từ một dự án của kênh">
        <option value="">{projects.length ? 'Lấy từ một dự án…' : 'Kênh chưa có dự án'}</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>}>
      <div className="grid2">
        <label className="check"><input type="checkbox" checked={r.subtitles !== false} onChange={(e) => setR({ subtitles: e.target.checked ? undefined : false })} /> Phụ đề in trên hình</label>
        <label className="field"><span>Cỡ phụ đề (mặc định 54)</span>
          <input type="number" min={30} max={90} value={r.sub_size ?? ''} placeholder="54" onChange={(e) => setR({ sub_size: num(e.target.value) })} /></label>
        <label className="field"><span>Hạt phim (0 = tắt, mặc định 2.5)</span>
          <input type="number" min={0} max={8} step={0.5} value={r.grain ?? ''} placeholder="2.5" onChange={(e) => setR({ grain: num(e.target.value) })} /></label>
        <label className="field"><span>Chuyển cảnh mờ dần (giây, mặc định 0.7)</span>
          <input type="number" min={0} max={2} step={0.1} value={r.crossfade ?? ''} placeholder="0.7" onChange={(e) => setR({ crossfade: num(e.target.value) })} /></label>
      </div>
    </Section>
    <StockLibrary channel={ed.ch} />
    <p className="small muted">Agent chọn và loại tư liệu thế nào nằm trong Hướng dẫn sản xuất (tab Nội dung).</p>
  </>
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

// ------------------------------------------------------------------ Âm thanh

const MOOD_VI: [MusicMood, string][] = [['somber', 'Trầm buồn'], ['tense', 'Căng thẳng'], ['hopeful', 'Hy vọng / vui'], ['calm', 'Êm dịu']]
const MOMENTS: [keyof SfxStyle['accents'], string][] = [['opening', 'Tiêu đề mở đầu'], ['chapter', 'Thẻ chương'], ['map', 'Bản đồ'], ['label', 'Nhãn tên']]

export function AudioTab({ ed }: { ed: ChannelEditor }) {
  const [sounds, setSounds] = useState<SfxSound[]>([])
  useEffect(() => { api.audio.sfxCatalog().then(setSounds).catch(() => {}) }, [])
  const listen = usePlayer(ed)
  const st = ed.form.style?.style
  const a = ed.form.defaults.audio
  const setA = (p: ChannelDefaults['audio']) => ed.setDefaults({ audio: clean({ ...a, ...p }) })
  const music = st?.music ?? {}
  const moods = music.moods ?? []
  const sfx = (st?.sfx ?? {}) as SfxStyle
  const setSfx = (p: Partial<SfxStyle>) => ed.setStyle({ sfx: { ...sfx, ...p } })
  const allowed = sfx.sounds ?? []
  const accentSounds = sounds.filter((x) => !x.bed)
  const play = (name: string | null | undefined, title = 'Nghe thử âm này') => (
    <button type="button" className="ghost small" title={title} disabled={!name} onClick={(e) => { e.preventDefault(); listen(name) }}>▶</button>
  )
  return <>
    <Section title="Nhạc nền" hint="Agent soạn nhạc nền theo bảng âm của kênh, chọn một trong các tâm trạng được phép theo nội dung từng video.">
      {st && <div className="grid2">
        <label className="field"><span>Bảng âm</span>
          <select value={String(music.palette ?? 'chamber')} onChange={(e) => ed.setStyle({ music: { ...music, palette: e.target.value } })}>
            {PALETTES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <div className="field"><span>Tâm trạng agent được chọn</span>
          <div className="row">{MOOD_VI.map(([k, l]) => (
            <label key={k} className="check small"><input type="checkbox" checked={moods.includes(k)}
              onChange={(e) => ed.setStyle({ music: { ...music, moods: e.target.checked ? [...moods, k] : moods.filter((x) => x !== k) } })} /> {l}</label>
          ))}</div>
        </div>
      </div>}
      <h4>Dự án mới</h4>
      <div className="grid3">
        <label className="field"><span>Nhạc nền</span>
          <select value={a.music === false ? 'off' : a.music === true ? 'on' : ''} onChange={(e) => setA({ music: e.target.value === '' ? undefined : e.target.value === 'on' })}>
            <option value="">Agent tự quyết</option><option value="on">Có nhạc nền</option><option value="off">Không nhạc nền</option>
          </select></label>
        <label className="field"><span>Tâm trạng</span>
          <select value={a.mood ?? ''} onChange={(e) => setA({ mood: (e.target.value || undefined) as MusicMood | undefined })}>
            <option value="">Agent chọn theo nội dung</option>
            {MOOD_VI.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <label className="field"><span>Độ to nhạc (dB, mặc định −10)</span>
          <input type="number" min={-30} max={0} step={1} value={a.level_db ?? ''} placeholder="-10" onChange={(e) => setA({ level_db: num(e.target.value) })} /></label>
      </div>
    </Section>
    {st && (
      <Section title={<label className="check"><input type="checkbox" checked={!!sfx.enabled} onChange={(e) => setSfx({ enabled: e.target.checked })} /> Sound effect</label>}
        hint="Âm tự tạo bằng thuật toán (không vướng bản quyền), âm trong thư viện của kênh và (nếu cho phép) âm tải trên mạng. Agent dùng theo Hướng dẫn sản xuất.">
        {!sfx.enabled ? <p className="small muted">Kênh không dùng sound effect.</p> : <>
          <h4>Tự đặt theo kế hoạch cảnh</h4>
          <div className="grid2">
            {MOMENTS.map(([k, label]) => (
              <label key={k} className="field"><span>{label}</span>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <select style={{ flex: 1 }} value={sfx.accents?.[k] ?? ''} onChange={(e) => setSfx({ accents: { ...sfx.accents, [k]: e.target.value || null } })}>
                    <option value="">— không —</option>
                    {accentSounds.map((x) => <option key={x.name} value={x.name}>{soundName(x.name)}</option>)}
                  </select>
                  {play(sfx.accents?.[k])}
                </div></label>
            ))}
          </div>
          <h4>Âm tự tạo agent được dùng thêm</h4>
          <div className="ch-chips">{sounds.filter((x) => !x.bed || sfx.ambience).map((x) => (
            <span key={x.name} className={`ch-chip ${allowed.includes(x.name) ? 'on' : ''}`} title={x.what}>
              <label className="check small"><input type="checkbox" checked={allowed.includes(x.name)}
                onChange={(e) => setSfx({ sounds: e.target.checked ? [...allowed, x.name] : allowed.filter((y) => y !== x.name) })} /> {soundName(x.name)}</label>
              {play(x.name)}
            </span>
          ))}</div>
          <h4>Mật độ và độ to</h4>
          <div className="grid3">
            <label className="field"><span>Tối đa âm nhấn mỗi phút</span>
              <input type="number" min={0} max={30} value={sfx.max_per_minute ?? 0} onChange={(e) => setSfx({ max_per_minute: Number(e.target.value) })} /></label>
            <label className="field"><span>Âm nhấn so với lời đọc: {sfx.accent_db} dB</span>
              <input type="range" min={-30} max={-6} step={1} value={sfx.accent_db ?? -16} onChange={(e) => setSfx({ accent_db: Number(e.target.value) })} /></label>
            <label className="field"><span>Âm nền so với lời đọc: {sfx.ambience_db} dB</span>
              <input type="range" min={-40} max={-14} step={1} value={sfx.ambience_db ?? -28} onChange={(e) => setSfx({ ambience_db: Number(e.target.value) })} /></label>
          </div>
          <label className="check small"><input type="checkbox" checked={!!sfx.ambience} onChange={(e) => setSfx({ ambience: e.target.checked })} /> Dùng âm nền dưới cảnh (gió, mưa, sóng…), tự hạ khi có lời đọc</label>
          <h4>Tải âm trên mạng</h4>
          <div className="row">
            <label className="check small" title="Không bao giờ lấy âm phi thương mại (NC) hay không rõ giấy phép. Âm CC BY được ghi công trong mô tả video.">
              <input type="checkbox" checked={!!sfx.online?.enabled}
                onChange={(e) => setSfx({ online: { sources: ['commons', 'freesound'], licenses: ['cc0', 'pd', 'cc-by'], ...sfx.online, enabled: e.target.checked } })} /> Cho agent tìm và tải âm</label>
            {sfx.online?.enabled && <>
              {([['commons', 'Wikimedia Commons'], ['freesound', 'Freesound (cần API key trong Cài đặt)']] as const).map(([k, l]) => (
                <label key={k} className="check small"><input type="checkbox" checked={sfx.online!.sources.includes(k)}
                  onChange={(e) => setSfx({ online: { ...sfx.online!, sources: e.target.checked ? [...sfx.online!.sources, k] : sfx.online!.sources.filter((x) => x !== k) } })} /> {l}</label>
              ))}
            </>}
          </div>
          {sfx.online?.enabled && <div className="row">
            <span className="small muted">Giấy phép:</span>
            {([['cc0', 'CC0'], ['pd', 'Public domain'], ['cc-by', 'CC BY (ghi công)'], ['cc-by-sa', 'CC BY-SA']] as const).map(([k, l]) => (
              <label key={k} className="check small"><input type="checkbox" checked={sfx.online!.licenses.includes(k)}
                onChange={(e) => setSfx({ online: { ...sfx.online!, licenses: e.target.checked ? [...sfx.online!.licenses, k] : sfx.online!.licenses.filter((x) => x !== k) } })} /> {l}</label>
            ))}
          </div>}
        </>}
      </Section>
    )}
    <MusicLibrary channel={ed.ch} />
    <SfxLibrary channel={ed.ch} />
    <p className="small muted">Agent chọn tâm trạng và dùng sound effect thế nào nằm trong Hướng dẫn sản xuất (tab Nội dung).</p>
  </>
}

// ------------------------------------------------------------------ Thumbnail

const LAYOUTS: [string, string][] = [['left', 'Chữ trái'], ['right', 'Chữ phải'], ['split', 'Hai khung'], ['center', 'Chữ dưới']]
const THUMB_COLORS: [string, string][] = [
  ['headline', 'Headline'], ['headline_punch', 'Dòng chốt'], ['headline_stroke', 'Viền chữ'],
  ['label_band', 'Dải nhãn'], ['label_text', 'Chữ nhãn'], ['brand', 'Tên kênh']
]

export function ThumbnailTab({ ed, onReset, onFonts }: { ed: ChannelEditor; onReset: () => void; onFonts: () => void }) {
  const [json, setJson] = useState<string | null>(null)
  const [preview, setPreview] = useState<ThumbPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [stamp, setStamp] = useState(0)
  const th = ed.form.thumb
  if (!th) return null
  const style = th.style
  const text = style.text ?? {}
  const words = text.count === 'words'
  const layouts = style.layouts ?? []
  const pv = style.preview ?? {}
  const thumbDirty = !same(ed.form.thumb, ed.base.thumb)
  const fontName = (v?: string) => ed.fonts.find((x) => x.value === v)?.label ?? v ?? '—'

  const run = async () => {
    if (thumbDirty && !(await ed.save('thumb'))) return
    setBusy(true); ed.setErr('')
    try { setPreview(await api.thumbProfile.preview(ed.ch.id)); setStamp(Date.now()) } catch (e) { ed.setErr(errMsg(e)) }
    setBusy(false)
  }
  const typeJson = (v: string) => {
    setJson(v)
    try { ed.set({ thumb: { ...th, style: JSON.parse(v) as ThumbStyle } }); ed.setInvalid('') } catch (e) { ed.setInvalid(`style.json không hợp lệ: ${(e as Error).message}`) }
  }
  const limit = (k: 'headline_max' | 'line_max' | 'label_max', label: string) => (
    <label className="field"><span>{label} ({words ? 'từ' : 'ký tự'})</span>
      <input type="number" min={1} max={60} value={Number(text[k] ?? 0)} onChange={(e) => ed.setThumb({ text: { ...text, [k]: Number(e.target.value) } })} /></label>
  )

  return (
    <div className="ch-two">
      <div>
        {style.language && style.language !== ed.form.language && (
          <div className="banner warn small">Hồ sơ thumbnail đang theo {languageName(style.language)}, còn kênh là {languageName(ed.form.language)}.{' '}
            <button className="small" onClick={onReset}>Dùng mẫu {languageName(ed.form.language)}…</button></div>
        )}
        {json === null ? <>
          <Section title="Chữ" hint="Agent viết headline và nhãn trong các giới hạn này; check.py đếm theo cách đếm của kênh.">
            <div className="grid2">
              <label className="field"><span>Tên kênh in trên thumbnail (để trống: không in)</span>
                <input value={style.channel ?? ''} onChange={(e) => ed.setThumb({ channel: e.target.value })} /></label>
              <label className="field"><span>Cách đếm chữ</span>
                <select value={text.count ?? 'chars'} onChange={(e) => ed.setThumb({ text: { ...text, count: e.target.value as 'chars' | 'words' } })}>
                  <option value="chars">Theo ký tự (tiếng Nhật, Trung)</option>
                  <option value="words">Theo từ (tiếng Anh, Việt…)</option>
                </select></label>
            </div>
            <div className="grid3">
              {limit('headline_max', 'Headline tối đa')}
              {limit('line_max', 'Mỗi dòng tối đa')}
              {limit('label_max', 'Nhãn tối đa')}
            </div>
            <p className="small muted">Font: {fontName(style.font_files?.sans)} · {fontName(style.font_files?.serif)} <button className="ghost small" onClick={onFonts}>Đổi ở tab Video</button></p>
          </Section>
          <Section title="Bố cục và màu">
            <div className="field"><span>Bố cục được dùng</span>
              <div className="row">
                {LAYOUTS.map(([v, label]) => (
                  <label key={v} className="check small"><input type="checkbox" checked={layouts.includes(v)}
                    onChange={(e) => ed.setThumb({ layouts: e.target.checked ? [...layouts, v] : layouts.filter((x) => x !== v) })} /> {label}</label>
                ))}
                <label className="check small" title="Gạch ngắn dưới dòng hook của kiểu thumbnail cũ (hook + tiêu đề)">
                  <input type="checkbox" checked={style.motif?.underline !== false} onChange={(e) => ed.setThumb({ motif: { ...style.motif, underline: e.target.checked } })} /> Gạch chân hook
                </label>
              </div>
            </div>
            <div className="field"><span>Màu</span>
              <div className="row color-row">
                {THUMB_COLORS.map(([k, label]) => (
                  <label key={k} className="color-pick small">
                    <input type="color" value={style.colors?.[k] ?? '#ffffff'} onChange={(e) => ed.setThumb({ colors: { ...style.colors, [k]: e.target.value.toUpperCase() } })} />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </Section>
          <Section title="Hướng dẫn viết thumbnail (guide.md)" hint="Agent đọc trước khi viết chữ: ví dụ headline, câu sáo cần tránh, cách viết nhãn, ảnh nên và không nên dùng.">
            <LongText label="Hướng dẫn (tiếng Anh)" rows={10} mono value={th.guide} onChange={ed.setThumbGuide} />
          </Section>
        </> : (
          <Section title="style.json (nâng cao)" right={<button className="ghost small" disabled={!!ed.invalid} onClick={() => setJson(null)}>Về biểu mẫu</button>}>
            <textarea className="mono" rows={24} value={json} onChange={(e) => typeJson(e.target.value)} style={{ width: '100%' }} />
            {ed.invalid && <div className="banner error small">{ed.invalid}</div>}
          </Section>
        )}
        {json === null && <button className="ghost small" onClick={() => setJson(JSON.stringify(style, null, 2))}>Sửa style.json…</button>}
      </div>
      <div className="ch-side">
        <Section title="Xem trước" hint="Dựng hai thumbnail mẫu theo hồ sơ (ảnh có sẵn, chữ mẫu bên dưới) và chạy check.py. Thumbnail thật dùng ảnh tư liệu của từng video.">
          <div className="grid2">
            <label className="field"><span>Dòng 1</span>
              <input value={pv.headline?.[0] ?? ''} onChange={(e) => ed.setThumb({ preview: { ...pv, headline: [e.target.value, pv.headline?.[1] ?? ''] } })} /></label>
            <label className="field"><span>Dòng chốt</span>
              <input value={pv.headline?.[1] ?? ''} onChange={(e) => ed.setThumb({ preview: { ...pv, headline: [pv.headline?.[0] ?? '', e.target.value] } })} /></label>
          </div>
          <label className="field"><span>Nhãn</span>
            <input value={pv.label ?? ''} onChange={(e) => ed.setThumb({ preview: { ...pv, label: e.target.value } })} /></label>
          <button disabled={busy || ed.saving || !!ed.invalid} onClick={run}>{busy ? 'Đang dựng…' : thumbDirty ? 'Lưu thumbnail & xem trước' : 'Xem trước'}</button>
          {preview && (
            <div className="ch-previews">
              {preview.images.map((im) => {
                const bad = im.check.filter((c) => !c.ok)
                return (
                  <div key={im.layout}>
                    <img src={`vidcc://c/${ed.ch.id}/${im.file}?v=${stamp}`} alt={im.layout} />
                    <div className={`small ${bad.length ? 'warn-text' : 'ok'}`}>{bad.length ? `${bad.length} điểm chưa đạt` : '✓ Đạt check.py'}</div>
                    {bad.map((c, i) => <div key={i} className={`small ${c.hard ? 'bad' : 'warn-text'}`}>{c.hard ? '✗' : '!'} {c.text}</div>)}
                  </div>
                )
              })}
            </div>
          )}
        </Section>
      </div>
    </div>
  )
}
