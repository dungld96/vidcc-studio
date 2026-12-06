import { useMemo, useState } from 'react'
import type { Asset, JobInfo, LockInfo } from '@shared/types'
import { api, errMsg, fileUrl } from '../lib'

type Filter = 'all' | 'pending' | 'approved' | 'rejected'

const METHOD = { source: 'bản gốc độ phân giải cao', ai: 'AI làm nét' }
const shown = (a: Asset, original = false) => (!original && a.enhanced) || a.file

export default function Assets(props: { id: string; assets: Asset[]; usage: Map<string, number>; jobs: JobInfo[]; locks: Record<string, LockInfo> }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [key, setKey] = useState('')
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<Asset | null>(null)
  const [original, setOriginal] = useState(false)
  const [err, setErr] = useState('')
  // A toolkit run (fetch, enhance, clips, maps, assets.py) owns the manifest: view only until it ends.
  const lock = props.locks.manifest
  const frozen = !!lock
  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setErr('')
    try { await fn(); after?.() } catch (e) { setErr(errMsg(e)) }
  }
  const running = props.jobs.some((j) => j.status === 'running' && j.kind !== 'upload')
  const blurry = props.assets.filter((a) => a.kind === 'image' && a.status !== 'rejected' && a.quality && a.quality !== 'ok' && !a.enhanced && !a.enhance_tried && !a.enhance_reverted)
  const open = (a: Asset) => { setOriginal(false); setPreview(a) }

  const keys = useMemo(() => [...new Set(props.assets.flatMap((a) => a.keys))].sort(), [props.assets])
  const list = props.assets.filter((a) =>
    (a.kind === 'image' || a.kind === 'clip' || a.kind === 'film') &&
    (filter === 'all' || a.status === filter) && (!key || a.keys.includes(key)) &&
    (!q || (a.title + ' ' + a.keys.join(' ')).toLowerCase().includes(q.toLowerCase())))
  const counts = { pending: 0, approved: 0, rejected: 0 } as Record<string, number>
  props.assets.forEach((a) => { counts[a.status] = (counts[a.status] || 0) + 1 })

  const toggle = (id: string) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s) }
  const apply = (status: Asset['status']) => act(() => api.setAssetStatus(props.id, [...sel], status), () => setSel(new Set()))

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
        {sel.size === 0 && <button disabled={running || frozen} title="Tìm bản gốc độ phân giải cao ở kho lưu trữ, phần còn thiếu thì AI làm nét. Chỉ làm nét, không tô màu; ảnh gốc được giữ nguyên."
          onClick={() => act(() => api.runTool(props.id, 'enhance'))}>✨ Làm nét ảnh mờ{blurry.length ? ` (${blurry.length})` : ''}</button>}
        {sel.size > 0 && <>
          <span className="small">{sel.size} đã chọn</span>
          <button disabled={frozen} onClick={() => apply('approved')}>✓ Dùng</button>
          <button className="danger" disabled={frozen} onClick={() => apply('rejected')}>✗ Loại</button>
          <button className="ghost" onClick={() => setSel(new Set())}>Bỏ chọn</button>
        </>}
      </div>
      {frozen && (
        <div className="banner warn small">
          <span className="spin" /> {lock.owner === 'app' ? 'App' : 'Agent'} đang cập nhật thư viện tư liệu (tải, làm nét, cắt clip, vẽ bản đồ hoặc duyệt), tạm thời chỉ xem.
          Quyết định của bạn sau đó luôn được giữ: agent không đổi lại ảnh bạn đã duyệt hoặc loại.
        </div>
      )}
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="grid">
        {list.map((a) => (
          <div key={a.id} className={`tile st-${a.status} ${sel.has(a.id) ? 'sel' : ''}`} onClick={() => toggle(a.id)} onDoubleClick={() => open(a)}>
            {a.kind === 'image' && <img loading="lazy" src={fileUrl(props.id, shown(a))} />}
            {a.kind === 'clip' && <video src={fileUrl(props.id, a.file)} muted preload="metadata" />}
            {a.kind === 'film' && <div className="film">🎞 Phim gốc<br />{a.title}</div>}
            <div className="cap">
              <span className="ellipsis">{a.keys[0]}</span>
              {(props.usage.get(a.id) || 0) > 0 && <span className="pill">×{props.usage.get(a.id)}</span>}
              {a.kind === 'clip' && <span className="pill">clip</span>}
              {a.generated && <span className="pill">tạo</span>}
              {a.status_by === 'human' && <span className="pill" title="Bạn đã quyết định; agent sẽ không đổi lại">bạn</span>}
              {a.enhanced ? <span className="pill sharp" title="Đã làm nét">✨</span>
                : a.quality && a.quality !== 'ok' && <span className="pill blur" title="Sẽ trông mờ trên video 1080p">{a.quality === 'blurry' ? 'mờ' : 'hơi mờ'}</span>}
            </div>
          </div>
        ))}
      </div>
      <p className="small muted">Bấm để chọn nhiều, bấm đúp để xem lớn, nguồn và so sánh trước/sau khi làm nét. Ảnh bị loại sẽ không được dùng khi lập lại kế hoạch cảnh.</p>
      {preview && (
        <div className="modal" onClick={() => setPreview(null)}>
          <div className="modal-body" onClick={(e) => e.stopPropagation()}>
            {preview.kind === 'clip' ? <video src={fileUrl(props.id, preview.file)} controls autoPlay /> : preview.file && <img src={fileUrl(props.id, shown(preview, original))} />}
            <div className="meta">
              <strong>{preview.title}</strong>
              <div className="small muted">{preview.keys.join(', ')} · {preview.source}{preview.date ? ` · ${preview.date}` : ''}{preview.w ? ` · ${preview.w}×${preview.h}` : ''}</div>
              <div className="small">{preview.license}</div>
              {preview.enhanced && preview.enhance && <div className="small">
                ✨ Đã làm nét: {preview.enhance.from.join('×')} → {preview.enhance.to.join('×')} ({preview.enhance.methods.map((m) => METHOD[m]).join(' + ')})
              </div>}
              {!preview.enhanced && preview.quality && preview.quality !== 'ok' && <div className="small warn-text">Ảnh này sẽ trông {preview.quality === 'blurry' ? 'mờ' : 'hơi mờ'} trên video 1080p.{preview.enhance_tried ? ' Chi tiết thật trong ảnh quá ít (bản quét hỏng hoặc quá mờ) và không tìm được bản tốt hơn; AI ở mức này sẽ vẽ bịa chi tiết nên không dùng — nên thay bằng ảnh khác nếu là cảnh quan trọng.' : ''}</div>}
              {preview.reason && <div className="small warn-text">Lý do loại: {preview.reason}</div>}
              <div className="row">
                {preview.enhanced && <button className="ghost" onClick={() => setOriginal(!original)}>{original ? 'Xem bản làm nét' : 'Xem ảnh gốc'}</button>}
                {preview.enhanced && <button className="ghost" disabled={running || frozen} title="Xoá bản làm nét; lần render sau dùng lại ảnh gốc"
                  onClick={() => act(() => api.revertEnhance(props.id, [preview.id]), () => setPreview(null))}>Dùng ảnh gốc</button>}
                {preview.page && <button className="ghost" onClick={() => api.openExternal(preview.page!)}>Mở trang nguồn ↗</button>}
                <button disabled={frozen} onClick={() => act(() => api.setAssetStatus(props.id, [preview.id], 'approved'), () => setPreview(null))}>✓ Dùng</button>
                <button className="danger" disabled={frozen} onClick={() => act(() => api.setAssetStatus(props.id, [preview.id], 'rejected', 'Người dùng loại'), () => setPreview(null))}>✗ Loại</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
