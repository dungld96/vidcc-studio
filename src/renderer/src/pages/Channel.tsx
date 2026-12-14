import { useEffect, useState } from 'react'
import type { ChannelSummary, StyleTemplate } from '@shared/types'
import { LANGUAGES, languageName } from '@shared/types'
import { api, errMsg } from '../lib'
import MusicLibrary from '../components/MusicLibrary'
import StockLibrary from '../components/StockLibrary'
import { ChannelDrive } from '../components/ChannelDefaults'
import ChannelAssistantPanel from '../components/ChannelReview'
import ConfirmModal, { type ConfirmState } from '../components/ConfirmModal'
import { TAB_LABEL, useChannelEditor, type ChannelEditor, type ChannelTab } from '../components/channel/editor'
import { AudioTab, ContentTab, GeneralTab, ThumbnailTab, VideoTab } from '../components/channel/tabs'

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
  useEffect(() => { api.style.templates().then(setTemplates).catch(() => {}) }, [])
  // with the assistant, '' = the assistant picks the template from the idea; by hand, a template must be picked
  const tpl = how === 'manual' && !template ? templates[0]?.id ?? '' : template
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
        ? { name: name.trim() || placeholder(), language: language || 'en', profileFrom: from || null, template: tpl || undefined,
            assistant: { idea: idea.trim(), autoDecide, model: model || undefined, given: { name: !!name.trim(), language: !!language, template: !!tpl || !!from } } }
        : { name: name.trim(), language, profileFrom: from || null, template: tpl || undefined, manual: true })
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
        <div className="field"><span>Phong cách sản xuất (hình, nhạc, sound effect, hướng dẫn agent) bắt đầu từ mẫu theo thể loại</span>
          <TemplatePicker templates={templates} value={tpl} onChange={setTemplate}
            auto={how === 'assistant' ? 'Trợ lý chọn mẫu hợp nhất với ý tưởng kênh, rồi chỉnh lại theo những gì tìm hiểu được.' : undefined} />
        </div>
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

/** The production-style templates (one per genre) as a list of choices with what each suits; `auto` adds "let the
 * assistant pick" ('' value). */
export function TemplatePicker(props: { templates: StyleTemplate[]; value: string; onChange: (id: string) => void; auto?: string; current?: string }) {
  const item = (id: string, name: string, desc: string) => (
    <label key={id || 'auto'} className={`tpl-item ${props.value === id ? 'on' : ''}`}>
      <input type="radio" name="style-template" checked={props.value === id} onChange={() => props.onChange(id)} />
      <span><b>{name}</b>{id && id === props.current ? <span className="ch-pill ok" style={{ marginLeft: 6 }}>đang dùng</span> : null}
        {desc && <span className="small muted" style={{ display: 'block' }}>{desc}</span>}</span>
    </label>
  )
  return (
    <div className="tpl-list">
      {props.auto !== undefined && item('', '✨ Để trợ lý chọn theo ý tưởng', props.auto)}
      {props.templates.map((t) => item(t.id, t.name, t.description))}
    </div>
  )
}

const remembered = new Map<string, Tab>()   // the tab each channel was left on
type Tab = ChannelTab | 'assistant'

