import { useEffect, useState } from 'react'
import type { ChannelSummary, ThumbPreview, ThumbProfile, ThumbStyle } from '@shared/types'
import { languageName } from '@shared/types'
import { api, errMsg } from '../lib'
import ConfirmModal, { type ConfirmState } from './ConfirmModal'

const LAYOUTS: [string, string][] = [['left', 'Chữ trái'], ['right', 'Chữ phải'], ['split', 'Hai khung'], ['center', 'Chữ dưới']]
const COLORS: [string, string][] = [
  ['headline', 'Headline'], ['headline_punch', 'Dòng chốt'], ['headline_stroke', 'Viền chữ'],
  ['label_band', 'Dải nhãn'], ['label_text', 'Chữ nhãn'], ['brand', 'Tên kênh']
]
const ADD_FONT = '__add__'

/** "⚙ Kênh → Thumbnail" (3.5 step 2): the channel's thumbnail profile (<channel>/thumbnail/). New projects copy
 * it; existing ones take it with "Cập nhật theo kênh". */
export default function ThumbProfileEditor(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [p, setP] = useState<ThumbProfile | null>(null)
  const [style, setStyle] = useState<ThumbStyle | null>(null)
  const [guide, setGuide] = useState('')
  const [json, setJson] = useState<string | null>(null)   // advanced: the whole style.json as text
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [preview, setPreview] = useState<ThumbPreview | null>(null)
  const [stamp, setStamp] = useState(0)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)

  const load = () => api.thumbProfile.get(ch.id).then((r) => { setP(r); setStyle(r.style); setGuide(r.guide); setDirty(false); setJson(null) }).catch((e) => setErr(errMsg(e)))
  useEffect(() => { load() }, [ch.id])
  if (!p || !style) return err ? <div className="banner error">{err}</div> : null

  const set = (patch: Partial<ThumbStyle>) => { setStyle({ ...style, ...patch }); setDirty(true) }
  const text = style.text ?? {}
  const words = text.count === 'words'
  const fonts = style.font_files ?? {}
  const layouts = style.layouts ?? []
  const pv = style.preview ?? {}

  const current = (): ThumbStyle => {
    if (json === null) return style
    try { return JSON.parse(json) as ThumbStyle } catch (e) { throw new Error(`JSON không hợp lệ: ${(e as Error).message}`) }
  }
  const save = async (): Promise<boolean> => {
    setErr('')
    try {
      await api.thumbProfile.save(ch.id, current(), guide)
      await load()
      setMsg(ch.projects ? 'Đã lưu. Dự án đã có dùng hồ sơ cũ tới khi bạn bấm “Cập nhật theo kênh” trong dự án.' : 'Đã lưu')
      setTimeout(() => setMsg(''), 6000)
      return true
    } catch (e) { setErr(errMsg(e)); return false }
  }
  const run = async () => {
    if (dirty || json !== null) { if (!(await save())) return }
    setBusy('preview'); setErr('')
    try { setPreview(await api.thumbProfile.preview(ch.id)); setStamp(Date.now()) } catch (e) { setErr(errMsg(e)) }
    setBusy('')
  }
  const pickFont = async (role: 'sans' | 'serif', v: string) => {
    if (v !== ADD_FONT) return set({ font_files: { ...fonts, [role]: v } })
    try {
      const f = await api.thumbProfile.addFont(ch.id)
      if (f) { const r = await api.thumbProfile.get(ch.id); setP(r); set({ font_files: { ...fonts, [role]: f } }) }
    } catch (e) { setErr(errMsg(e)) }
  }
  const reset = () => setConfirm({
    title: `Dùng lại mẫu thumbnail ${languageName(ch.language)}?`,
    body: <p>Màu, font, giới hạn chữ và hướng dẫn viết (guide.md) của kênh trở về mẫu cho {languageName(ch.language)}. Tên kênh trên thumbnail và font đã tải lên được giữ.</p>,
    cancel: 'Giữ hồ sơ hiện tại', confirm: 'Dùng mẫu',
    onConfirm: async () => { try { await api.thumbProfile.reset(ch.id); await load(); setPreview(null) } catch (e) { setErr(errMsg(e)) } }
  })
  const fontSelect = (role: 'sans' | 'serif', label: string) => (
    <label className="field"><span>{label}</span>
      <select value={fonts[role] ?? ''} onChange={(e) => pickFont(role, e.target.value)}>
        {!p.fonts.some((f) => f.value === fonts[role]) && <option value={fonts[role] ?? ''}>{fonts[role] || '— chưa chọn —'}</option>}
        {p.fonts.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        <option value={ADD_FONT}>+ Tải font lên (.ttf, .otf)…</option>
      </select>
    </label>
  )
  const num = (k: 'headline_max' | 'line_max' | 'label_max', label: string) => (
    <label className="field"><span>{label} ({words ? 'từ' : 'ký tự'})</span>
      <input type="number" min={1} max={60} value={Number(text[k] ?? 0)} onChange={(e) => set({ text: { ...text, [k]: Number(e.target.value) } })} />
    </label>
  )

  return (
    <section className="card">
      <div className="row">
        <h2 className="grow">Thumbnail</h2>
        <button className="ghost small" onClick={reset}>Dùng lại mẫu…</button>
      </div>
      <p className="small muted">Hồ sơ thumbnail của kênh: agent dựng và kiểm tra thumbnail theo hồ sơ này (bản chép trong từng dự án). Hai font ở đây cũng là font chữ trong video của kênh; đổi font thì các đoạn video có chữ được render lại. Thư mục: <code>{ch.dir}/thumbnail</code></p>
      {style.language && style.language !== ch.language && (
        <div className="banner warn small">Hồ sơ đang theo {languageName(style.language)}, còn kênh là {languageName(ch.language)}. <button className="small" onClick={reset}>Dùng mẫu {languageName(ch.language)}</button></div>
      )}
      {json === null ? <>
        <div className="grid2">
          <label className="field"><span>Tên kênh trên thumbnail (để trống: không in)</span>
            <input value={style.channel ?? ''} onChange={(e) => set({ channel: e.target.value })} />
          </label>
          <label className="field"><span>Cách đếm chữ</span>
            <select value={text.count ?? 'chars'} onChange={(e) => set({ text: { ...text, count: e.target.value as 'chars' | 'words' } })}>
              <option value="chars">Theo ký tự (tiếng Nhật, Trung)</option>
              <option value="words">Theo từ (tiếng Anh, Việt…)</option>
            </select>
          </label>
          {fontSelect('sans', 'Font chữ đậm: headline, nhãn; phụ đề trong video')}
          {fontSelect('serif', 'Font có chân: tên kênh; thẻ chương, chú thích tên trong video')}
        </div>
        <div className="grid3">
          {num('headline_max', 'Headline tối đa')}
          {num('line_max', 'Mỗi dòng tối đa')}
          {num('label_max', 'Nhãn tối đa')}
        </div>
        <div className="field"><span>Bố cục được dùng</span>
          <div className="row">
            {LAYOUTS.map(([v, label]) => (
              <label key={v} className="check small"><input type="checkbox" checked={layouts.includes(v)}
                onChange={(e) => set({ layouts: e.target.checked ? [...layouts, v] : layouts.filter((x) => x !== v) })} /> {label}</label>
            ))}
            <label className="check small" title="Gạch ngắn dưới dòng hook của kiểu thumbnail cũ (hook + tiêu đề)">
              <input type="checkbox" checked={style.motif?.underline !== false} onChange={(e) => set({ motif: { ...style.motif, underline: e.target.checked } })} /> Gạch chân hook
            </label>
          </div>
        </div>
        <div className="field"><span>Màu</span>
          <div className="row color-row">
            {COLORS.map(([k, label]) => (
              <label key={k} className="color-pick small">
                <input type="color" value={style.colors?.[k] ?? '#ffffff'} onChange={(e) => set({ colors: { ...style.colors, [k]: e.target.value.toUpperCase() } })} />
                {label}
              </label>
            ))}
          </div>
        </div>
        <div className="grid3">
          <label className="field"><span>Chữ mẫu để xem trước: dòng 1</span>
            <input value={pv.headline?.[0] ?? ''} onChange={(e) => set({ preview: { ...pv, headline: [e.target.value, pv.headline?.[1] ?? ''] } })} /></label>
          <label className="field"><span>Dòng chốt</span>
            <input value={pv.headline?.[1] ?? ''} onChange={(e) => set({ preview: { ...pv, headline: [pv.headline?.[0] ?? '', e.target.value] } })} /></label>
          <label className="field"><span>Nhãn</span>
            <input value={pv.label ?? ''} onChange={(e) => set({ preview: { ...pv, label: e.target.value } })} /></label>
        </div>
      </> : (
        <label className="field"><span>style.json (nâng cao)</span>
          <textarea className="mono" rows={18} value={json} onChange={(e) => { setJson(e.target.value); setDirty(true) }} />
        </label>
      )}
      <label className="field"><span>Hướng dẫn viết thumbnail của kênh (guide.md): agent đọc trước khi viết chữ</span>
        <textarea className="mono" rows={10} value={guide} onChange={(e) => { setGuide(e.target.value); setDirty(true) }} />
      </label>
      {err && <div className="banner error" onClick={() => setErr('')} style={{ whiteSpace: 'pre-line' }}>{err}</div>}
      <div className="row">
        <button className="primary" disabled={!dirty} onClick={save}>Lưu</button>
        <button disabled={!!busy} onClick={run}>{busy ? 'Đang dựng…' : dirty ? 'Lưu & xem trước' : 'Xem trước'}</button>
        <button className="ghost small" onClick={() => {
          if (json === null) setJson(JSON.stringify(style, null, 2))
          else { try { setStyle(JSON.parse(json)); setJson(null) } catch (e) { setErr(`JSON không hợp lệ: ${(e as Error).message}`) } }
        }}>{json === null ? 'Sửa JSON…' : 'Về biểu mẫu'}</button>
        {dirty && <button className="ghost small" onClick={load}>Bỏ thay đổi</button>}
        {msg && <span className="small">{msg}</span>}
      </div>
      {preview && (
        <div className="thumb-preview">
          {preview.images.map((im) => {
            const bad = im.check.filter((c) => !c.ok)
            return (
              <div key={im.layout}>
                <img src={`vidcc://c/${ch.id}/${im.file}?v=${stamp}`} alt={im.layout} />
                <div className={`small ${bad.length ? 'warn-text' : 'ok'}`}>{bad.length ? `${bad.length} điểm chưa đạt` : '✓ Đạt check.py'}</div>
                {bad.map((c, i) => <div key={i} className={`small ${c.hard ? 'bad' : 'warn-text'}`}>{c.hard ? '✗' : '!'} {c.text}</div>)}
              </div>
            )
          })}
          <p className="small muted">Ảnh mẫu dựng từ tranh có sẵn với chữ mẫu ở trên; thumbnail thật dùng ảnh tư liệu của từng video.</p>
        </div>
      )}
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </section>
  )
}
