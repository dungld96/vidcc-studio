import { useEffect, useRef, useState } from 'react'
import type { AgentStatus, ChannelDraft, ChannelSummary, DraftField, DraftSource, FeedEvent, ProjectSnapshot, TitleRules } from '@shared/types'
import { LANGUAGES, languageName } from '@shared/types'
import { api, errMsg } from '../lib'
import Activity from './Activity'
import Approvals from './Approvals'
import { TitleRulesForm } from './ChannelDefaults'

const LABEL: Record<DraftField, string> = {
  name: 'Tên kênh', language: 'Ngôn ngữ', brief: 'Mô tả yêu cầu mặc định', notes: 'Ghi chú cho agent', title: 'Tiêu đề video', mode: 'Cách làm',
  light: 'Bản nhẹ 720p', render: 'Thiết lập hình', audio: 'Thiết lập âm thanh', brand: 'Tên kênh trên thumbnail',
  colors: 'Màu thumbnail', fonts: 'Font (thumbnail và chữ trong video)', text: 'Cách đếm và giới hạn chữ', layouts: 'Bố cục thumbnail',
  preview: 'Chữ mẫu thumbnail', guide: 'Hướng dẫn viết thumbnail (guide.md)',
  look: 'Diện mạo video (màu, font, thẻ chương, phụ đề)', music: 'Nhạc nền tự soạn (bảng âm, tâm trạng)', sfx: 'Sound effect',
  production: 'Hướng dẫn sản xuất cho agent (guide.md)'
}
// the same five groups, in the same order, as the tabs of an active channel's page
const GROUPS: [string, DraftField[]][] = [
  ['Chung', ['name', 'language', 'mode', 'light']],
  ['Nội dung', ['brief', 'notes', 'title', 'production']],
  ['Video', ['fonts', 'look', 'render']],
  ['Âm thanh', ['music', 'sfx', 'audio']],
  ['Thumbnail', ['brand', 'colors', 'text', 'layouts', 'preview', 'guide']]
]
const SOURCE: Record<DraftSource, [string, string]> = {
  user: ['Bạn trả lời', 'src-user'], research: ['Trợ lý tìm hiểu', 'src-research'], assumption: ['Trợ lý giả định', 'src-assumption'], human: ['Bạn sửa', 'src-human']
}
const COLOR_KEYS: [string, string][] = [['headline', 'Headline'], ['headline_punch', 'Dòng chốt'], ['headline_stroke', 'Viền chữ'],
  ['label_band', 'Dải nhãn'], ['label_text', 'Chữ nhãn'], ['brand', 'Tên kênh']]
const LAYOUTS: [string, string][] = [['left', 'Chữ trái'], ['right', 'Chữ phải'], ['split', 'Hai khung'], ['center', 'Chữ dưới']]
const MOODS: [string, string][] = [['', 'Agent tự chọn'], ['somber', 'Trầm buồn'], ['tense', 'Căng thẳng'], ['hopeful', 'Hy vọng'], ['calm', 'Êm dịu']]

type Obj = Record<string, unknown>
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
/** A proposal against the current value: an object shows only the keys it changes. */
function changes(cur: unknown, next: unknown): string {
  if (!next || typeof next !== 'object' || Array.isArray(next) || !cur || typeof cur !== 'object') return show(next)
  const a = cur as Obj, b = next as Obj
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
  return keys.length ? keys.map((k) => `${k}: ${a[k] === undefined ? '—' : show(a[k])} → ${b[k] === undefined ? '(bỏ)' : show(b[k])}`).join('\n') : '(không đổi gì)'
}

