import { useState } from 'react'
import type { ProjectSummary } from '@shared/types'
import { autoRunning } from '@shared/types'
import { api, errMsg, fmtDuration, fmtWhen } from '../lib'
import ConfirmModal, { type ConfirmState } from './ConfirmModal'

const OUTCOME: Record<string, string> = {
  delivered: 'Chế độ tự động đã xong: video sẵn sàng (xem tab Bàn giao).',
  failed: 'Chế độ tự động đã dừng vì agent không làm tiếp được.',
  stalled: 'Chế độ tự động đã dừng vì agent không có tiến triển.',
  handed_over: 'Bạn đã chuyển dự án từ chế độ tự động sang có duyệt.'
}

/** The project's autonomous run (0.5): running (watch only, hand over), blocked (retry), or how it ended. */
export default function AutoBanner({ summary }: { summary: ProjectSummary }) {
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [err, setErr] = useState('')
  const run = summary.autoRun
  if (!run) return null
  const act = (f: () => Promise<void>) => f().catch((e) => setErr(errMsg(e)))

  if (autoRunning(summary)) {
    return (
      <div className="banner auto">
        <div className="row">
          <span className="pill auto">Tự động</span>
          <span className="grow small">Agent tự làm từ đầu tới khi bàn giao; bạn chỉ xem được. Bắt đầu {fmtWhen(run.startedAt)} · đã chạy {fmtDuration(Date.now() - run.startedAt)}{run.nudges ? ` · app đã nhắc agent làm tiếp ${run.nudges} lần` : ''}.</span>
          <button onClick={() => setConfirm({
            title: 'Dừng chế độ tự động?',
            body: <p>Agent dừng ngay (lượt đang chạy bị ngắt) và dự án chuyển sang <b>chế độ có duyệt</b>: bạn nhắn, duyệt và sửa như bình thường. Không quay lại chế độ tự động cho lần chạy này được.</p>,
            confirm: 'Dừng & chuyển sang thủ công', cancel: 'Để agent làm tiếp',
            onConfirm: () => act(() => api.auto.handover(summary.id))
          })}>Dừng & chuyển sang thủ công</button>
        </div>
        {err && <div className="small bad">{err}</div>}
        <ConfirmModal state={confirm} close={() => setConfirm(null)} />
      </div>
    )
  }
  if (summary.mode === 'auto' && run.outcome === 'blocked') {
    return (
      <div className="banner warn">
        <div><b>Chưa chạy được chế độ tự động.</b> {run.reason}</div>
        <div className="row" style={{ marginTop: 6 }}>
          <button className="primary" onClick={() => act(() => api.auto.start(summary.id))}>Thử lại</button>
          <button className="ghost" onClick={() => act(() => api.auto.toGuided(summary.id))}>Chuyển sang chế độ có duyệt</button>
        </div>
        {err && <div className="small bad">{err}</div>}
      </div>
    )
  }
  if (!run.outcome || !OUTCOME[run.outcome]) return null
  return (
    <div className={`banner small ${run.outcome === 'delivered' ? 'ok-banner' : run.outcome === 'handed_over' ? '' : 'warn'}`}>
      {OUTCOME[run.outcome]}{run.reason && run.outcome !== 'handed_over' ? ` ${run.reason}.` : ''}
      {run.endedAt ? <span className="muted"> · {fmtWhen(run.endedAt)}, sau {fmtDuration(run.endedAt - run.startedAt)}</span> : null}
      {run.outcome === 'delivered' ? <span className="muted"> · Các quyết định agent tự đưa ra nằm trong output/report.md và tab Duyệt.</span> : null}
    </div>
  )
}
