import { useEffect, useState } from 'react'
import type { ChannelSummary, NewProjectInput } from '@shared/types'
import { api, errMsg } from '../lib'
import ClipPicker from '../components/ClipPicker'
import ConfirmModal, { type ConfirmState, introOutroWarning } from '../components/ConfirmModal'

type Source = NewProjectInput['source'] & { name?: string }
const label = (s: Source) => (s.kind === 'local' ? s.path : s.url)

/** "+ Thêm video" of the production queue (3.1): many folders / Drive links at once, one project each
 * (named after its folder), a shared brief; they wait in the queue until it runs. */
export default function QueueAdd(props: { channel: ChannelSummary; onDone: (refused: string[]) => void; onCancel: () => void }) {
  const [sources, setSources] = useState<Source[]>([])
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'local' | 'drive'>('local')
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  const [brief, setBrief] = useState(props.channel.defaults?.brief ?? '')
  const [toChannel, setToChannel] = useState(!!props.channel.driveFolder)
  const [deliver, setDeliver] = useState(true)
  const [light, setLight] = useState(!!props.channel.defaults?.light)
  const [intro, setIntro] = useState<string | null>(null)
  const [outro, setOutro] = useState<string | null>(null)
  const [drive, setDrive] = useState({ configured: false, connected: false, own: false })
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    api.google.status(props.channel.id).then(setDrive)
    api.stock.list(props.channel.id).then((clips) => {
      const ok = (id: string | null) => (id && clips.some((c) => c.id === id && !c.missing) ? id : null)
      setIntro(ok(props.channel.defaultIntro))
      setOutro(ok(props.channel.defaultOutro))
    })
  }, [props.channel.id])

  const fresh = (cur: Source[], add: Source[]) => add.filter((s, i) => !cur.some((x) => label(x) === label(s)) && add.findIndex((x) => label(x) === label(s)) === i)
  // "Chọn…": one folder fills the form like "Dự án mới"; several go straight to the list, each named after its folder
  const pick = async () => {
    const picked = await api.pickFolders()
    if (picked.length === 1) {
      setPath(picked[0])
      if (!name) setName(picked[0].split(/[\\/]/).filter(Boolean).pop() || '')
    } else if (picked.length > 1) {
      setSources((cur) => [...cur, ...fresh(cur, picked.map((p) => ({ kind: 'local' as const, path: p })))])
    }
  }
  // The form as list entries (several Drive links at once: named after their folders), or what is wrong with it
  const formEntries = (): Source[] | string => {
    if (kind === 'local') return path ? [{ kind: 'local', path, name: name.trim() || undefined }] : 'Chọn thư mục đầu vào'
    const urls = url.split(/\s+/).map((u) => u.trim()).filter(Boolean)
    if (!urls.length) return 'Dán link thư mục Google Drive'
    const bad = urls.filter((u) => !/^https:\/\/drive\.google\.com\//.test(u))
    if (bad.length) return `Không phải link thư mục Google Drive: ${bad.join(', ')}`
    return urls.map((u) => ({ kind: 'drive' as const, url: u, name: urls.length === 1 ? name.trim() || undefined : undefined }))
  }
  const formFilled = kind === 'local' ? !!path : !!url.trim()
  const clearForm = () => { setName(''); setPath(''); setUrl('') }
  // "Thêm dự án": the form becomes an entry of the list
  const addProject = () => {
    setErr('')
    const add = formEntries()
    if (typeof add === 'string') return setErr(add)
    if (!fresh(sources, add).length) return setErr('Đầu vào này đã có trong danh sách.')
    setSources((cur) => [...cur, ...fresh(cur, add)])
    clearForm()
  }
  // what goes to the queue: the list plus a filled-in form nobody added yet
  const pending = (): Source[] | string => {
    if (!formFilled) return sources
    const add = formEntries()
    return typeof add === 'string' ? add : [...sources, ...fresh(sources, add)]
  }
  const all = pending()
  const total = typeof all === 'string' ? sources.length : all.length
  const anyDrive = (typeof all === 'string' ? sources : all).some((s) => s.kind === 'drive')

  const submit = () => {
    setErr('')
    if (typeof all === 'string') return setErr(all)
    if (!all.length) return setErr('Thêm ít nhất một dự án vào danh sách (bấm "Thêm dự án").')
    if (anyDrive && !drive.connected && !drive.own) return setErr('Chưa kết nối Google Drive (Cài đặt → Google Drive).')
    const warn = introOutroWarning(intro, outro, 'thêm vào hàng đợi', () => doSubmit())
    if (warn) return setConfirm(warn)
    return doSubmit()
  }
  const doSubmit = async () => {
    if (typeof all === 'string') return
    setBusy(true)
    try {
      const r = await api.queue.createBatch({ sources: all, brief, light, intro, outro, deliverToSourceFolder: anyDrive && deliver, channelId: props.channel.id, deliverToChannelFolder: toChannel })
      props.onDone(r.refused)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="page narrow">
      <h1>Thêm video vào hàng đợi</h1>
      <p className="muted">Kênh: <b>{props.channel.name}</b> (đổi kênh ở thanh trên cùng).</p>
      <p className="small muted">Mỗi dự án trong danh sách là một video. Video chạy <b>tự động</b> khi tới lượt trong hàng đợi; app nhập đầu vào ngay bây giờ.</p>

      <label className="field">
        <span>Tên dự án</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="JP_HISTORY_0002 ... (để trống: đặt theo tên thư mục)" />
      </label>

      <div className="field">
        <span>Đầu vào</span>
        <div className="seg">
          <button className={kind === 'local' ? 'on' : ''} onClick={() => setKind('local')}>Thư mục trên máy</button>
          <button className={kind === 'drive' ? 'on' : ''} onClick={() => setKind('drive')}>Google Drive</button>
        </div>
        {kind === 'local' ? (
          <div className="row">
            <input className="grow" value={path} readOnly placeholder="Thư mục chứa kịch bản, audio (.mp3/.wav), phụ đề (.srt)…" />
            <button onClick={pick}>Chọn…</button>
          </div>
        ) : (
          <>
            <textarea rows={2} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/... (nhiều link: mỗi link một dòng)" />
            {!drive.connected && !drive.own && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive, hoặc ⚙ Kênh → Google Drive của kênh.</p>}
          </>
        )}
        <p className="small muted">Cần có: audio thuyết minh + phụ đề .srt khớp audio. Kịch bản và tài liệu tham khảo giúp agent hiểu nội dung tốt hơn. Chọn nhiều thư mục một lần thì mỗi thư mục vào danh sách ngay, đặt tên theo thư mục.</p>
        <div className="row">
          <button onClick={addProject} disabled={!formFilled}>+ Thêm dự án</button>
        </div>
      </div>

      <div className="field">
        <span>Dự án sẽ tạo ({sources.length})</span>
        {sources.length === 0 && <p className="small muted">Chưa có dự án nào. Điền tên + đầu vào ở trên rồi bấm “Thêm dự án”; lặp lại cho từng video.</p>}
        {sources.length > 0 && (
          <div className="source-list">
            {sources.map((s) => (
              <div key={label(s)} className="queue-row">
                <span className="pill">{s.kind === 'local' ? 'Thư mục' : 'Drive'}</span>
                <b className="small">{s.name || (s.kind === 'local' ? s.path.split(/[\\/]/).filter(Boolean).pop() : 'tên thư mục Drive')}</b>
                <span className="grow ellipsis small muted" title={label(s)}>{label(s)}</span>
                <button className="ghost small" onClick={() => setSources((cur) => cur.filter((x) => label(x) !== label(s)))}>✕</button>
              </div>
            ))}
          </div>
        )}
        {anyDrive && !drive.connected && !drive.own && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive trước.</p>}
        {anyDrive && <label className="check"><input type="checkbox" checked={deliver} onChange={(e) => setDeliver(e.target.checked)} /> Cho phép tải kết quả lên lại thư mục Drive nguồn (bạn vẫn bấm nút tải lên ở bước Bàn giao)</label>}
        <p className="small muted">Thiếu audio hoặc .srt thì video đó được bỏ qua khi tới lượt.</p>
      </div>

      <label className="field">
        <span>Mô tả yêu cầu (như khi bạn giao việc cho Claude), dùng chung cho các video này</span>
        <textarea rows={6} value={brief} onChange={(e) => setBrief(e.target.value)} />
      </label>

      <div className="field">
        <span>Intro / outro của kênh</span>
        <ClipPicker channelId={props.channel.id} intro={intro} outro={outro} onChange={(k, v) => (k === 'intro' ? setIntro(v) : setOutro(v))} />
      </div>

      {props.channel.driveFolder && (
        <label className="check" style={{ marginBottom: 16 }}>
          <input type="checkbox" checked={toChannel} onChange={(e) => setToChannel(e.target.checked)} />
          Tải kết quả lên thư mục Drive của kênh <span className="small muted">(khi không giao về thư mục Drive nguồn; bạn vẫn bấm nút tải lên ở bước Bàn giao)</span>
        </label>
      )}
      <label className="check" style={{ marginBottom: 16 }}>
        <input type="checkbox" checked={light} onChange={(e) => setLight(e.target.checked)} />
        Tạo thêm bản nhẹ để xem trước <span className="small muted">(720p)</span>
      </label>

      {err && <div className="banner error">{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy || (!sources.length && !formFilled)} onClick={submit}>{busy ? 'Đang tạo dự án…' : `Thêm ${total || ''} video vào hàng đợi`}</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}
