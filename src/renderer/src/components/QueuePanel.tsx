import { useEffect, useState } from 'react'
import type { ChannelSummary, ProjectSummary, QueueItem, QueueState } from '@shared/types'
import { autoRunning } from '@shared/types'
import { ago, api, errMsg, fmtWhen } from '../lib'

const STATUS: Record<QueueItem['status'], { label: string; cls: string }> = {
  waiting: { label: 'Đang chờ', cls: '' },
  running: { label: 'Đang chạy', cls: 'auto' },
  delivered: { label: 'Đã bàn giao', cls: 'qa-fixed' },
  failed: { label: 'Bỏ qua', cls: 'qa-flag' },
  removed: { label: 'Đã bỏ', cls: '' }
}
const OUTCOME: Record<string, string> = {
  failed: 'Thất bại', stalled: 'Không tiến triển', blocked: 'Chưa chạy được', handed_over: 'Bạn đã chuyển sang thủ công', skipped: 'Không bắt đầu được'
}

export function useQueue(): QueueState | null {
  const [q, setQ] = useState<QueueState | null>(null)
  useEffect(() => {
    api.queue.get().then(setQ)
    return api.onPush((ev) => { if (ev.kind === 'queue') setQ(ev.queue) })
  }, [])
  return q
}

/** Production queue (3.1) on the projects page: autonomous runs one after another. One queue for every channel
 * (3.5: the plan's limits are the account's); each row names its channel, and the list can show one channel only. */