/** "Nhờ trợ lý chỉnh kênh": the assistant works on a draft of the active channel; nothing changes until "Áp dụng". */
function AskAssistant(props: { channel: ChannelSummary; onStarted: () => void; onClose: () => void }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const go = async () => {
    setErr('')
    try { await api.assistant.start(props.channel.id, { idea: text.trim() }); setText(''); props.onStarted() } catch (e) { setErr(errMsg(e)) }
  }
  return (
    <div className="modal" onClick={props.onClose}>
      <div className="modal-body confirm" onClick={(e) => e.stopPropagation()}>
        <h3>Nhờ trợ lý chỉnh kênh</h3>
        <p className="small muted">Trợ lý làm trên một bản nháp; kênh không đổi cho tới khi bạn duyệt và bấm “Áp dụng vào kênh”. Mục bạn sửa tay trong bản nháp, trợ lý chỉ đề xuất.</p>
        <textarea rows={4} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Ví dụ: thumbnail của kênh đang tối quá, làm sáng và nổi hơn; viết lại ghi chú cho agent theo hướng kể chuyện nhân vật…" />
        {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="ghost" onClick={props.onClose}>Huỷ</button>
          <button className="primary" disabled={!text.trim()} onClick={go}>Gửi cho trợ lý</button>
        </div>
      </div>
    </div>
  )
}

/** "⋯": what replaces a whole part of the channel at once (each asks first; the old one is kept in versions/). */
function ChannelMenu(props: { ed: ChannelEditor; onThumbReset: () => void }) {
  const { ed } = props
  const [open, setOpen] = useState(false)
  const [templates, setTemplates] = useState<StyleTemplate[]>([])
  const [pick, setPick] = useState<string | null>(null)
  useEffect(() => { api.style.templates().then(setTemplates).catch(() => {}) }, [])
  const current = ed.base.style?.style.template
  const t = templates.find((x) => x.id === pick)
  const apply = async () => {
    if (!t) return
    try { await api.style.reset(ed.ch.id, t.id); await ed.reloadFiles() } catch (e) { ed.setErr(errMsg(e)) }
    setPick(null)
  }
  return <>
    <div className="ch-menu">
      <button className="ghost" onClick={() => setOpen(!open)} aria-label="Thêm">⋯</button>
      {open && <div className="ch-menu-list" onMouseLeave={() => setOpen(false)}>
        <button className="ghost" onClick={() => { setOpen(false); setPick(current ?? templates[0]?.id ?? '') }}>Đổi mẫu phong cách sản xuất…</button>
        <button className="ghost" onClick={() => { setOpen(false); props.onThumbReset() }}>Dùng lại mẫu thumbnail {languageName(ed.form.language)}…</button>
      </div>}
    </div>
    {pick !== null && (
      <div className="modal" onClick={() => setPick(null)}>
        <div className="modal-body confirm" onClick={(e) => e.stopPropagation()}>
          <h3>⚠ Đổi mẫu phong cách sản xuất</h3>
          <TemplatePicker templates={templates} value={pick} onChange={setPick} current={current} />
          <p>Màu sắc và font chữ trong video, nhạc nền, sound effect và Hướng dẫn sản xuất (guide.md) của kênh trở về mẫu “{t?.name}”.
            Bản hiện tại được giữ trong thư mục versions/ của kênh.{ed.dirty ? ' Thay đổi chưa lưu ở các phần này sẽ mất.' : ''}</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="primary" autoFocus onClick={() => setPick(null)}>Giữ phong cách hiện tại</button>
            <button className="ghost" disabled={!t} onClick={apply}>Dùng mẫu</button>
          </div>
        </div>
      </div>
    )}
  </>
}

/** "⚙ Kênh": what belongs to the channel, in five tabs by topic, saved together by one "Lưu". Projects keep what they
 * copied until "Cập nhật theo kênh". A draft channel shows the review of its draft instead. */
export default function ChannelPage(props: { id: string; channels: ChannelSummary[] | null }) {
  const ch = props.channels?.find((c) => c.id === props.id) ?? null
  if (!props.channels) return null
  if (!ch) return <div className="page narrow"><div className="banner error">Không tìm thấy kênh này (thư mục kênh đã bị xoá hoặc di chuyển?).</div></div>
  if (ch.status === 'draft') return (
    <div className="page narrow">
      <h1>Kênh: {ch.name} <span className="ch-pill">Nháp</span></h1>
      <p className="small muted">Thư mục: {ch.dir}</p>
      <ChannelAssistantPanel channel={ch} />
      <StockLibrary channel={ch} />
      <MusicLibrary channel={ch} />
      <ChannelDrive channel={ch} />
    </div>
  )
  return <ActiveChannel key={ch.id} ch={ch} />
}

function ActiveChannel({ ch }: { ch: ChannelSummary }) {
  const ed = useChannelEditor(ch)
  const [tab, setTabNow] = useState<Tab>(remembered.get(ch.id) ?? 'general')
  const setTab = (t: Tab) => { remembered.set(ch.id, t); setTabNow(t) }
  const [hasAssistant, setHasAssistant] = useState(false)
  const [pending, setPending] = useState(false)
  const [asking, setAsking] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  useEffect(() => {
    api.assistant.id(ch.id).then((x) => {
      setHasAssistant(!!x)
      if (x) api.assistant.draft(ch.id).then((d) => setPending(!!d?.pending)).catch(() => {})
    })
  }, [ch.id, ch.updatedAt, tab])
  const thumbReset = () => setConfirm({
    title: `Dùng lại mẫu thumbnail ${languageName(ed.form.language)}?`,
    body: <p>Màu, giới hạn chữ, bố cục và hướng dẫn viết (guide.md) của thumbnail trở về mẫu cho {languageName(ed.form.language)}. Tên kênh trên thumbnail và font đã tải lên được giữ; bản hiện tại vào thư mục versions/.{ed.dirty ? ' Thay đổi chưa lưu ở thumbnail sẽ mất.' : ''}</p>,
    cancel: 'Giữ hồ sơ hiện tại', confirm: 'Dùng mẫu',
    onConfirm: async () => { try { await api.thumbProfile.reset(ch.id); await ed.reloadFiles() } catch (e) { ed.setErr(errMsg(e)) } }
  })
  const tabs: Tab[] = ['general', 'content', 'video', 'audio', 'thumbnail', ...(hasAssistant ? ['assistant' as const] : [])]

  return (
    <div className="page ch-page">
      <div className="ch-head">
        <div className="grow">
          <h1>{ch.name} <span className="ch-pill ok">Đang dùng</span></h1>
          <div className="small muted">{languageName(ch.language)} · {ch.projects} dự án · {ch.dir}</div>
          <div className="small muted">Sửa ở đây chỉ áp dụng cho dự án tạo sau; dự án đã có đổi theo khi bấm “Cập nhật theo kênh” trong dự án.</div>
        </div>
        <button onClick={() => setAsking(true)}>✨ Nhờ trợ lý chỉnh kênh</button>
        <ChannelMenu ed={ed} onThumbReset={thumbReset} />
      </div>
      {pending && tab !== 'assistant' && (
        <div className="banner warn small row">
          <span className="grow">Trợ lý đã soạn một bản nháp thay đổi kênh, chờ bạn duyệt.</span>
          <button className="small" onClick={() => setTab('assistant')}>Xem & áp dụng</button>
        </div>
      )}
      <div className="tabs">
        {tabs.map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'assistant' ? 'Trợ lý' : TAB_LABEL[t]}{t !== 'assistant' && ed.dirtyTabs.includes(t) && <span className="ch-dot" title="Có thay đổi chưa lưu" />}
          </button>
        ))}
      </div>
      <div className="ch-body">
        {tab === 'general' && <GeneralTab ed={ed} />}
        {tab === 'content' && <ContentTab ed={ed} />}
        {tab === 'video' && <VideoTab ed={ed} />}
        {tab === 'audio' && <AudioTab ed={ed} />}
        {tab === 'thumbnail' && <ThumbnailTab ed={ed} onReset={thumbReset} onFonts={() => setTab('video')} />}
        {tab === 'assistant' && <ChannelAssistantPanel channel={ch} />}
      </div>
      {(ed.dirty || ed.err || ed.msg) && (
        <div className={`ch-savebar ${ed.dirty ? '' : 'idle'}`}>
          {ed.err ? <span className="small bad grow" style={{ whiteSpace: 'pre-line' }}>{ed.err}</span>
            : ed.dirty ? <span className="small grow">Chưa lưu: <b>{ed.dirtyTabs.map((t) => TAB_LABEL[t]).join(', ')}</b></span>
            : <span className="small grow">{ed.msg}</span>}
          {ed.dirty && <>
            <button className="ghost small" disabled={ed.saving} onClick={ed.discard}>Bỏ thay đổi</button>
            <button className="primary" disabled={ed.saving || !!ed.invalid} title={ed.invalid} onClick={() => ed.save()}>{ed.saving ? 'Đang lưu…' : 'Lưu'}</button>
          </>}
          {!ed.dirty && ed.err && <button className="ghost small" onClick={() => ed.setErr('')}>Đóng</button>}
        </div>
      )}
      {asking && <AskAssistant channel={ch} onClose={() => setAsking(false)} onStarted={() => { setAsking(false); setHasAssistant(true); setTab('assistant') }} />}
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}
