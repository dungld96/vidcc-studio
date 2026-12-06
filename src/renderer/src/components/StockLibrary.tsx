import { useEffect, useState } from 'react'
import type { Settings, StockClip, StockKind } from '@shared/types'
import { api, errMsg, fmtBytes } from '../lib'
import ConfirmModal, { type ConfirmState } from './ConfirmModal'

/** Channel intro/outro library: add, rename, preview, delete, and pick the default for new projects. */
export default function StockLibrary() {
  const [clips, setClips] = useState<StockClip[]>([])
  const [s, setS] = useState<Settings | null>(null)
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const reload = () => Promise.all([api.stock.list(), api.settings.get()]).then(([c, st]) => { setClips(c); setS(st) })
  useEffect(() => { reload() }, [])
  if (!s) return null

  const setDefault = async (kind: StockKind, id: string | null) => {
    setS(await api.settings.save(kind === 'intro' ? { defaultIntro: id } : { defaultOutro: id }))
  }
  const add = async (kind: StockKind) => {
    setErr('')
    try { await api.stock.add(kind); await reload() } catch (e) { setErr(errMsg(e)) }
  }

  const column = (kind: StockKind) => {
    const list = clips.filter((c) => c.kind === kind)
    const def = kind === 'intro' ? s.defaultIntro : s.defaultOutro
    return (
      <div className="stock-col">
        <div className="row stock-head"><h3 className="grow">{kind === 'intro' ? 'Intro' : 'Outro'}</h3><button onClick={() => add(kind)}>+ Thêm {kind}</button></div>
        <label className="check small stock-none"><input type="radio" name={`def-${kind}`} checked={!def} onChange={() => setDefault(kind, null)} /> Không có mặc định</label>
        <div className="stock-list">
          {list.length === 0 && <p className="small muted">Chưa có {kind} nào.</p>}
          {list.map((c) => (
            <div key={c.id} className="stock-item">
              {c.missing ? <div className="small bad">Mất file</div> : <video src={`vidcc://stock/${c.id}`} muted preload="metadata" controls />}
              <div className="stock-meta">
                <input defaultValue={c.name} onBlur={async (e) => { if (e.target.value.trim() && e.target.value !== c.name) { await api.stock.rename(c.id, e.target.value.trim()); reload() } }} />
                <label className="check small" style={{ marginTop: 6 }}>
                  <input type="radio" name={`def-${kind}`} checked={def === c.id} onChange={() => setDefault(kind, c.id)} /> Mặc định cho dự án mới
                </label>
                <div className="small muted">{fmtBytes(c.size)}</div>
              </div>
              <button className="ghost danger small" onClick={() => setConfirm({
                title: `Xoá ${kind} “${c.name}”?`,
                body: <p>Clip bị xoá khỏi thư viện. Dự án đã chọn clip này sẽ ghép không có {kind} cho tới khi bạn chọn clip khác.</p>,
                cancel: 'Giữ lại', confirm: 'Xoá',
                onConfirm: async () => { await api.stock.remove(c.id); if (def === c.id) await setDefault(kind, null); reload() }
              })}>Xoá</button>
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <section className="card">
      <h2>Intro / Outro của kênh</h2>
      <p className="small muted">Thư viện dùng chung cho mọi dự án. Mỗi dự án tự chọn intro/outro (hoặc không dùng) khi tạo và ở tab Bàn giao; “mặc định” chỉ là lựa chọn được chọn sẵn, đổi được.</p>
      <div className="grid2 stock-grid">{column('intro')}{column('outro')}</div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </section>
  )
}
