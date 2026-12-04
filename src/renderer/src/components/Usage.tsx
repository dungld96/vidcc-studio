import { useEffect, useState } from 'react'
import type { PlanLimits, UsageEstimate, UsageTotals } from '@shared/types'
import { ago, api, fmtDuration, fmtTokens, fmtWhen, WINDOW_LABEL } from '../lib'

/** The Claude plan's usage windows and the per-video estimate, kept current from pushes. */
export function useUsageOverview() {
  const [o, setO] = useState<{ limits: PlanLimits | null; estimate: UsageEstimate | null }>({ limits: null, estimate: null })
  useEffect(() => {
    const load = () => api.usage().then(setO).catch(() => undefined)
    load()
    return api.onPush((ev) => {
      if (ev.kind === 'limits') setO((x) => ({ ...x, limits: ev.limits }))
      else if (ev.kind === 'projects-changed') load()
    })
  }, [])
  return o
}

/** "Giới hạn 5 giờ: đã dùng 53% · đặt lại 14:30 · Giới hạn tuần: 35% …" */
export function PlanLimitsLine({ limits }: { limits: PlanLimits | null }) {
  if (!limits?.windows.length) return null
  const old = Date.now() - limits.at > 6 * 3600_000
  return (
    <div className="small muted usage-line" title="Theo lần cuối Claude Code báo về; cả tài khoản, không riêng dự án nào">
      <strong>Hạn mức gói Claude:</strong>
      {limits.windows.map((w) => {
        const pct = Math.round(w.utilization * 100)
        const hot = w.status === 'rejected' || pct >= 80
        return (
          <span key={w.type} className={hot ? 'warn-text' : ''}>
            {WINDOW_LABEL[w.type] ?? w.type} đã dùng {pct}%{w.resetsAt && w.resetsAt > Date.now() ? ` · đặt lại ${fmtWhen(w.resetsAt)}` : ''}
          </span>
        )
      })}
      <span>({old ? 'số liệu cũ, ' : ''}cập nhật {ago(limits.at)})</span>
    </div>
  )
}

function per(e: UsageEstimate, minutes: number) {
  const p = e.perMinute
  return `~${Math.round(p.turns * minutes)} lượt agent · ~${Math.round(p.apiCalls * minutes)} lần gọi model · ~${fmtTokens(p.tokens * minutes)} token · ~${fmtDuration(p.durationMs * minutes)} agent làm việc`
}

/** Home: what one video usually takes, from the delivered ones. */
export function EstimateLine({ estimate }: { estimate: UsageEstimate | null }) {
  if (!estimate) {
    return <div className="small muted usage-line">Ước tính một video sẽ có sau khi bàn giao xong video đầu tiên (tính từ số lượt, token và thời gian agent đã dùng).</div>
  }
  const avg = Math.max(1, Math.round(estimate.minutes / estimate.projects))
  return (
    <div className="small muted usage-line" title="Trung bình theo phút video của các dự án đã bàn giao">
      <strong>Một video {avg} phút thường tốn:</strong> <span>{per(estimate, avg)}</span>
      <span>(từ {estimate.projects} video đã bàn giao)</span>
    </div>
  )
}

/** A project: what its agent has used so far, and what the whole video should take. */
export function ProjectUsage({ usage, videoMinutes, estimate, delivered }: { usage: UsageTotals | null; videoMinutes: number | null; estimate: UsageEstimate | null; delivered: boolean }) {
  const project = estimate && videoMinutes && !delivered
  if (!usage?.turns && !project) return null
  const tokens = usage ? usage.tokens.input + usage.tokens.output + usage.tokens.cacheRead + usage.tokens.cacheWrite : 0
  return (
    <div className="small muted usage-line">
      {usage?.turns ? (
        <span title={`Token: vào ${fmtTokens(usage.tokens.input)}, ra ${fmtTokens(usage.tokens.output)}, đọc cache ${fmtTokens(usage.tokens.cacheRead)}, ghi cache ${fmtTokens(usage.tokens.cacheWrite)}. Chi phí chỉ để so sánh: gói Pro/Max không tính tiền theo token.`}>
          <strong>Agent đã dùng:</strong> {usage.turns} lượt · {usage.apiCalls} lần gọi model · {fmtTokens(tokens)} token · làm việc {fmtDuration(usage.durationMs)}
          {usage.costUsd > 0 ? ` · ~$${usage.costUsd.toFixed(2)} nếu tính theo giá API` : ''}
          {usage.limitWaits ? ` · chờ hạn mức ${usage.limitWaits} lần (${fmtDuration(usage.limitWaitMs)})` : ''}
        </span>
      ) : null}
      {project ? <span><strong>Dự kiến cả video (~{Math.round(videoMinutes)} phút):</strong> {per(estimate!, videoMinutes!)}</span> : null}
    </div>
  )
}
