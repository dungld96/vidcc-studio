import { useEffect, useMemo, useState } from 'react'
import type { Asset, JobInfo, Plan, Shot } from '@shared/types'
import { api, errMsg, fileUrl, fmtTime } from '../lib'

export default function Shots(props: { id: string; plan: Plan | null; assets: Asset[]; jobs: JobInfo[]; segments: { n: number; rendered: boolean; a?: number; b?: number }[] }) {
  const [edits, setEdits] = useState<Record<string, Partial<Shot>>>({})
  const [picking, setPicking] = useState<Shot | null>(null)
  const [still, setStill] = useState<{ t: number; src: string } | null>(null)
  const [err, setErr] = useState('')
  const [onlyText, setOnlyText] = useState('')
  const running = props.jobs.some((j) => j.status === 'running' && j.kind !== 'upload')

  useEffect(() => { setEdits({}) }, [props.plan])

  if (!props.plan) return <p className="muted page-inner">Chưa có danh sách cảnh. Agent sẽ tạo ở công đoạn “Kế hoạch cảnh”, hoặc bấm <button onClick={() => api.runTool(props.id, 'plan')}>Lập danh sách cảnh</button></p>

  const shots = props.plan.shots.map((s) => ({ ...s, ...edits[s.id] }))
  const dirty = Object.keys(edits).length
  const byId = new Map(props.assets.map((a) => [a.id, a]))
  const segOf = (t: number) => props.segments.find((s) => s.a != null && s.b != null && t >= s.a! && t < s.b!)?.n

  const edit = (s: Shot, patch: Partial<Shot>) => setEdits({ ...edits, [s.id]: { ...edits[s.id], id: s.id, ...patch, locked: true } })
  const save = async (render: boolean) => {
    setErr('')
    try {
      await api.savePlan(props.id, Object.values(edits))
      setEdits({})
      if (render) await api.runTool(props.id, 'render')
    } catch (e) { setErr(errMsg(e)) }
  }
  const showStill = async (t: number) => {
    try {
      const rel = (await api.runTool(props.id, 'still', t)) as string
      setStill({ t, src: fileUrl(props.id, rel, Date.now()) })
    } catch (e) { setErr(errMsg(e)) }
  }
  const visible = shots.filter((s) => !onlyText || (s.text || s.title || s.label || '').includes(onlyText))

  return (
    <div className="shots">
      <div className="toolbar">
        <span className="small">{props.plan.shots.length} cảnh · {fmtTime(props.plan.duration)}</span>
        <input placeholder="Lọc theo lời thoại…" value={onlyText} onChange={(e) => setOnlyText(e.target.value)} />
        <div className="grow" />
        {dirty > 0 && <span className="small warn-text">{dirty} cảnh đã sửa chưa lưu</span>}
        <button disabled={!dirty || running} onClick={() => save(false)}>Lưu</button>
        <button className="primary" disabled={running} onClick={() => save(true)}>{running ? 'Đang chạy…' : 'Lưu & render phần thay đổi'}</button>
        <button className="ghost" disabled={running} title="Lập lại toàn bộ từ từ khoá; giữ các cảnh bạn đã khoá" onClick={() => api.runTool(props.id, 'plan')}>Lập lại kế hoạch</button>
      </div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="shot-list">
        {visible.map((s) => {
          const a = s.asset ? byId.get(s.asset) : undefined
          const seg = segOf(s.s)
          return (
            <div key={s.id} className={`shot k-${s.kind} ${edits[s.id] ? 'dirty' : ''} ${s.locked ? 'locked' : ''}`}>
              <div className="time">
                <div>{fmtTime(s.s)}</div>
                <div className="muted small">{(s.e - s.s).toFixed(1)} s</div>
                {seg != null && <div className="muted small">đoạn {seg}</div>}
              </div>
              <div className="thumb" onClick={() => (s.kind === 'image' || s.kind === 'clip' || s.kind === 'chapter') && setPicking(s)} title="Bấm để đổi tư liệu">
                {s.file && s.file.endsWith('.mp4') ? <video src={fileUrl(props.id, s.file)} muted preload="metadata" /> : s.file ? <img loading="lazy" src={fileUrl(props.id, s.file)} /> : <div className="ph">{s.kind === 'opening' ? 'Mở đầu' : '—'}</div>}
                {s.kind === 'chapter' && <div className="badge">{s.num} {s.title}</div>}
              </div>
              <div className="info">
                <div className="row small">
                  <span className="pill">{{ opening: 'Mở đầu', chapter: 'Thẻ chương', image: 'Ảnh', clip: 'Clip' }[s.kind]}</span>
                  {a && <span className="muted ellipsis">{a.keys[0]} · {a.title}</span>}
                  {s.locked && <span className="pill lock" title="Bạn đã sửa cảnh này; agent và “Lập lại kế hoạch” sẽ giữ nguyên">🔒</span>}
                </div>
                <div className="text">{s.kind === 'chapter' ? `${s.num}　${s.title}` : s.text}</div>
                {(s.kind === 'image' || s.kind === 'clip') && (
                  <input className="label-input" placeholder="Chú thích tên (vd: 東郷平八郎 連合艦隊司令長官)" value={s.label || ''} onChange={(e) => edit(s, { label: e.target.value || null })} />
                )}
              </div>
              <div className="actions">
                <button className="ghost small" onClick={() => showStill(s.s + Math.min(2, (s.e - s.s) / 2))}>Xem khung</button>
                {s.locked && <button className="ghost small" onClick={() => edit(s, { locked: false })}>Mở khoá</button>}
              </div>
            </div>
          )
        })}
      </div>
      {picking && <AssetPicker id={props.id} assets={props.assets} shot={picking} onPick={(a) => { edit(picking, { asset: a.id, file: a.file, kind: picking.kind === 'chapter' ? 'chapter' : a.kind === 'clip' ? 'clip' : 'image' }); setPicking(null) }} onClose={() => setPicking(null)} />}
      {still && (
        <div className="modal" onClick={() => setStill(null)}>
          <div className="modal-body wide" onClick={(e) => e.stopPropagation()}>
            <img src={still.src} />
            <div className="small muted">Khung hình tại {fmtTime(still.t)} (từ kế hoạch đã lưu)</div>
          </div>
        </div>
      )}
    </div>
  )
}

