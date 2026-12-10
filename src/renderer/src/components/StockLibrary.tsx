import { useEffect, useState } from 'react'
import type { ChannelSummary, StockClip, StockKind } from '@shared/types'
import { api, errMsg, fmtBytes } from '../lib'
import ConfirmModal, { type ConfirmState } from './ConfirmModal'

/** A channel's intro/outro library (3.5): add, rename, preview, delete, and pick the default for new projects. */
export default function StockLibrary(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [clips, setClips] = useState<StockClip[]>([])
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const reload = () => api.stock.list(ch.id).then(setClips).catch((e) => setErr(errMsg(e)))
  useEffect(() => { reload() }, [ch.id, ch.updatedAt])

  const act = (f: () => Promise<unknown>) => { setErr(''); f().then(reload).catch((e) => setErr(errMsg(e))) }
  const setDefault = (kind: StockKind, id: string | null) => act(() => api.channels.setDefaultClip(ch.id, kind, id))

  const column = (kind: StockKind) => {
    const list = clips.filter((c) => c.kind === kind)
    const def = kind === 'intro' ? ch.defaultIntro : ch.defaultOutro
    return (
      <div className="stock-col">
        <div className="row stock-head"><h3 className="grow">{kind === 'intro' ? 'Intro' : 'Outro'}</h3><button onClick={() => act(() => api.stock.add(ch.id, kind))}>+ Thêm {kind}</button></div>
        <label className="check small stock-none"><input type="radio" name={`def-${kind}`} checked={!def} onChange={() => setDefault(kind, null)} /> Không có mặc định</label>
        <div className="stock-list">
          {list.length === 0 && <p className="small muted">Chưa có {kind} nào.</p>}
          {list.map((c) => (
            <div key={c.id} className="stock-item">
              {c.missing ? <div className="small bad">Mất file</div> : <video src={`vidcc://stock/${c.id}`} muted preload="metadata" controls />}
              <div className="stock-meta">
                <input defaultValue={c.name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.name) act(() => api.stock.rename(c.id, v)) }} />
                <label className="check small" style={{ marginTop: 6 }}>
                  <input type="radio" name={`def-${kind}`} checked={def === c.id} onChange={() => setDefault(kind, c.id)} /> Mặc định cho dự án mới
                </label>
                <div className="small muted">{fmtBytes(c.size)}</div>
              </div>
              <button className="ghost danger small" onClick={() => setConfirm({
                title: `Xoá ${kind} “${c.name}”?`,
                body: <p>Clip bị xoá khỏi thư viện của kênh. Dự án đã chọn clip này sẽ ghép không có {kind} cho tới khi bạn chọn clip khác.</p>,
                cancel: 'Giữ lại', confirm: 'Xoá',
                onConfirm: () => act(() => api.stock.remove(c.id))
              })}>Xoá</button>
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <section className="card">
      <div className="ch-sec-head"><h2>Intro / Outro</h2>
        <span className="ch-info" title="Mỗi dự án tự chọn intro/outro (hoặc không dùng) khi tạo và ở tab Bàn giao; “mặc định” chỉ là lựa chọn được chọn sẵn. File được chép vào thư mục kênh (clips/).">ⓘ</span>
        <span className="small muted">thêm / xoá có hiệu lực ngay</span></div>      <div className="grid2 stock-grid">{column('intro')}{column('outro')}</div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </section>
  )
}
