import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { orphanTarget, qaOf, type Asset, type JobInfo, type LockInfo, type Plan, type QaFile, type QaIssue, type SegmentInfo, type Shot, type ShotEdit } from '@shared/types'
import { agentRendering, api, errMsg, fileUrl, fmtTime } from '../lib'

type Edits = Record<string, ShotEdit>

const ISSUE_VI: Record<QaIssue, string> = { mismatch: 'Lệch nội dung', period: 'Sai thời kỳ / hiện đại', duplicate: 'Trùng lặp', quality: 'Chất lượng kém', other: 'Vấn đề khác' }
const reviewable = (s: Shot) => s.kind === 'image' || s.kind === 'clip' || (s.kind === 'chapter' && !!s.asset)

export default function Shots(props: {
  id: string; plan: Plan | null; assets: Asset[]; jobs: JobInfo[]
  segments: SegmentInfo[]
  locks: Record<string, LockInfo>
  edits: Edits; setEdits: Dispatch<SetStateAction<Edits>>
  qa: QaFile | null
}) {
  const { edits, setEdits } = props
  const [picking, setPicking] = useState<Shot | null>(null)
  const [still, setStill] = useState<{ t: number; src: string } | null>(null)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [onlyText, setOnlyText] = useState('')
  const [onlyQa, setOnlyQa] = useState<'' | 'flagged' | 'unreviewed'>('')
  const running = props.jobs.some((j) => j.status === 'running' && j.kind !== 'upload')
  const agentRun = !!agentRendering(props.locks)
  // plan.py (agent or app) is rewriting work/plan.json: view only until it is done.
  const planLock = props.locks.plan
  const frozen = !!planLock

  const run = (fn: () => Promise<unknown>) => fn().catch((e) => setErr(errMsg(e)))
  if (!props.plan) return <p className="muted page-inner">Chưa có danh sách cảnh. Agent sẽ tạo ở công đoạn “Kế hoạch cảnh”, hoặc bấm <button disabled={frozen || running} onClick={() => run(() => api.runTool(props.id, 'plan'))}>Lập danh sách cảnh</button></p>

  // An edit belongs to the shot that had its id *and* start time when it was made; after the
  // plan is rebuilt it may match nothing (stale): kept aside, never applied to another shot.
  const byShot = new Map(props.plan.shots.map((s) => [s.id, s]))
  const matches = (e: ShotEdit) => { const s = byShot.get(e.id); return !!s && Math.abs(s.s - e.base_s) <= 0.01 }
  const all = Object.values(edits)
  const live = all.filter(matches)
  const stale = all.filter((e) => !matches(e))
  const liveById = new Map(live.map((e) => [e.id, e]))
  const shots = props.plan.shots.map((s) => {
    const e = liveById.get(s.id)
    if (!e) return s
    const { base_s: _b, ...patch } = e
    return { ...s, ...patch }
  })
  const dirty = live.length
  const byId = new Map(props.assets.map((a) => [a.id, a]))
  const segOf = (t: number) => props.segments.find((s) => s.a != null && s.b != null && t >= s.a! && t < s.b!)

  const edit = (s: Shot, patch: Partial<Shot>) => {
    if (frozen) return
    setEdits((cur) => {
      const prev = liveById.get(s.id)
      return { ...cur, [s.id]: { ...prev, ...patch, id: s.id, base_s: prev?.base_s ?? s.s, locked: patch.locked ?? true } }
    })
  }
  const save = async (render: boolean) => {
    setErr('')
    setNote('')
    try {
      if (live.length) {
        const sent = new Map(live.map((e) => [e.id, e]))
        const r = await api.savePlan(props.id, live)
        // drop what was written, unless it was edited again while saving
        setEdits((cur) => {
          const next = { ...cur }
          for (const i of r.applied) if (next[i] === sent.get(i)) delete next[i]
          return next
        })
        if (r.skipped.length) setNote(`${r.skipped.length} sửa không lưu được vì kế hoạch cảnh vừa thay đổi.`)
      }
      if (render) await api.runTool(props.id, 'render')
    } catch (e) { setErr(errMsg(e)) }
  }
  const dropStale = () => setEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([, e]) => matches(e))))
  const showStill = async (t: number) => {
    try {
      const rel = (await api.runTool(props.id, 'still', t)) as string
      setStill({ t, src: fileUrl(props.id, rel, Date.now()) })
    } catch (e) { setErr(errMsg(e)) }
  }
  // the agent's review (work/qa.json): counted over the shots it may change (not the human's locked ones)
  const qaState = (s: Shot) => (s.locked || !reviewable(s) ? null : qaOf(props.qa, s)?.verdict ?? 'unreviewed')
  const qaCount = { ok: 0, fixed: 0, flagged: 0, unreviewed: 0 }
  for (const s of props.plan.shots) { const v = qaState(s); if (v) qaCount[v]++ }
  const visible = shots.filter((s) => (!onlyText || (s.text || s.title || s.label || '').includes(onlyText))
    && (!onlyQa || qaState(props.plan!.shots.find((x) => x.id === s.id) ?? s) === onlyQa))

  return (
    <div className="shots">
      <div className="toolbar">
        <span className="small">{props.plan.shots.length} cảnh · {fmtTime(props.plan.duration)}</span>
        <input placeholder="Lọc theo lời thoại…" value={onlyText} onChange={(e) => setOnlyText(e.target.value)} />
        {props.qa && (
          <>
            <span className="small muted" title="Agent tự kiểm tra từng cảnh (khớp lời thoại, đúng thời kỳ, không trùng lặp) trước khi render">
              Agent kiểm tra: {qaCount.ok} đạt · {qaCount.fixed} đã thay · <span className={qaCount.flagged ? 'bad' : ''}>{qaCount.flagged} gắn cờ</span> · {qaCount.unreviewed} chưa xem
            </span>
            <select value={onlyQa} onChange={(e) => setOnlyQa(e.target.value as typeof onlyQa)}>
              <option value="">Mọi cảnh</option>
              <option value="flagged">Chỉ cảnh bị gắn cờ</option>
              <option value="unreviewed">Chỉ cảnh chưa kiểm tra</option>
            </select>
          </>
        )}
        <div className="grow" />
        {dirty > 0 && <span className="small warn-text">{dirty} cảnh đã sửa chưa lưu</span>}
        <button disabled={!dirty || running || frozen} onClick={() => save(false)}>Lưu</button>
        <button className="primary" disabled={running || frozen || agentRun} title={agentRun ? 'Agent đang render; bấm Lưu, các đoạn đổi sẽ được render khi ghép' : undefined}
          onClick={() => save(true)}>{running || agentRun ? 'Đang render…' : 'Lưu & render phần thay đổi'}</button>
        <button className="ghost" disabled={running || frozen || all.length > 0}
          title={all.length ? 'Lưu hoặc bỏ các sửa chưa lưu trước khi lập lại kế hoạch' : 'Lập lại toàn bộ từ từ khoá; giữ các cảnh bạn đã khoá'}
          onClick={() => run(() => api.runTool(props.id, 'plan'))}>Lập lại kế hoạch</button>
      </div>
      {frozen && (
        <div className="banner warn small">
          <span className="spin" /> {planLock.owner === 'app' ? 'Đang lập lại kế hoạch cảnh' : 'Agent đang lập lại kế hoạch cảnh'}, tạm khoá sửa.
          {all.length > 0 && ' Sửa chưa lưu của bạn vẫn được giữ.'}
        </div>
      )}
      {stale.length > 0 && (
        <div className="banner warn small">
          Kế hoạch cảnh vừa thay đổi: {stale.length} sửa chưa lưu không còn khớp cảnh nào nên sẽ không được lưu
          ({stale.slice(0, 5).map((e) => fmtTime(e.base_s) + (e.label ? ` “${e.label}”` : '')).join(', ')}{stale.length > 5 ? '…' : ''}).{' '}
          <button className="ghost small" onClick={dropStale}>Bỏ các sửa này</button>
        </div>
      )}
      {(props.plan.orphaned_locked?.length ?? 0) > 0 && (
        <div className="banner warn small orphans">
          <div>Kế hoạch cảnh vừa được lập lại với mốc thời gian mới: {props.plan.orphaned_locked!.length} cảnh bạn đã khoá không còn chỗ khớp.
            Agent không xoá chúng; bạn chọn áp lại vào cảnh đang nằm ở mốc cũ, hoặc bỏ.</div>
          {props.plan.orphaned_locked!.map((o) => {
            const t = orphanTarget(props.plan!, o)
            return (
              <div key={o.oid} className="row">
                {o.file && !o.file.endsWith('.mp4') && <img className="mini" src={fileUrl(props.id, o.file)} />}
                <span className="grow">
                  Trước ở {fmtTime(o.s)} · {o.kind === 'chapter' ? `thẻ chương ${o.num ?? ''} ${o.title ?? ''}` : o.label ? `“${o.label}”` : (o.text ?? '').slice(0, 30)}
                  {t ? ` → giờ là cảnh ${fmtTime(t.s)}` : ' → mốc này giờ là loại cảnh khác'}
                </span>
                <button className="ghost small" disabled={!t || frozen} onClick={() => run(() => api.resolveOrphan(props.id, o.oid, true))}>Áp vào cảnh đang ở mốc này</button>
                <button className="ghost small" disabled={frozen} onClick={() => run(() => api.resolveOrphan(props.id, o.oid, false))}>Bỏ</button>
              </div>
            )
          })}
        </div>
      )}
      {note && <div className="banner warn small" onClick={() => setNote('')}>{note}</div>}
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="shot-list">
        {visible.map((s) => {
          const a = s.asset ? byId.get(s.asset) : undefined
          const seg = segOf(s.s)
          const q = s.locked ? null : qaOf(props.qa, props.plan!.shots.find((x) => x.id === s.id) ?? s)
          return (
            <div key={s.id} className={`shot k-${s.kind} ${liveById.has(s.id) ? 'dirty' : ''} ${s.locked ? 'locked' : ''}`}>
              <div className="time">
                <div>{fmtTime(s.s)}</div>
                <div className="muted small">{(s.e - s.s).toFixed(1)} s</div>
                {seg && <div className={`small ${seg.state === 'fresh' || !seg.state ? 'muted' : 'warn-text'}`}
                  title={seg.state === 'stale' ? 'Đoạn này đã render theo nội dung cũ; sẽ render lại khi bấm render hoặc ghép video' : seg.state === 'missing' ? 'Đoạn này chưa được render' : undefined}>
                  đoạn {seg.n}{seg.state === 'stale' ? ' · cũ' : seg.state === 'missing' ? ' · chưa render' : ''}</div>}
              </div>
              <div className="thumb" onClick={() => !frozen && (s.kind === 'image' || s.kind === 'clip' || s.kind === 'chapter') && setPicking(s)} title="Bấm để đổi tư liệu">
                {s.file && s.file.endsWith('.mp4') ? <video src={fileUrl(props.id, s.file)} muted preload="metadata" /> : s.file ? <img loading="lazy" src={fileUrl(props.id, s.file)} /> : <div className="ph">{s.kind === 'opening' ? 'Mở đầu' : '—'}</div>}
                {s.kind === 'chapter' && <div className="badge">{s.num} {s.title}</div>}
              </div>
              <div className="info">
                <div className="row small">
                  <span className="pill">{{ opening: 'Mở đầu', chapter: 'Thẻ chương', image: 'Ảnh', clip: 'Clip' }[s.kind]}</span>
                  {a && <span className="muted ellipsis">{a.keys[0]} · {a.title}</span>}
                  {s.locked && <span className="pill lock" title="Bạn đã sửa cảnh này; agent và “Lập lại kế hoạch” sẽ giữ nguyên">🔒</span>}
                  {q?.verdict === 'flagged' && <span className="pill qa-flag" title={q.note || ''}>⚑ {ISSUE_VI[q.issues?.[0] ?? 'other']}</span>}
                  {q?.verdict === 'fixed' && <span className="pill qa-fixed" title={q.note || ''}>Agent đã thay ảnh</span>}
                  {q?.verdict === 'ok' && <span className="small muted" title="Agent đã kiểm tra cảnh này">✓</span>}
                </div>
                {q?.verdict === 'flagged' && q.note && <div className="small bad">{q.note}</div>}
                <div className="text">{s.kind === 'chapter' ? `${s.num}　${s.title}` : s.text}</div>
                {(s.kind === 'image' || s.kind === 'clip') && (
                  <input className="label-input" disabled={frozen} placeholder="Chú thích tên (vd: 東郷平八郎 連合艦隊司令長官)" value={s.label || ''} onChange={(e) => edit(s, { label: e.target.value || null })} />
                )}
              </div>
              <div className="actions">
                <button className="ghost small" onClick={() => showStill(s.s + Math.min(2, (s.e - s.s) / 2))}>Xem khung</button>
                {s.locked && <button className="ghost small" disabled={frozen} onClick={() => edit(s, { locked: false })}>Mở khoá</button>}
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
