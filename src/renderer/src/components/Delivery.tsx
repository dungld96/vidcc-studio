import { useEffect, useState } from 'react'
import type { ProjectSnapshot } from '@shared/types'
import { api, errMsg, fileUrl, fmtBytes } from '../lib'
import ClipPicker from './ClipPicker'
import ThumbPanel from './ThumbPanel'
import ConfirmModal, { type ConfirmState, introOutroWarning } from './ConfirmModal'

export default function Delivery({ snap }: { snap: ProjectSnapshot }) {
  const id = snap.summary.id
  const [desc, setDesc] = useState('')
  const [drive, setDrive] = useState({ configured: false, connected: false })
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState('')
  const [links, setLinks] = useState<string[]>([])
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const assemble = () => {
    const warn = introOutroWarning(snap.summary.intro, snap.summary.outro, 'ghép video', () => api.runTool(id, 'assemble'))
    if (warn) setConfirm(warn)
    else api.runTool(id, 'assemble')
  }
  const running = snap.jobs.some((j) => j.status === 'running' && j.kind !== 'upload')
  const descFile = snap.outputs.find((o) => o.name === 'description.txt')

  useEffect(() => { api.google.status().then(setDrive) }, [])
  useEffect(() => {
    if (descFile) fetch(fileUrl(id, 'output/description.txt', descFile.mtime)).then((r) => r.text()).then(setDesc).catch(() => setDesc(''))
  }, [descFile?.mtime])

  const toggle = (n: string) => { const s = new Set(sel); s.has(n) ? s.delete(n) : s.add(n); setSel(s) }
  const upload = async () => {
    setMsg('')
    try {
      const l = await api.upload(id, [...sel].map((n) => `output/${n}`))
      setLinks(l)
      setSel(new Set())
    } catch (e) { setMsg(errMsg(e)) }
  }
  const dest = snap.summary.deliverTo ? 'thư mục Drive nguồn của dự án' : 'My Drive (thư mục gốc)'

  return (
    <div className="page-inner delivery">
      <div className="row">
        <h3 className="grow">Sản phẩm</h3>
        <label className="check small" title="Bản 720p nén tối đa để xem trước / gửi duyệt. Áp dụng ở lần ghép tiếp theo.">
          <input type="checkbox" checked={!!snap.summary.light} onChange={(e) => api.project.updateMeta(id, { light: e.target.checked })} /> Kèm bản nhẹ (720p)
        </label>
        <button disabled={running || snap.segments.length === 0} onClick={assemble}>Ghép lại video hoàn chỉnh</button>
        <button className="ghost" onClick={() => api.openPath(id, 'output')}>Mở thư mục output</button>
      </div>
      <div className="card">
        <strong>Intro / outro của kênh</strong>
        <ClipPicker intro={snap.summary.intro?.id ?? null} outro={snap.summary.outro?.id ?? null}
          onChange={(k, v) => api.setProjectClip(id, k, v)} />
        <p className="small muted">Áp dụng ở lần ghép tiếp theo. Mốc thời gian các chương trong chapters.txt tự dời theo độ dài intro. Quản lý thư viện ở Cài đặt.</p>
      </div>
      <ThumbPanel snap={snap} />
      {snap.outputs.length === 0 && <p className="muted">Chưa có file nào trong output/.</p>}
      <div className="files">
        {snap.outputs.map((o) => (
          <label key={o.name} className="file">
            <input type="checkbox" checked={sel.has(o.name)} onChange={() => toggle(o.name)} />
            {o.name.endsWith('.jpg') ? <img src={fileUrl(id, `output/${o.name}`, o.mtime)} /> : <span className="ico">{o.name.endsWith('.mp4') ? '🎬' : '📄'}</span>}
            <span className="grow">{o.name}</span>
            <span className="muted small">{fmtBytes(o.size)}</span>
            <button className="ghost small" onClick={(e) => { e.preventDefault(); api.openPath(id, `output/${o.name}`) }}>Mở</button>
          </label>
        ))}
      </div>
      <div className="card">
        <div className="row">
          <strong className="grow">Tải lên Google Drive → {dest}</strong>
          {drive.connected
            ? <button className="primary" disabled={!sel.size} onClick={upload}>Tải {sel.size || ''} file lên</button>
            : <span className="small muted">Chưa kết nối Google Drive (Cài đặt)</span>}
        </div>
        <p className="small muted">Upload trực tiếp qua Drive API, không giới hạn dung lượng như khi chat. Chỉ chạy khi bạn bấm.</p>
        {msg && <div className="banner error">{msg}</div>}
        {links.map((l) => <div key={l}><a href={l} target="_blank">{l}</a></div>)}
      </div>
      {desc && (
        <div className="card">
          <div className="row"><strong className="grow">Mô tả YouTube</strong><button className="ghost small" onClick={() => navigator.clipboard.writeText(desc)}>Copy</button></div>
          <pre className="desc">{desc}</pre>
        </div>
      )}
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}
