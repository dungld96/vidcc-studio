import { useEffect, useState } from 'react'
import type { ProjectSummary } from '@shared/types'
import { api, errMsg } from '../lib'

/** "Đổi nguồn…" in the Inputs tab: point the project at another local folder or Drive link and import from it. */
export default function ChangeSource({ id, current, close, channelId }: { id: string; current: ProjectSummary['source']; close: () => void; channelId?: string | null }) {
  const [kind, setKind] = useState<'local' | 'drive'>(current.kind)
  const [path, setPath] = useState(current.kind === 'local' ? current.path : '')
  const [url, setUrl] = useState(current.kind === 'drive' ? current.url : '')
  const [clear, setClear] = useState(true)
  const [drive, setDrive] = useState({ configured: false, connected: false })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { api.google.status(channelId).then((g) => setDrive({ ...g, connected: g.connected || g.own })) }, [channelId])

  const pick = async () => { const p = await api.pickFolder(); if (p) setPath(p) }
  const ok = async () => {
    if (kind === 'local' && !path) return setErr('Chọn thư mục đầu vào')
    if (kind === 'drive' && !url.trim()) return setErr('Dán link thư mục Google Drive')
    setErr(''); setBusy(true)
    try {
      await api.project.changeSource(id, kind === 'local' ? { kind, path } : { kind, url: url.trim() }, clear)
      close()
    } catch (e) { setErr(errMsg(e)); setBusy(false) }
  }

  return (
    <div className="modal" onClick={close}>
      <div className="modal-body confirm" onClick={(e) => e.stopPropagation()} role="dialog" aria-labelledby="src-title">
        <h3 id="src-title" style={{ color: 'inherit' }}>Đổi nguồn đầu vào</h3>
        <p className="small muted">Nguồn hiện tại: {current.kind === 'local' ? current.path : current.url}</p>
        <div className="seg">
          <button className={kind === 'local' ? 'on' : ''} onClick={() => setKind('local')}>Thư mục trên máy</button>
          <button className={kind === 'drive' ? 'on' : ''} onClick={() => setKind('drive')}>Google Drive</button>
        </div>
        {kind === 'local' ? (
          <div className="row">
            <input className="grow" value={path} readOnly placeholder="Thư mục chứa kịch bản, audio, phụ đề .srt…" />
            <button onClick={pick}>Chọn…</button>
          </div>
        ) : (
          <>
            <input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/..." />
            {!drive.connected && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive trước.</p>}
          </>
        )}
        <label className="check small">
          <input type="checkbox" checked={clear} onChange={(e) => setClear(e.target.checked)} />
          Xoá các file đang có trong input/ (từ nguồn cũ) trước khi nhập
        </label>
        {err && <div className="banner error small">{err}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="ghost" onClick={close}>Huỷ</button>
          <button className="primary" disabled={busy} onClick={ok}>Đổi nguồn & nhập lại</button>
        </div>
      </div>
    </div>
  )
}
