import { useEffect, useState } from 'react'
import { api, errMsg } from '../lib'

const BRIEF_HINT = `Ví dụ: Đọc kịch bản, tìm ảnh/clip tư liệu phù hợp (ưu tiên nguồn phạm vi công cộng), đoạn nào thiếu thì tạo bản đồ/đồ hoạ, dựng video khớp với audio, phụ đề tiếng Nhật in trên hình, phong cách phim tài liệu lịch sử trầm, có thẻ chương. Tham khảo kênh youtube.com/@... Xuất bản đăng YouTube.`

export default function NewProject(props: { onCreated: (id: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'local' | 'drive'>('local')
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  const [brief, setBrief] = useState('')
  const [deliver, setDeliver] = useState(true)
  const [lightMb, setLightMb] = useState(380)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [drive, setDrive] = useState({ configured: false, connected: false })

  useEffect(() => { api.google.status().then(setDrive) }, [])

  const pick = async () => {
    const p = await api.pickFolder()
    if (p) {
      setPath(p)
      if (!name) setName(p.split(/[\\/]/).pop() || '')
    }
  }

  const create = async () => {
    setErr('')
    if (!name.trim()) return setErr('Đặt tên dự án')
    if (kind === 'local' && !path) return setErr('Chọn thư mục đầu vào')
    if (kind === 'drive' && !url) return setErr('Dán link thư mục Google Drive')
    setBusy(true)
    try {
      const id = await api.projects.create({
        name: name.trim(), brief, lightMb, autoStart: true, deliverToSourceFolder: kind === 'drive' && deliver,
        source: kind === 'local' ? { kind: 'local', path } : { kind: 'drive', url }
      })
      props.onCreated(id)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="page narrow">
      <h1>Dự án mới</h1>
      <label className="field">
        <span>Tên dự án</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="JP_HISTORY_0002 ..." />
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
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/..." />
            {!drive.connected && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive trước.</p>}
            <label className="check"><input type="checkbox" checked={deliver} onChange={(e) => setDeliver(e.target.checked)} /> Cho phép tải kết quả lên lại thư mục này (bạn vẫn bấm nút tải lên ở bước Bàn giao)</label>
          </>
        )}
        <p className="small muted">Cần có: audio thuyết minh + phụ đề .srt khớp audio. Kịch bản và tài liệu tham khảo giúp agent hiểu nội dung tốt hơn.</p>
      </div>

      <label className="field">
        <span>Mô tả yêu cầu (như khi bạn giao việc cho Claude)</span>
        <textarea rows={8} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={BRIEF_HINT} />
      </label>

      <label className="field inline">
        <span>Bản nhẹ (MB)</span>
        <input type="number" value={lightMb} min={50} max={4000} onChange={(e) => setLightMb(Number(e.target.value))} />
        <span className="small muted">bản nén thêm để gửi/chia sẻ dễ hơn; bản gốc luôn được giữ</span>
      </label>

      {err && <div className="banner error">{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy} onClick={create}>{busy ? 'Đang nhập dữ liệu…' : 'Tạo & bắt đầu'}</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
    </div>
  )
}
