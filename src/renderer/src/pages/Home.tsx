import { useEffect, useState } from 'react'
import type { ChannelSummary, ProjectSummary } from '@shared/types'
import { autoRunning } from '@shared/types'
import { STAGES } from '@shared/types'
import { ago, api, errMsg, fmtWhen } from '../lib'
import { StageBar } from '../components/StageBoard'
import { EstimateLine, PlanLimitsLine, useUsageOverview } from '../components/Usage'
import QueuePanel, { useQueue } from '../components/QueuePanel'

export default function Home(props: {
  channel: ChannelSummary | null; channels: ChannelSummary[]
  open: (id: string) => void; onNew: () => void; onQueueAdd: () => void; onNewChannel: () => void; notice?: string[]; needsSetup: boolean; onSetup: () => void
}) {
  const [all, setProjects] = useState<ProjectSummary[] | null>(null)
  const [err, setErr] = useState('')
  const ch = props.channel
  // the channel's projects (3.5); those outside any channel are listed apart, to be moved into one
  const projects = all ? all.filter((p) => p.channelId === ch?.id) : null
  const loose = all ? all.filter((p) => !p.channelId) : []
  const [notice, setNotice] = useState(props.notice ?? [])
  const queue = useQueue()
  const queued = new Map((queue?.items ?? []).filter((i) => i.status === 'waiting').map((i, n) => [i.projectId, n + 1]))
  const overview = useUsageOverview()

  useEffect(() => {
    const load = () => api.projects.list().then(setProjects)
    load()
    const off = api.onPush((ev) => {
      if (ev.kind === 'projects-changed' || ev.kind === 'agent-status' || ev.kind === 'project-changed') load()
    })
    return off
  }, [])

  return (
    <div className="page">
      {props.needsSetup && (
        <div className="banner warn">
          Máy chưa đủ công cụ để chạy (Claude Code, Python, Git Bash…). <button onClick={props.onSetup}>Mở Cài đặt</button>
        </div>
      )}
      {!ch && (
        <div className="empty">
          <p>Chưa có kênh nào.</p>
          <p className="muted">Mỗi kênh có tên, ngôn ngữ và intro/outro riêng; dự án nằm trong kênh của nó.</p>
          <button className="primary" onClick={props.onNewChannel}>Tạo kênh đầu tiên</button>
        </div>
      )}
      {ch && (
        <div className="page-head">
          <h1>Dự án · {ch.name}</h1>
          <button className="primary" disabled={ch.status === 'draft'} onClick={props.onNew}>+ Dự án mới</button>
        </div>
      )}
      {ch?.status === 'draft' && (
        <div className="banner warn">Kênh “{ch.name}” còn là bản nháp. Mở <b>⚙ Kênh</b> để trò chuyện với trợ lý, duyệt cấu hình và kích hoạt kênh; sau đó mới tạo được dự án.</div>
      )}
      <PlanLimitsLine limits={overview.limits} />
      {projects && projects.length > 0 && <EstimateLine estimate={overview.estimate} />}
      {notice.length > 0 && (
        <div className="banner error" onClick={() => setNotice([])} style={{ whiteSpace: 'pre-line' }}>
          Không thêm được vào hàng đợi:{'\n'}{notice.map((n) => `• ${n}`).join('\n')}
        </div>
      )}
      {all && ch && <QueuePanel projects={all} channels={props.channels} channel={ch} open={props.open} onAdd={props.onQueueAdd} />}
      {ch && projects && projects.length === 0 && (
        <div className="empty">
          <p>Kênh này chưa có dự án nào.</p>
          <p className="muted">Tạo dự án từ một thư mục có kịch bản, audio thuyết minh và phụ đề (.srt), hoặc từ link thư mục Google Drive.</p>
          <button className="primary" onClick={props.onNew}>Tạo dự án đầu tiên</button>
        </div>
      )}
      <div className="cards">
        {projects?.map((p) => {
          const running = STAGES.find((s) => ['running', 'waiting', 'interrupted'].includes(p.state.stages[s]?.status ?? ''))
          return (
            <button key={p.id} className="card project-card" onClick={() => props.open(p.id)}>
              <div className="row">
                <strong className="grow ellipsis">{p.name}</strong>
                {autoRunning(p) && <span className="pill auto">Tự động</span>}
                {queued.has(p.id) && <span className="pill">Hàng đợi #{queued.get(p.id)}</span>}
                {p.mode === 'auto' && p.autoRun?.outcome === 'blocked' && <span className="pill waiting">Tự động: chưa chạy được</span>}
                <span className={`pill agent-${p.agent}`}>{agentLabel(p.agent)}{p.agent === 'limited' && p.limitWait ? ` · ${fmtWhen(p.limitWait.until)}` : ''}</span>
              </div>
              <StageBar state={p.state} />
              <div className="row small muted">
                <span className="grow">{running ? p.state.stages[running]?.message || '' : p.hasOutput ? 'Đã có video hoàn chỉnh' : ''}</span>
                {p.openApprovals > 0 && <span className="pill waiting">{p.openApprovals} cần duyệt</span>}
                <span>{ago(p.createdAt)}</span>
              </div>
            </button>
          )
        })}
      </div>
      {loose.length > 0 && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>Dự án chưa thuộc kênh</h2>
          <p className="small muted">Các dự án này nằm thẳng trong thư mục dự án (từ trước khi có kênh, hoặc lần chuyển tự động không làm được vì có file đang mở). Chuyển vào một kênh để dùng intro/outro và cài đặt của kênh; thư mục dự án được di chuyển vào thư mục kênh, agent làm tiếp từ các file của dự án.</p>
          {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
          {loose.map((p) => (
            <div key={p.id} className="row queue-row">
              <button className="link grow ellipsis" onClick={() => props.open(p.id)}>{p.name}</button>
              <select defaultValue="" disabled={!props.channels.length} onChange={(e) => {
                const cid = e.target.value
                e.target.value = ''
                if (cid) api.project.moveToChannel(p.id, cid).catch((x) => setErr(errMsg(x)))
              }}>
                <option value="">Chuyển vào kênh…</option>
                {props.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

export function agentLabel(s: string): string {
  return { stopped: 'Agent nghỉ', starting: 'Đang khởi động', working: 'Agent đang làm', idle: 'Agent chờ', error: 'Lỗi', limited: 'Chờ hạn mức' }[s] || s
}
