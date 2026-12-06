import { useEffect, useState } from 'react'
import type { NewProjectInput } from '@shared/types'
import { api, errMsg } from '../lib'
import ClipPicker from '../components/ClipPicker'
import ConfirmModal, { type ConfirmState, introOutroWarning } from '../components/ConfirmModal'

type Source = NewProjectInput['source']
const label = (s: Source) => (s.kind === 'local' ? s.path : s.url)

/** "+ Thêm video" of the production queue (3.1): many folders / Drive links at once, one project each
 * (named after its folder), a shared brief; they wait in the queue until it runs. */
export default function QueueAdd(props: { onDone: (refused: string[]) => void; onCancel: () => void }) {
  const [sources, setSources] = useState<Source[]>([])
  const [links, setLinks] = useState('')
  const [brief, setBrief] = useState('')
  const [deliver, setDeliver] = useState(true)
  const [light, setLight] = useState(false)
  const [intro, setIntro] = useState<string | null>(null)
  const [outro, setOutro] = useState<string | null>(null)
  const [drive, setDrive] = useState({ configured: false, connected: false })
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    api.google.status().then(setDrive)
    Promise.all([api.settings.get(), api.stock.list()]).then(([s, clips]) => {
      const ok = (id: string | null) => (id && clips.some((c) => c.id === id && !c.missing) ? id : null)
      setIntro(ok(s.defaultIntro))
      setOutro(ok(s.defaultOutro))
    })
  }, [])

  const addFolders = async () => {
    const picked = await api.pickFolders()
    setSources((cur) => [...cur, ...picked.map((path) => ({ kind: 'local' as const, path })).filter((s) => !cur.some((x) => label(x) === label(s)))])
  }
  const addLinks = () => {
    const urls = links.split(/\s+/).map((u) => u.trim()).filter(Boolean)
    const bad = urls.filter((u) => !/^https:\/\/drive\.google\.com\//.test(u))
    if (bad.length) return setErr(`Không phải link thư mục Google Drive: ${bad.join(', ')}`)
    setErr('')
    setSources((cur) => [...cur, ...urls.map((url) => ({ kind: 'drive' as const, url })).filter((s) => !cur.some((x) => label(x) === label(s)))])
    setLinks('')
  }
  const anyDrive = sources.some((s) => s.kind === 'drive')

  const submit = () => {
    setErr('')
    if (!sources.length) return setErr('Thêm ít nhất một thư mục hoặc link Drive.')
    if (anyDrive && !drive.connected) return setErr('Chưa kết nối Google Drive (Cài đặt → Google Drive).')
    const warn = introOutroWarning(intro, outro, 'thêm vào hàng đợi', () => doSubmit())
    if (warn) return setConfirm(warn)
    return doSubmit()
  }
  const doSubmit = async () => {
    setBusy(true)
    try {
      const r = await api.queue.createBatch({ sources, brief, light, intro, outro, deliverToSourceFolder: anyDrive && deliver })
      props.onDone(r.refused)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="page narrow">
      <h1>Thêm video vào hàng đợi</h1>
      <p className="small muted">Mỗi thư mục / link là một video (một dự án, đặt tên theo thư mục). Video chạy <b>tự động</b> khi tới lượt trong hàng đợi; app nhập đầu vào ngay bây giờ.</p>

      <div className="field">
        <span>Đầu vào ({sources.length})</span>
        <div className="row">
          <button onClick={addFolders}>Chọn thư mục trên máy…</button>
          <span className="small muted">chọn được nhiều thư mục một lần</span>
        </div>
        <div className="row" style={{ marginTop: 6 }}>
          <textarea className="grow" rows={2} value={links} onChange={(e) => setLinks(e.target.value)} placeholder="Dán link thư mục Google Drive, mỗi link một dòng…" />
          <button disabled={!links.trim()} onClick={addLinks}>Thêm link</button>
        </div>
        {anyDrive && !drive.connected && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive trước.</p>}
        {sources.length > 0 && (
          <div className="source-list">
            {sources.map((s) => (
              <div key={label(s)} className="queue-row">
                <span className="pill">{s.kind === 'local' ? 'Thư mục' : 'Drive'}</span>
                <span className="grow ellipsis small" title={label(s)}>{label(s)}</span>
                <button className="ghost small" onClick={() => setSources((cur) => cur.filter((x) => label(x) !== label(s)))}>✕</button>
              </div>
            ))}
          </div>
        )}
        {anyDrive && <label className="check"><input type="checkbox" checked={deliver} onChange={(e) => setDeliver(e.target.checked)} /> Cho phép tải kết quả lên lại thư mục Drive nguồn (bạn vẫn bấm nút tải lên ở bước Bàn giao)</label>}
        <p className="small muted">Mỗi thư mục cần có audio thuyết minh + phụ đề .srt khớp audio; thiếu thì video đó được bỏ qua khi tới lượt.</p>
      </div>

      <label className="field">
        <span>Mô tả yêu cầu (như khi bạn giao việc cho Claude), dùng chung cho các video này</span>
        <textarea rows={6} value={brief} onChange={(e) => setBrief(e.target.value)} />
      </label>

      <div className="field">
        <span>Intro / outro của kênh</span>
        <ClipPicker intro={intro} outro={outro} onChange={(k, v) => (k === 'intro' ? setIntro(v) : setOutro(v))} />
      </div>

      <label className="check" style={{ marginBottom: 16 }}>
        <input type="checkbox" checked={light} onChange={(e) => setLight(e.target.checked)} />
        Tạo thêm bản nhẹ để xem trước <span className="small muted">(720p)</span>
      </label>

      {err && <div className="banner error">{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy || !sources.length} onClick={submit}>{busy ? 'Đang tạo dự án…' : `Thêm ${sources.length || ''} video vào hàng đợi`}</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}