/** The assistant's live project view: feed, status, questions (approvals). */
function useAssistant(id: string | null) {
  const [snap, setSnap] = useState<ProjectSnapshot | null>(null)
  const [feed, setFeed] = useState<FeedEvent[]>([])
  const [status, setStatus] = useState<AgentStatus>('stopped')
  const t = useRef<NodeJS.Timeout | null>(null)
  useEffect(() => {
    if (!id) return
    const load = () => api.project.snapshot(id).then((s) => { setSnap(s); setStatus(s.summary.agent) }).catch(() => {})
    load()
    api.project.history(id).then(setFeed)
    return api.onPush((ev) => {
      if (!('projectId' in ev) || ev.projectId !== id) return
      if (ev.kind === 'feed') setFeed((f) => [...f.slice(-2500), ev.event])
      else if (ev.kind === 'agent-status') { setStatus(ev.status); load() }
      else if (ev.kind === 'project-changed') { if (t.current) clearTimeout(t.current); t.current = setTimeout(load, 250) }
    })
  }, [id])
  return { snap, feed, status }
}

/** The channel assistant and the review of its draft (3.5 step 5). Also the review screen of "Tự điền". */
export default function ChannelAssistantPanel(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [aid, setAid] = useState<string | null>(null)
  const [draft, setDraft] = useState<ChannelDraft | null>(null)
  const [tab, setTab] = useState<'review' | 'chat'>('review')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')
  const [stamp, setStamp] = useState(0)
  const live = useAssistant(aid)
  const working = live.status === 'working' || live.status === 'starting'
  const hasSession = live.feed.length > 0
  const openQ = live.snap?.approvals.filter((a) => a.status === 'open').length ?? 0

  const reload = () => api.assistant.draft(ch.id).then((d) => { setDraft(d); setStamp(Date.now()) }).catch((e) => setErr(errMsg(e)))
  useEffect(() => { api.assistant.id(ch.id).then(setAid); reload() }, [ch.id, ch.updatedAt])
  useEffect(() => {
    if (!aid) return
    let t: NodeJS.Timeout | null = null
    return api.onPush((ev) => {
      const mine = 'projectId' in ev && ev.projectId === aid && (ev.kind === 'project-changed' || ev.kind === 'agent-status')
      if (mine || ev.kind === 'channels-changed') { if (t) clearTimeout(t); t = setTimeout(reload, 400) }
    })
  }, [aid])
  useEffect(() => { if (openQ > 0) setTab('chat') }, [openQ])

  const act = async (label: string, f: () => Promise<unknown>) => {
    setErr(''); setBusy(label)
    try { await f(); await reload() } catch (e) { setErr(errMsg(e)) }
    setBusy('')
  }
  if (!draft) return null
  const chk = draft.check
  const issues = chk ? [...chk.missing, ...chk.problems] : []
  const isDraft = ch.status === 'draft'

  return (
    <section className="card assistant-panel">
      <div className="row">
        <h2 className="grow">{isDraft ? 'Kênh nháp: duyệt rồi kích hoạt' : 'Bản nháp thay đổi kênh'}</h2>
        {hasSession && <div className="seg">
          <button className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>Duyệt cấu hình</button>
          <button className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>Trợ lý{openQ ? ` · ${openQ} câu hỏi` : working ? ' · đang làm' : ''}</button>
        </div>}
      </div>
      <div className={`banner small ${chk?.ok ? '' : 'warn'}`}>
        {working ? 'Trợ lý đang làm việc trên bản nháp; các ô sửa tạm chỉ xem. ' : ''}
        {chk == null ? 'Chưa kiểm tra được bản nháp (cần bộ công cụ Python).'
          : chk.ok ? '✓ Bản nháp đủ để kênh chạy đúng (channel.py check).'
          : `Bản nháp chưa đủ: ${issues.length} mục cần xử lý.`}
        {draft.proposals.length > 0 && ` · ${draft.proposals.length} đề xuất của trợ lý chờ bạn.`}
        {chk && chk.assumed.length > 0 && ` · ${chk.assumed.length} mục trợ lý tự giả định: xem kỹ (tô vàng).`}
        <div className="row" style={{ marginTop: 8 }}>
          <button className="primary" disabled={!chk?.ok || working || !!busy || (!isDraft && !draft.pending)}
            title={!chk?.ok ? 'Hoàn tất các mục còn thiếu trước' : ''}
            onClick={() => act('apply', () => api.assistant.apply(ch.id))}>
            {isDraft ? 'Kích hoạt kênh' : draft.pending ? 'Áp dụng vào kênh' : 'Không có thay đổi để áp dụng'}</button>
          <button disabled={working || !!busy} onClick={() => act('preview', () => api.assistant.preview(ch.id))}>{busy === 'preview' ? 'Đang dựng…' : 'Dựng thumbnail mẫu'}</button>
          {!isDraft && <span className="small muted">Áp dụng lưu lại bản cũ của kênh trong thư mục versions/.</span>}
        </div>
      </div>
      {err && <div className="banner error" onClick={() => setErr('')} style={{ whiteSpace: 'pre-line' }}>{err}</div>}

      {tab === 'chat' && aid && live.snap && <>
        {openQ > 0 && <Approvals id={aid} items={live.snap.approvals} goAssets={() => {}} />}
        <Activity id={aid} feed={live.feed} status={live.status} notesDelivered={live.snap.notesDelivered} summary={live.snap.summary} />
      </>}

      {tab === 'review' && <>
        {issues.length > 0 && (
          <ul className="small draft-issues">{issues.map((x, i) => <li key={i}><b>{LABEL[x.field as DraftField] ?? x.field}</b>: {x.text}</li>)}</ul>
        )}
        {draft.proposals.map((p) => (
          <div key={p.field} className="banner small proposal">
            <b>Trợ lý đề xuất đổi “{LABEL[p.field]}”</b> (mục bạn đã sửa){p.note ? `: ${p.note}` : ''}
            <pre className="desc">{changes(draft.values[p.field], p.value)}</pre>
            <button disabled={working} onClick={() => act('p', () => api.assistant.proposal(ch.id, p.field, true))}>Nhận đề xuất</button>{' '}
            <button className="ghost" disabled={working} onClick={() => act('p', () => api.assistant.proposal(ch.id, p.field, false))}>Bỏ</button>
          </div>
        ))}
        {GROUPS.map(([title, fields]) => (
          <div key={title} className="draft-group">
            <h3>{title}</h3>
            {fields.map((f) => <FieldRow key={f + stamp} cid={ch.id} field={f} draft={draft} readOnly={working} onDone={reload} />)}
            {title === 'Thumbnail' && draft.preview && (
              <div className="thumb-preview">
                {draft.preview.images.map((im) => {
                  const bad = im.check.filter((c) => !c.ok)
                  return (
                    <div key={im.layout}>
                      {im.file && <img src={`vidcc://c/${ch.id}/assistant/${im.file}?v=${stamp}`} alt={im.layout} />}
                      <div className={`small ${bad.length ? 'warn-text' : 'ok'}`}>{bad.length ? `${bad.length} điểm chưa đạt` : '✓ Đạt check.py'}</div>
                      {bad.map((c, i) => <div key={i} className="small warn-text">{c.hard ? '✗' : '!'} {c.text}</div>)}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ))}
        <p className="small muted">Google và thư mục Drive giao bài, thư viện intro/outro: chỉnh ở các mục bên dưới, không qua bản nháp.</p>
        {draft.research && (
          <details><summary className="small">Ghi chép tìm hiểu của trợ lý (research.md)</summary><pre className="desc">{draft.research}</pre></details>
        )}
      </>}
    </section>
  )
}

/** One field of the draft: value, where it came from, edit (the human's from then on) or keep as it is. */
function FieldRow(props: { cid: string; field: DraftField; draft: ChannelDraft; readOnly: boolean; onDone: () => void }) {
  const { field, draft } = props
  const value = draft.values[field]
  const [v, setV] = useState<unknown>(value)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const JSON_ONLY = ['look', 'music', 'sfx'].includes(field)   // edited as JSON here (the channel page has their form)
  const [json, setJson] = useState<string | null>(JSON_ONLY ? JSON.stringify(value ?? {}, null, 2) : null)   // "JSON": the object as text
  const src = draft.sources[field]
  const isObj = ['colors', 'fonts', 'text', 'render', 'audio', 'preview', 'title', 'look', 'music', 'sfx'].includes(field)
  const mine = draft.human.includes(field)
  const dirty = JSON.stringify(v) !== JSON.stringify(value)
  const run = async (f: () => Promise<unknown>) => { setErr(''); setBusy(true); try { await f(); props.onDone() } catch (e) { setErr(errMsg(e)) } setBusy(false) }
  const o = (v ?? {}) as Obj
  const set = (k: string, x: unknown) => setV({ ...o, [k]: x === '' || x === undefined ? undefined : x })
  const num = (x: string) => (x.trim() === '' || Number.isNaN(Number(x)) ? undefined : Number(x))
  const ro = props.readOnly

  let editor: React.ReactNode
  switch (field) {
    case 'language':
      editor = <select disabled={ro} value={String(v ?? '')} onChange={(e) => setV(e.target.value)}>{LANGUAGES.map(([c, l]) => <option key={c} value={c}>{l} ({c})</option>)}</select>
      break
    case 'mode':
      editor = <select disabled={ro} value={String(v)} onChange={(e) => setV(e.target.value)}><option value="guided">Có duyệt</option><option value="auto">Tự động hoàn toàn</option></select>
      break
    case 'light':
      editor = <label className="check"><input type="checkbox" disabled={ro} checked={!!v} onChange={(e) => setV(e.target.checked)} /> Tạo thêm bản nhẹ 720p</label>
      break
    case 'brief': case 'notes': case 'guide': case 'production': {
      const md = field === 'guide' || field === 'production'
      editor = <textarea className={md ? 'mono' : ''} readOnly={ro} rows={md ? 12 : 4} value={String(v ?? '')} onChange={(e) => setV(e.target.value)} />
      break
    }
    case 'colors':
      editor = <div className="row color-row">{COLOR_KEYS.map(([k, l]) => (
        <label key={k} className="color-pick small"><input type="color" disabled={ro} value={String(o[k] ?? '#ffffff')} onChange={(e) => set(k, e.target.value.toUpperCase())} />{l}</label>))}</div>
      break
    case 'fonts':
      editor = <div className="grid2">{(['sans', 'serif'] as const).map((r) => (
        <label key={r} className="field"><span>{r === 'sans' ? 'Chữ đậm (headline, phụ đề)' : 'Có chân (tên kênh, thẻ chương)'}</span>
          <select disabled={ro} value={String(o[r] ?? '')} onChange={(e) => set(r, e.target.value)}>
            {!draft.fonts.some((f) => f.value === o[r]) && <option value={String(o[r] ?? '')}>{String(o[r] ?? '—')}</option>}
            {draft.fonts.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select></label>))}</div>
      break
    case 'text':
      editor = <div className="grid3">
        <label className="field"><span>Đếm theo</span><select disabled={ro} value={String(o.count ?? 'chars')} onChange={(e) => set('count', e.target.value)}>
          <option value="chars">Ký tự</option><option value="words">Từ</option></select></label>
        {(['headline_max', 'line_max', 'label_max'] as const).map((k) => (
          <label key={k} className="field"><span>{{ headline_max: 'Headline tối đa', line_max: 'Mỗi dòng tối đa', label_max: 'Nhãn tối đa' }[k]}</span>
            <input type="number" readOnly={ro} min={1} value={String(o[k] ?? '')} onChange={(e) => set(k, num(e.target.value))} /></label>))}
      </div>
      break
    case 'layouts': {
      const l = (v as string[]) ?? []
      editor = <div className="row">{LAYOUTS.map(([k, lab]) => (
        <label key={k} className="check small"><input type="checkbox" disabled={ro} checked={l.includes(k)} onChange={(e) => setV(e.target.checked ? [...l, k] : l.filter((x) => x !== k))} /> {lab}</label>))}</div>
      break
    }
    case 'preview': {
      const h = (o.headline as string[]) ?? ['', '']
      editor = <div className="grid3">
        <input readOnly={ro} value={h[0] ?? ''} placeholder="Dòng 1" onChange={(e) => set('headline', [e.target.value, h[1] ?? ''])} />
        <input readOnly={ro} value={h[1] ?? ''} placeholder="Dòng chốt" onChange={(e) => set('headline', [h[0] ?? '', e.target.value])} />
        <input readOnly={ro} value={String(o.label ?? '')} placeholder="Nhãn" onChange={(e) => set('label', e.target.value)} />
      </div>
      break
    }
    case 'render':
      editor = <div className="grid3">
        <label className="check"><input type="checkbox" disabled={ro} checked={o.subtitles !== false} onChange={(e) => set('subtitles', e.target.checked ? undefined : false)} /> Phụ đề in hình</label>
        <input type="number" readOnly={ro} placeholder="Cỡ phụ đề (54)" value={String(o.sub_size ?? '')} onChange={(e) => set('sub_size', num(e.target.value))} />
        <input type="number" readOnly={ro} step={0.5} placeholder="Hạt phim (2.5)" value={String(o.grain ?? '')} onChange={(e) => set('grain', num(e.target.value))} />
      </div>
      break
    case 'title':
      editor = <TitleRulesForm value={o as unknown as TitleRules} readOnly={ro} onChange={(x) => setV(x)} />
      break
    case 'audio':
      editor = <div className="grid3">
        <select disabled={ro} value={o.music === false ? 'off' : o.music === true ? 'on' : ''} onChange={(e) => set('music', e.target.value === '' ? undefined : e.target.value === 'on')}>
          <option value="">Nhạc nền: agent tự quyết</option><option value="on">Có nhạc nền</option><option value="off">Không nhạc nền</option></select>
        <select disabled={ro} value={String(o.mood ?? '')} onChange={(e) => set('mood', e.target.value || undefined)}>{MOODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input type="number" readOnly={ro} placeholder="Độ to nhạc dB (-10)" value={String(o.level_db ?? '')} onChange={(e) => set('level_db', num(e.target.value))} />
      </div>
      break
    default:
      editor = <input readOnly={ro} value={String(v ?? '')} onChange={(e) => setV(e.target.value)} />
  }

  if (json !== null) {
    editor = <textarea className="mono" rows={8} readOnly={ro} value={json} onChange={(e) => {
      setJson(e.target.value)
      try { setV(JSON.parse(e.target.value)); setErr('') } catch { setErr('JSON không hợp lệ') }
    }} />
  }
  const cleaned = () => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Obj).filter(([, x]) => x !== undefined)) : v)
  return (
    <div className={`draft-field ${src?.by === 'assumption' && !mine ? 'assumed' : ''}`}>
      <div className="row">
        <strong className="grow">{LABEL[field]}{field === 'language' && value ? ` · ${languageName(String(value))}` : ''}</strong>
        {mine && <span className="pill" title="Bạn đã sửa tay: trợ lý chỉ đề xuất, không tự đổi">🔒 của bạn</span>}
        <span className={`pill ${src ? SOURCE[src.by][1] : 'src-none'}`}>{src ? SOURCE[src.by][0] : 'Chưa có nguồn'}</span>
      </div>
      {src?.note && <div className="small muted">{src.note}</div>}
      {editor}
      <div className="row">
        {dirty && <button className="primary small" disabled={busy || ro} onClick={() => run(() => api.assistant.saveField(props.cid, field, cleaned()))}>Lưu</button>}
        {dirty && <button className="ghost small" onClick={() => { setV(value); if (JSON_ONLY) setJson(JSON.stringify(value ?? {}, null, 2)) }}>Bỏ</button>}
        {!dirty && src?.by !== 'human' && value !== undefined && (
          <button className="ghost small" disabled={busy || ro} title="Bạn đã xem giá trị này và giữ nguyên" onClick={() => run(() => api.assistant.confirmField(props.cid, field))}>Giữ nguyên</button>
        )}
        {isObj && !JSON_ONLY && <button className="ghost small" onClick={() => setJson(json === null ? JSON.stringify(cleaned(), null, 2) : null)}>{json === null ? 'JSON' : 'Biểu mẫu'}</button>}
        {err && <span className="small bad">{err}</span>}
      </div>
    </div>
  )
}
