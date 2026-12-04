import { useState } from 'react'
import type { Approval } from '@shared/types'
import { api, errMsg, fileUrl } from '../lib'
import { isSafeToOpen } from '@shared/types'

export default function Approvals(props: { id: string; items: Approval[]; goAssets: () => void }) {
  const open = props.items.filter((a) => a.status === 'open')
  const done = props.items.filter((a) => a.status !== 'open').reverse()
  return (
    <div className="page-inner">
      {open.length === 0 && <p className="muted">Không có việc nào đang chờ bạn quyết định.</p>}
      {open.map((a) => <ApprovalCard key={a.id} id={props.id} a={a} goAssets={props.goAssets} />)}
      {done.length > 0 && <h3 className="muted">Đã trả lời</h3>}
      {done.map((a) => (
        <div key={a.id} className="card dim">
          {a.answered_by === 'agent' && <span className="pill auto" title="Chế độ tự động: agent tự quyết thay bạn">Agent tự quyết</span>}{' '}
          <strong>{a.title}</strong> → <b>{a.answer}</b>{a.note ? ` — ${a.note}` : ''}
        </div>
      ))}
    </div>
  )
}

function ApprovalCard({ id, a, goAssets }: { id: string; a: Approval; goAssets: () => void }) {
  const [note, setNote] = useState('')
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState('')
  const answer = async (o: string) => {
    setSent(true)
    setErr('')
    try { await api.answerApproval(id, a.id, o, note) } catch (e) { setSent(false); setErr(errMsg(e)) }
  }
  return (
    <div className="card approval">
      <div className="row"><span className="pill waiting">Cần bạn quyết định</span><strong className="grow">{a.title}</strong></div>
      {a.detail && <p className="pre">{a.detail}</p>}
      {a.files.length > 0 && (
        <div className="thumbs">
          {a.files.map((f) => /\.(jpe?g|png|webp)$/i.test(f)
            ? <img key={f} src={fileUrl(id, f)} onClick={() => api.openPath(id, f)} />
            : isSafeToOpen(f)
              ? <button key={f} className="ghost small" onClick={() => api.openPath(id, f)}>{f}</button>
              : <button key={f} className="ghost small unsafe" title="Loại file này có thể chạy chương trình, nên app chỉ mở thư mục chứa nó, không mở file."
                  onClick={() => api.openPath(id, f)}>⚠ {f} · chỉ mở thư mục</button>)}
        </div>
      )}
      {a.stage === 'review_assets' && <button className="ghost" onClick={goAssets}>Mở thư viện tư liệu để xem / loại ảnh →</button>}
      <textarea rows={2} placeholder="Ghi chú cho agent (không bắt buộc)" value={note} onChange={(e) => setNote(e.target.value)} />
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row">
        {a.options.map((o, i) => (
          <button key={o} className={i === 0 ? 'primary' : ''} disabled={sent} onClick={() => answer(o)}>{o}</button>
        ))}
      </div>
    </div>
  )
}
