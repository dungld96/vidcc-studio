import { useEffect, useState } from 'react'
import type { ProjectSummary } from '@shared/types'
import { STAGES } from '@shared/types'
import { ago, api } from '../lib'
import { StageBar } from '../components/StageBoard'

export default function Home(props: { open: (id: string) => void; onNew: () => void; needsSetup: boolean; onSetup: () => void }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null)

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
      <div className="page-head">
        <h1>Dự án</h1>
        <button className="primary" onClick={props.onNew}>+ Dự án mới</button>
      </div>
      {projects && projects.length === 0 && (
        <div className="empty">
          <p>Chưa có dự án nào.</p>
          <p className="muted">Tạo dự án từ một thư mục có kịch bản, audio thuyết minh và phụ đề (.srt), hoặc từ link thư mục Google Drive.</p>
          <button className="primary" onClick={props.onNew}>Tạo dự án đầu tiên</button>
        </div>
      )}
      <div className="cards">
        {projects?.map((p) => {
          const running = STAGES.find((s) => p.state.stages[s]?.status === 'running' || p.state.stages[s]?.status === 'waiting')
          return (
            <button key={p.id} className="card project-card" onClick={() => props.open(p.id)}>
              <div className="row">
                <strong className="grow ellipsis">{p.name}</strong>
                <span className={`pill agent-${p.agent}`}>{agentLabel(p.agent)}</span>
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
    </div>
  )
}

export function agentLabel(s: string): string {
  return { stopped: 'Agent nghỉ', starting: 'Đang khởi động', working: 'Agent đang làm', idle: 'Agent chờ', error: 'Lỗi' }[s] || s
}
