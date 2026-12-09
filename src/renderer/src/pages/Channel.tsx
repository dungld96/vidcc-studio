import { useEffect, useState } from 'react'
import type { ChannelSummary, StyleTemplate } from '@shared/types'
import { LANGUAGES, languageName } from '@shared/types'
import { api, errMsg } from '../lib'
import StockLibrary from '../components/StockLibrary'
import ThumbProfileEditor from '../components/ThumbProfileEditor'
import StyleEditor from '../components/StyleEditor'
import SfxLibrary from '../components/SfxLibrary'
import { ChannelDefaultsEditor, ChannelDrive } from '../components/ChannelDefaults'
import ChannelAssistantPanel from '../components/ChannelReview'

function LanguageSelect(props: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {LANGUAGES.map(([c, label]) => <option key={c} value={c}>{label} ({c})</option>)}
    </select>
  )
}

// Claude Code's model aliases, as in Settings ('' = the model from Settings)
const MODELS: [string, string][] = [['', 'Theo Cài đặt'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]

/** "+ Kênh mới…" (3.5 step 5): with the channel assistant (from an idea) or by hand. Either way the channel starts as a
 * draft, is reviewed on its page and activated there. */
export function NewChannel(props: { channels: ChannelSummary[] | null; onCreated: (id: string) => void; onCancel: () => void }) {
  const [how, setHow] = useState<'assistant' | 'manual'>('assistant')
  const [idea, setIdea] = useState('')
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('')
  const [model, setModel] = useState('')
  const [autoDecide, setAutoDecide] = useState(false)
  const [from, setFrom] = useState('')
  const [template, setTemplate] = useState('')
  const [templates, setTemplates] = useState<StyleTemplate[]>([])
  useEffect(() => { api.style.templates().then((t) => { setTemplates(t); setTemplate((x) => x || t[0]?.id || '') }).catch(() => {}) }, [])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const taken = new Set((props.channels ?? []).map((c) => c.name.trim().toLowerCase()))
  const placeholder = () => { for (let i = 1; ; i++) { const n = i === 1 ? 'Kênh mới' : `Kênh mới ${i}`; if (!taken.has(n.toLowerCase())) return n } }
  const create = async () => {
    setErr('')
    if (how === 'assistant' && !idea.trim()) return setErr('Mô tả ý tưởng kênh (vài câu là đủ)')
    if (how === 'manual' && (!name.trim() || !language)) return setErr('Đặt tên kênh và chọn ngôn ngữ')
    setBusy(true)
    try {
      const c = await api.channels.create(how === 'assistant'
        ? { name: name.trim() || placeholder(), language: language || 'en', profileFrom: from || null, template: template || undefined,
            assistant: { idea: idea.trim(), autoDecide, model: model || undefined, given: { name: !!name.trim(), language: !!language } } }
        : { name: name.trim(), language, profileFrom: from || null, template: template || undefined, manual: true })
      props.onCreated(c.id)
    } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }
  return (
    <div className="page narrow">
      <h1>Kênh mới</h1>
      <div className="seg" style={{ marginBottom: 12 }}>
        <button className={how === 'assistant' ? 'on' : ''} onClick={() => setHow('assistant')}>Tạo với trợ lý (khuyên dùng)</button>
        <button className={how === 'manual' ? 'on' : ''} onClick={() => setHow('manual')}>Tự điền</button>
      </div>
      {how === 'assistant'
        ? <p className="muted">Bạn chỉ cần ý tưởng. Trợ lý (Claude Code của bạn) hỏi những gì chỉ bạn biết, tự tìm hiểu phần còn lại (các kênh cùng thể loại, kiểu tiêu đề và thumbnail, câu sáo nên tránh…) rồi điền đủ cấu hình kênh. Bạn duyệt, sửa bất kỳ mục nào và kích hoạt kênh. Trợ lý chỉ dựa trên thông tin công khai: không xem được video hay số liệu của kênh khác. Việc này dùng hạn mức gói Claude như một lượt làm việc dài.</p>
        : <p className="muted">Kênh bắt đầu từ mẫu theo ngôn ngữ; bạn điền và duyệt từng mục trên trang kênh rồi kích hoạt.</p>}
      {how === 'assistant' && (
        <label className="field"><span>Ý tưởng kênh</span>
          <textarea rows={5} value={idea} onChange={(e) => setIdea(e.target.value)} autoFocus
            placeholder="Ví dụ: kênh tiếng Anh về những trận hải chiến ít người biết, giọng kể điềm tĩnh, video 30–45 phút cho người thích lịch sử quân sự…" />
        </label>
      )}
      <div className="grid2">
        <label className="field"><span>Tên kênh{how === 'assistant' ? ' (để trống: trợ lý hỏi)' : ''}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Tên kênh…" />
        </label>
        <label className="field"><span>Ngôn ngữ của kênh</span>
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="">{how === 'assistant' ? 'Chưa chắc: trợ lý hỏi' : '— chọn —'}</option>
            {LANGUAGES.map(([c, label]) => <option key={c} value={c}>{label} ({c})</option>)}
          </select>
        </label>
      </div>
      {how === 'assistant' && <>
        <div className="grid2">
          <label className="field"><span>Model của trợ lý</span>
            <select value={model} onChange={(e) => setModel(e.target.value)}>{MODELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
          <label className="check" style={{ alignSelf: 'end', marginBottom: 14 }} title="Trợ lý không hỏi gì (trừ tên và ngôn ngữ nếu chưa có): tự quyết mọi mục và đánh dấu là giả định để bạn xem lại">
            <input type="checkbox" checked={autoDecide} onChange={(e) => setAutoDecide(e.target.checked)} /> Để trợ lý tự quyết
          </label>
        </div>
      </>}
      {!from && templates.length > 0 && (
        <label className="field"><span>Phong cách sản xuất (hình, nhạc, sound effect, hướng dẫn agent) bắt đầu từ mẫu</span>
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
      )}
      <label className="field"><span>Hồ sơ thumbnail {from ? 'và phong cách sản xuất ' : ''}bắt đầu từ</span>
        <select value={from} onChange={(e) => setFrom(e.target.value)}>
          <option value="">Mẫu theo ngôn ngữ kênh</option>
          {(props.channels ?? []).filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>Sao chép từ kênh {c.name} ({languageName(c.language)})</option>)}
        </select>
      </label>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={create}>{how === 'assistant' ? 'Tạo kênh nháp & mở trợ lý' : 'Tạo kênh nháp'}</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
    </div>
  )
}

/** "Nhờ trợ lý chỉnh kênh": the assistant works on a draft of the active channel; nothing changes until "Áp dụng". */
function AskAssistant(props: { channel: ChannelSummary; onStarted: () => void }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const go = async () => {
    setErr('')
    try { await api.assistant.start(props.channel.id, { idea: text.trim() }); setText(''); props.onStarted() } catch (e) { setErr(errMsg(e)) }
  }
  return (
    <section className="card">
      <h2>Nhờ trợ lý chỉnh kênh</h2>
      <p className="small muted">Trợ lý làm trên một bản nháp của kênh; kênh không đổi cho tới khi bạn duyệt và bấm “Áp dụng vào kênh”. Mục bạn sửa tay trong bản nháp, trợ lý chỉ đề xuất chứ không tự đổi.</p>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ví dụ: thumbnail của kênh đang tối quá, làm sáng và nổi hơn; viết lại ghi chú cho agent theo hướng kể chuyện nhân vật…" />
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row" style={{ marginTop: 8 }}><button disabled={!text.trim()} onClick={go}>Gửi cho trợ lý</button></div>
    </section>
  )
}

/** "⚙ Kênh": what belongs to the channel. Projects keep what they copied until "Cập nhật theo kênh". */
export default function ChannelPage(props: { id: string; channels: ChannelSummary[] | null }) {
  const ch = props.channels?.find((c) => c.id === props.id) ?? null
  const [name, setName] = useState('')
  const [language, setLanguage] = useState('en')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [hasAssistant, setHasAssistant] = useState(false)
  useEffect(() => { if (ch) { setName(ch.name); setLanguage(ch.language) } }, [ch?.id, ch?.updatedAt])
  useEffect(() => { if (props.id) api.assistant.id(props.id).then((x) => setHasAssistant(!!x)) }, [props.id])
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
      {(ch.status === 'draft' || hasAssistant) && <ChannelAssistantPanel channel={ch} />}
      {ch.status === 'active' && <section className="card">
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
      </section>}
      {ch.status === 'active' && <AskAssistant channel={ch} onStarted={() => setHasAssistant(true)} />}
      {ch.status === 'active' && <ChannelDefaultsEditor channel={ch} />}
      {ch.status === 'active' && <StyleEditor channel={ch} />}
      {ch.status === 'active' && <SfxLibrary channel={ch} />}
      {ch.status === 'active' && <ThumbProfileEditor channel={ch} />}
      <StockLibrary channel={ch} />
      <ChannelDrive channel={ch} />
    </div>
  )
}
