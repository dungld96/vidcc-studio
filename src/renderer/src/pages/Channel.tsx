import { useEffect, useState } from 'react'
import type { ChannelSummary } from '@shared/types'
import { LANGUAGES, languageName } from '@shared/types'
import { api, errMsg } from '../lib'
import StockLibrary from '../components/StockLibrary'
import ThumbProfileEditor from '../components/ThumbProfileEditor'
import { ChannelDefaultsEditor, ChannelDrive } from '../components/ChannelDefaults'

function LanguageSelect(props: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {LANGUAGES.map(([c, label]) => <option key={c} value={c}>{label} ({c})</option>)}
    </select>
  )
}

/** "+ Kênh mới…" (3.5): a channel by hand. The channel assistant (step 5) will offer to build it from an idea. */
export function NewChannel(props: { channels: ChannelSummary[] | null; onCreated: (id: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('en')
  const [from, setFrom] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setErr('')
    if (!name.trim()) return setErr('Đặt tên kênh')
    setBusy(true)
    try { props.onCreated((await api.channels.create({ name: name.trim(), language, profileFrom: from || null })).id) } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <div className="page narrow">
      <h1>Kênh mới</h1>
      <p className="muted">Mỗi kênh có tên, ngôn ngữ, hồ sơ thumbnail và thư viện intro/outro riêng; các dự án của kênh nằm trong thư mục của kênh. Hồ sơ thumbnail bắt đầu từ mẫu theo ngôn ngữ, sửa được sau khi tạo.</p>
      <label className="field"><span>Tên kênh (như trên YouTube)</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="Tên kênh…" />
      </label>
      <label className="field"><span>Ngôn ngữ của kênh</span>
        <LanguageSelect value={language} onChange={setLanguage} />
        <span className="small muted">Một kênh, một ngôn ngữ: chữ trên thumbnail, tiêu đề và mô tả YouTube viết bằng ngôn ngữ này. Bản tiếng khác của một video là một dự án ở kênh khác.</span>
      </label>
      <label className="field"><span>Hồ sơ thumbnail bắt đầu từ</span>
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          <option value="">Mẫu cho {languageName(language)}</option>
          {(props.channels ?? []).map((c) => <option key={c.id} value={c.id}>Sao chép từ kênh {c.name} ({languageName(c.language)})</option>)}
        </select>
        <span className="small muted">Màu, font, giới hạn chữ, hướng dẫn viết headline. Sửa được sau ở ⚙ Kênh → Thumbnail.</span>
      </label>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={create}>Tạo kênh</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
    </div>
  )
}

/** "⚙ Kênh": what belongs to the channel. Projects keep what they copied until "Cập nhật theo kênh". */
export default function ChannelPage(props: { id: string; channels: ChannelSummary[] | null }) {
  const ch = props.channels?.find((c) => c.id === props.id) ?? null
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('en')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => { if (ch) { setName(ch.name); setLanguage(ch.language) } }, [ch?.id, ch?.updatedAt])
  if (!props.channels) return null
  if (!ch) return <div className="page narrow"><div className="banner error">Không tìm thấy kênh này (thư mục kênh đã bị xoá hoặc di chuyển?).</div></div>

  const dirty = name.trim() !== ch.name || language !== ch.language
  const save = async () => {
    setErr('')
    try {
      await api.channels.update(ch.id, { name: name.trim(), language })
      setMsg(ch.projects ? 'Đã lưu. Dự án đã có giữ thông tin cũ; mở dự án và bấm “Cập nhật theo kênh” nếu muốn.' : 'Đã lưu')
      setTimeout(() => setMsg(''), 5000)
    } catch (e) { setErr(errMsg(e)) }
  }

  return (
    <div className="page narrow">
      <h1>Kênh: {ch.name}</h1>
      <p className="small muted">Thư mục: {ch.dir} · {ch.projects} dự án</p>
      <section className="card">
        <h2>Thông tin kênh</h2>
        <div className="grid2">
          <label className="field"><span>Tên kênh</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field"><span>Ngôn ngữ</span><LanguageSelect value={language} onChange={setLanguage} /></label>
        </div>
        <p className="small muted">Đổi tên không di chuyển thư mục. Thay đổi chỉ áp dụng cho dự án tạo sau; dự án đã có đổi theo khi bạn bấm “Cập nhật theo kênh” trong dự án đó.</p>
        {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
        <div className="row">
          <button className="primary" disabled={!dirty || !name.trim()} onClick={save}>Lưu</button>
          {msg && <span className="small">{msg}</span>}
        </div>
      </section>
      <ChannelDefaultsEditor channel={ch} />
      <ThumbProfileEditor channel={ch} />
      <StockLibrary channel={ch} />
      <ChannelDrive channel={ch} />
    </div>
  )
}
