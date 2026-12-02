import type { ProjectState } from '@shared/types'
import { STAGES } from '@shared/types'
import { STAGE_LABEL, STATUS_LABEL } from '../lib'

export function StageBar({ state }: { state: ProjectState }) {
  return (
    <div className="stagebar">
      {STAGES.map((s) => {
        const st = state.stages[s]
        return <span key={s} title={`${STAGE_LABEL[s]}: ${st ? STATUS_LABEL[st.status] : 'Chưa làm'}`} className={`seg-${st?.status ?? 'pending'}`} />
      })}
    </div>
  )
}

export default function StageBoard({ state }: { state: ProjectState }) {
  return (
    <div className="stageboard">
      {STAGES.map((s, i) => {
        const st = state.stages[s]
        const status = st?.status ?? 'pending'
        const pct = st?.progress != null ? Math.round(st.progress * 100) : null
        return (
          <div key={s} className={`stage st-${status}`} title={st?.message || ''}>
            <div className="stage-head">
              <span className="num">{i + 1}</span>
              <span className="name">{STAGE_LABEL[s]}</span>
            </div>
            <div className="stage-status">{STATUS_LABEL[status]}{status === 'running' && pct != null ? ` · ${pct}%` : ''}</div>
            {status === 'running' && pct != null && <div className="bar"><i style={{ width: `${pct}%` }} /></div>}
            {st?.message && <div className="stage-msg">{st.message}</div>}
          </div>
        )
      })}
    </div>
  )
}
