import { useMemo, useState } from 'react'
import type { Asset } from '@shared/types'
import { api, fileUrl } from '../lib'

type Filter = 'all' | 'pending' | 'approved' | 'rejected'

export default function Assets(props: { id: string; assets: Asset[]; usage: Map<string, number> }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [key, setKey] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<Asset | null>(null)

  const keys = useMemo(() => [...new Set(props.assets.flatMap((a) => a.keys))].sort(), [props.assets])
  const list = props.assets.filter((a) =>
    (a.kind === 'image' || a.kind === 'clip' || a.kind === 'film') &&
    (filter === 'all' || a.status === filter) && (!key || a.keys.includes(key)) &&
    (!q || (a.title + ' ' + a.keys.join(' ')).toLowerCase().includes(q.toLowerCase())))
  const counts = { pending: 0, approved: 0, rejected: 0 } as Record<string, number>
  props.assets.forEach((a) => { counts[a.status] = (counts[a.status] || 0) + 1 })

  const toggle = (id: string) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s) }
  const apply = async (status: Asset['status']) => { await api.setAssetStatus(props.id, [...sel], status); setSel(new Set()) }

  return (
    <div className="assets">
      <div className="toolbar">
        <div className="seg">
          {(['all', 'pending', 'approved', 'rejected'] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {{ all: 'Tất cả', pending: 'Chờ duyệt', approved: 'Dùng được', rejected: 'Đã loại' }[f]}{f !== 'all' ? ` (${counts[f] || 0})` : ` (${props.assets.length})`}
            </button>
          ))}
        </div>
        <select value={key} onChange={(e) => setKey(e.target.value)}>
          <option value="">Mọi chủ đề</option>
          {keys.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
        <input placeholder="Tìm…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="grow" />
        {sel.size > 0 && <>
          <span className="small">{sel.size} đã chọn</span>
          <button onClick={() => apply('approved')}>✓ Dùng</button>
          <button className="danger" onClick={() => apply('rejected')}>✗ Loại</button>
          <button className="ghost" onClick={() => setSel(new Set())}>Bỏ chọn</button>
        </>}
      </div>
      <div className="grid">
        {list.map((a) => (
          <div key={a.id} className={`tile st-${a.status} ${sel.has(a.id) ? 'sel' : ''}`} onClick={() => toggle(a.id)} onDoubleClick={() => setPreview(a)}>
            {a.kind === 'image' && <img loading="lazy" src={fileUrl(props.id, a.file)} />}
            {a.kind === 'clip' && <video src={fileUrl(props.id, a.file)} muted preload="metadata" />}
            {a.kind === 'film' && <div className="film">🎞 Phim gốc<br />{a.title}</div>}
            <div className="cap">
              <span className="ellipsis">{a.keys[0]}</span>
              {(props.usage.get(a.id) || 0) > 0 && <span className="pill">×{props.usage.get(a.id)}</span>}
              {a.kind === 'clip' && <span className="pill">clip</span>}
              {a.generated && <span className="pill">tạo</span>}
            </div>
          </div>
        ))}
      </div>
      <p className="small muted">Bấm để chọn nhiều, bấm đúp để xem lớn và nguồn. Ảnh bị loại sẽ không được dùng khi lập lại kế hoạch cảnh.</p>
      {preview && (
        <div className="modal" onClick={() => setPreview(null)}>
          <div className="modal-body" onClick={(e) => e.stopPropagation()}>
            {preview.kind === 'clip' ? <video src={fileUrl(props.id, preview.file)} controls autoPlay /> : preview.file && <img src={fileUrl(props.id, preview.file)} />}
            <div className="meta">
              <strong>{preview.title}</strong>
              <div className="small muted">{preview.keys.join(', ')} · {preview.source}{preview.date ? ` · ${preview.date}` : ''}{preview.w ? ` · ${preview.w}×${preview.h}` : ''}</div>
              <div className="small">{preview.license}</div>
              {preview.reason && <div className="small warn-text">Lý do loại: {preview.reason}</div>}
              <div className="row">
                {preview.page && <button className="ghost" onClick={() => api.openExternal(preview.page!)}>Mở trang nguồn ↗</button>}
                <button onClick={async () => { await api.setAssetStatus(props.id, [preview.id], 'approved'); setPreview(null) }}>✓ Dùng</button>
                <button className="danger" onClick={async () => { await api.setAssetStatus(props.id, [preview.id], 'rejected', 'Người dùng loại'); setPreview(null) }}>✗ Loại</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