export default function QueuePanel(props: {
  projects: ProjectSummary[]; channels: ChannelSummary[]; channel: ChannelSummary; open: (id: string) => void; onAdd: () => void
}) {
  const q = useQueue()
  const [err, setErr] = useState('')
  const [pick, setPick] = useState('')
  const [onlyThis, setOnlyThis] = useState(false)
  if (!q) return null
  const chanOf = new Map(props.projects.map((p) => [p.id, p.channelId]))
  const nameOf = new Map(props.channels.map((c) => [c.id, c.name]))
  const shown = (i: QueueItem) => !onlyThis || chanOf.get(i.projectId) === props.channel.id
  const tag = (i: QueueItem) => {
    const cid = chanOf.get(i.projectId)
    const n = cid ? nameOf.get(cid) : null
    return n ? <span className="pill" title="Kênh">{n}</span> : null
  }
  const waitingAll = q.items.filter((i) => i.status === 'waiting')
  const waiting = waitingAll.filter(shown)
  const runningItem = q.items.find((i) => i.status === 'running')
  const running = runningItem && shown(runningItem) ? runningItem : undefined
  const done = q.items.filter((i) => (i.status === 'delivered' || i.status === 'failed') && shown(i))
  const queued = new Set(q.items.filter((i) => i.status === 'waiting' || i.status === 'running').map((i) => i.projectId))
  // Existing projects worth queueing: not finished. Those the queue skipped last time come first, with why.
  const lastSkip = new Map<string, QueueItem>()
  for (const i of done) {
    if (i.status !== 'failed') continue
    const prev = lastSkip.get(i.projectId)
    if (!prev || (i.endedAt ?? 0) > (prev.endedAt ?? 0)) lastSkip.set(i.projectId, i)
  }
  const candidates = props.projects.filter((p) => p.channelId === props.channel.id && !queued.has(p.id) && !autoRunning(p) && !p.delivered)
  const retry = candidates.filter((p) => lastSkip.has(p.id))
  const unfinished = candidates.filter((p) => !lastSkip.has(p.id))
  const skipLabel = (id: string) => {
    const it = lastSkip.get(id)!
    const why = `${OUTCOME[it.outcome ?? ''] ?? 'Bỏ qua'}${it.reason ? `: ${it.reason}` : ''}`
    return why.length > 90 ? `${why.slice(0, 89)}…` : why
  }
  const act = (f: () => Promise<unknown>) => { setErr(''); f().catch((e) => setErr(errMsg(e))) }
  const addExisting = () => {
    if (!pick) return
    act(async () => { const r = await api.queue.add([pick]); setPick(''); if (r.refused.length) setErr(r.refused.join('\n')) })
  }

  return (
    <section className="card queue">
      <div className="row">
        <h2 className="grow">Hàng đợi sản xuất</h2>
        {q.running
          ? <>
              <span className="pill auto">Đang chạy{q.startedAt ? ` từ ${fmtWhen(q.startedAt)}` : ''}</span>
              <button title="Video đang chạy làm tiếp tới khi xong; không bắt đầu video mới" onClick={() => act(api.queue.pause)}>⏸ Tạm dừng sau video này</button>
            </>
          : <button className="primary" disabled={!waitingAll.length && !runningItem} onClick={() => act(api.queue.start)}>▶ Chạy hàng đợi</button>}
        <button onClick={props.onAdd} title={`Thêm video mới của kênh ${props.channel.name}`}>+ Thêm video</button>
      </div>
      <p className="small muted">
        Các video chạy <b>tự động</b> lần lượt từng cái, tới khi bàn giao. Video nào thất bại hoặc không chạy được thì được ghi lý do và bỏ qua, hàng đợi chạy tiếp video kế.
        Hết hạn mức gói của agent (Claude hoặc ChatGPT) thì cả hàng chờ rồi tự làm tiếp. App phải để mở (máy không được ngủ); tắt app thì lần mở sau hàng đợi chạy tiếp.
        {!q.running && runningItem && ' Hàng đợi đang tạm dừng: video đang chạy vẫn làm tới khi xong.'}
      </p>
      {props.channels.length > 1 && (
        <label className="check small"><input type="checkbox" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} /> Chỉ hiện video của kênh {props.channel.name}
          {onlyThis && waitingAll.length > waiting.length ? ` (còn ${waitingAll.length - waiting.length} video của kênh khác đang chờ)` : ''}</label>
      )}
      {err && <div className="banner error" onClick={() => setErr('')} style={{ whiteSpace: 'pre-line' }}>{err}</div>}

      {q.items.filter(shown).length === 0 && <p className="muted small">Chưa có video nào trong hàng đợi.</p>}
      <div className="queue-list">
        {[...(running ? [running] : []), ...waiting].map((it) => {
          const w = waitingAll.indexOf(it)
          return (
            <div key={it.projectId} className="queue-row">
              <span className={`pill ${STATUS[it.status].cls}`}>{STATUS[it.status].label}</span>
              {tag(it)}
              <button className="link grow ellipsis" onClick={() => props.open(it.projectId)}>{it.name}</button>
              {it.status === 'running'
                ? <span className="small muted">{it.startedAt ? `bắt đầu ${fmtWhen(it.startedAt)}` : ''}</span>
                : <>
                    <button className="ghost small" disabled={w <= 0} title="Lên trước" onClick={() => act(() => api.queue.move(it.projectId, -1))}>↑</button>
                    <button className="ghost small" disabled={w >= waitingAll.length - 1} title="Xuống sau" onClick={() => act(() => api.queue.move(it.projectId, 1))}>↓</button>
                    <button className="ghost small" title="Bỏ khỏi hàng đợi (dự án vẫn giữ nguyên)" onClick={() => act(() => api.queue.remove(it.projectId))}>✕</button>
                  </>}
            </div>
          )
        })}
      </div>

      {candidates.length > 0 && (
        <div className="row small" style={{ marginTop: 8 }}>
          <select className="grow" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Thêm dự án chưa xong vào hàng đợi…</option>
            {retry.length > 0 && (
              <optgroup label="Bị bỏ qua lần trước">
                {retry.map((p) => <option key={p.id} value={p.id} title={lastSkip.get(p.id)?.reason}>{p.name} · {skipLabel(p.id)}</option>)}
              </optgroup>
            )}
            {unfinished.length > 0 && (
              <optgroup label="Chưa bàn giao">
                {unfinished.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </optgroup>
            )}
          </select>
          <button disabled={!pick} onClick={addExisting}>Thêm</button>
        </div>
      )}

      {done.length > 0 && (
        <>
          <div className="row" style={{ marginTop: 12 }}>
            <h3 className="grow">Kết quả{q.finishedAt ? ` · hàng đợi xong ${fmtWhen(q.finishedAt)}` : ''}</h3>
            <span className="small muted">{done.filter((i) => i.status === 'delivered').length}/{done.length} đã bàn giao</span>
            <button className="ghost small" disabled={q.running && !!running} onClick={() => act(api.queue.clearFinished)}>Xoá kết quả</button>
          </div>
          <div className="queue-list">
            {done.map((it) => (
              <div key={`${it.projectId}-${it.endedAt}`} className="queue-row">
                <span className={`pill ${STATUS[it.status].cls}`}>{STATUS[it.status].label}</span>
                {tag(it)}
                <button className="link ellipsis" onClick={() => props.open(it.projectId)}>{it.name}</button>
                <span className="small muted grow ellipsis" title={it.reason}>
                  {it.status === 'failed' ? `${OUTCOME[it.outcome ?? ''] ?? ''}${it.reason ? `: ${it.reason}` : ''}` : ''}
                </span>
                <span className="small muted">{it.endedAt ? ago(it.endedAt) : ''}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