function AssetPicker(props: { id: string; assets: Asset[]; shot: Shot; onPick: (a: Asset) => void; onClose: () => void }) {
  const cur = props.assets.find((a) => a.id === props.shot.asset)
  const [key, setKey] = useState(cur?.keys[0] || '')
  const [q, setQ] = useState('')
  const keys = useMemo(() => [...new Set(props.assets.flatMap((a) => a.keys))].sort(), [props.assets])
  const list = props.assets.filter((a) => a.status !== 'rejected' && (a.kind === 'image' || (a.kind === 'clip' && props.shot.kind !== 'chapter')) &&
    (!key || a.keys.includes(key)) && (!q || (a.title + a.keys.join(' ')).toLowerCase().includes(q.toLowerCase())))
  return (
    <div className="modal" onClick={props.onClose}>
      <div className="modal-body picker" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong className="grow">Chọn tư liệu cho cảnh {fmtTime(props.shot.s)}</strong>
          <select value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="">Mọi chủ đề</option>
            {keys.map((k) => <option key={k}>{k}</option>)}
          </select>
          <input placeholder="Tìm…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="ghost" onClick={props.onClose}>Đóng</button>
        </div>
        <p className="small muted ellipsis">“{props.shot.text}”</p>
        <div className="grid">
          {list.map((a) => (
            <div key={a.id} className={`tile ${a.id === props.shot.asset ? 'sel' : ''}`} onClick={() => props.onPick(a)}>
              {a.kind === 'clip' ? <video src={fileUrl(props.id, a.file)} muted preload="metadata" /> : <img loading="lazy" src={fileUrl(props.id, a.file)} />}
              <div className="cap"><span className="ellipsis">{a.keys[0]}</span></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
