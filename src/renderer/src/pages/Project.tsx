import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentStatus, FeedEvent, JobInfo, ProjectSnapshot, ShotEdit } from '@shared/types'
import { autoRunning } from '@shared/types'
import { agentRendering, api, errMsg, fmtBytes } from '../lib'
import Activity from '../components/Activity'
import AutoBanner from '../components/AutoBanner'
import Approvals from '../components/Approvals'
import Assets from '../components/Assets'
import AudioPanel from '../components/AudioPanel'
import Delivery from '../components/Delivery'
import Preview from '../components/Preview'
import Shots from '../components/Shots'
import StageBoard from '../components/StageBoard'
import ChangeSource from '../components/ChangeSource'
import { agentLabel } from './Home'
import { useChannels } from '../channels'
import { languageName } from '@shared/types'

type Tab = 'activity' | 'approvals' | 'assets' | 'shots' | 'audio' | 'preview' | 'delivery' | 'inputs'

export default function ProjectView({ id }: { id: string }) {
  const [snap, setSnap] = useState<ProjectSnapshot | null>(null)
  const channels = useChannels()
  const [chanErr, setChanErr] = useState('')
  const [feed, setFeed] = useState<FeedEvent[]>([])
  const [status, setStatus] = useState<AgentStatus>('stopped')
  const [jobs, setJobs] = useState<JobInfo[]>([])
  const [tab, setTab] = useState<Tab>('activity')
  // Unsaved shot edits live here, not in the Shots tab, so switching tabs keeps them.
  const [changingSource, setChangingSource] = useState(false)
  const [shotEdits, setShotEdits] = useState<Record<string, ShotEdit>>({})
  const refreshTimer = useRef<NodeJS.Timeout | null>(null)

  const refresh = useCallback(() => {
    api.project.snapshot(id).then((s) => { setSnap(s); setStatus(s.summary.agent); setJobs(s.jobs) })
  }, [id])

  useEffect(() => {
    setShotEdits({})
    refresh()
    api.project.history(id).then(setFeed)
    const off = api.onPush((ev) => {
      if (!('projectId' in ev) || ev.projectId !== id) return
      if (ev.kind === 'feed') setFeed((f) => [...f.slice(-2500), ev.event])
      else if (ev.kind === 'agent-status') { setStatus(ev.status); refresh() }   // the limit wait and usage live in the summary
      else if (ev.kind === 'job') {
        setJobs((js) => [ev.job, ...js.filter((j) => j.id !== ev.job.id)].slice(0, 30))
        if (ev.job.status !== 'running') refresh()
      } else if (ev.kind === 'project-changed') {
        if (refreshTimer.current) clearTimeout(refreshTimer.current)
        refreshTimer.current = setTimeout(refresh, 250)
      }
    })
    return off
  }, [id, refresh])

  const usage = useMemo(() => {
    const m = new Map<string, number>()
    snap?.plan?.shots.forEach((s) => { if (s.asset) m.set(s.asset, (m.get(s.asset) || 0) + 1) })
    return m
  }, [snap?.plan])

  if (!snap) return <div className="page muted">Đang mở dự án…</div>
  const open = snap.approvals.filter((a) => a.status === 'open').length
  const runningJobs = jobs.filter((j) => j.status === 'running')
  const locked = autoRunning(snap.summary)   // 0.5: watch only; the main process refuses edits too
  // The agent's own render / assemble shows here too, with its stage progress; it is stopped
  // from the Activity tab (so the agent knows), never by the job bar's Cancel.
  const agentRun = agentRendering(snap.locks)
  const agentStage = agentRun ? (['render', 'deliver'] as const).map((k) => snap.summary.state.stages[k]).find((st) => st?.status === 'running') : undefined
  const pending = snap.assets.filter((a) => a.status === 'pending').length
  // inputs: copied / downloaded by a background job; it may fail, be cancelled, or be cut short by a quit
  const importing = runningJobs.some((j) => j.kind === 'setup' || j.kind === 'download')
  const imp = snap.summary.import
  const importProblem = importing || !imp || imp.status === 'done' ? null
    : imp.status === 'running' ? 'Lần nhập đầu vào trước bị gián đoạn (app đã đóng giữa chừng).'
    : imp.status === 'cancelled' ? 'Bạn đã huỷ việc nhập đầu vào; có thể chưa đủ file.'
    : `Nhập đầu vào thất bại: ${imp.message ?? ''}`

  const tabs: [Tab, string][] = [
    ['activity', 'Hoạt động'],
    ['approvals', `Duyệt${open ? ` (${open})` : ''}`],
    ['assets', `Tư liệu (${snap.assets.length}${pending ? `, ${pending} chờ` : ''})`],
    ['shots', `Cảnh${snap.plan ? ` (${snap.plan.shots.length})` : ''}${Object.keys(shotEdits).length ? ' •' : ''}`],
    ['audio', 'Âm thanh'],
    ['preview', 'Xem trước'],
    ['delivery', 'Bàn giao'],
    ['inputs', importProblem ? 'Đầu vào ⚠' : 'Đầu vào']
  ]

  // 3.5: the project's copy of its channel, and whether the channel changed since
  function channelLine() {
    const s = snap!.summary
    const ch = channels?.find((c) => c.id === s.channelId)
    if (!s.channelId) return <div className="small warn-text">Chưa thuộc kênh nào: chuyển vào một kênh ở trang Dự án.</div>
    if (!ch) return null
    const copy = s.channel
    const behind = !copy || copy.id !== ch.id || copy.rev !== ch.rev
    return (
      <div className="small row">
        <span className="muted">Kênh: {copy?.name ?? ch.name} · {languageName(copy?.language ?? ch.language)}</span>
        {behind && (
          <button className="ghost small" disabled={autoRunning(s)} title={`Kênh đã đổi (${ch.name} · ${languageName(ch.language)}). Dự án giữ thông tin cũ tới khi bạn cập nhật.`}
            onClick={() => { setChanErr(''); api.project.refreshChannel(id).catch((e) => setChanErr(errMsg(e))) }}>
            ⟳ Cập nhật theo kênh
          </button>
        )}
        {chanErr && <span className="bad">{chanErr}</span>}
      </div>
    )
  }

  return (
    <div className="project">
      <div className="project-head">
        <div className="grow">
          <h1 className="ellipsis">{snap.summary.name}</h1>
          <div className="small muted ellipsis">{snap.summary.dir}</div>
          {channelLine()}
        </div>
        {snap.summary.agentKind === 'codex' && <span className="pill" title="Dự án này dùng Codex làm agent (thử nghiệm). Agent của dự án cố định từ khi bắt đầu.">Codex</span>}
        <span className={`pill agent-${status}`}>{agentLabel(status)}</span>
        <button className="ghost" onClick={() => api.openPath(id, '.')}>Mở thư mục</button>
      </div>
      <StageBoard state={snap.summary.state} />
      <AutoBanner summary={snap.summary} />
      {agentRun && (
        <div className="jobs">
          <div className="job">
            <span className="spin" /> <strong>Agent đang render / ghép video</strong>
            <span className="small muted ellipsis grow">{agentStage?.message ?? ''}</span>
            {agentStage?.progress != null && <div className="bar small"><i style={{ width: `${Math.round(agentStage.progress * 100)}%` }} /></div>}
          </div>
          <span className="small muted">Dừng ở tab Hoạt động</span>
        </div>
      )}
      {runningJobs.length > 0 && (
        <div className="jobs">
          {runningJobs.map((j) => (
            <div key={j.id} className="job">
              <span className="spin" /> <strong>{j.label}</strong> <span className="small muted ellipsis grow">{j.message}</span>
              {j.progress != null && <div className="bar small"><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>}
            </div>
          ))}
          <button className="ghost small" onClick={() => api.cancelTools(id)}>Huỷ</button>
        </div>
      )}
      {jobs.filter((j) => j.status === 'failed').slice(0, 1).map((j) => (
        <div key={j.id} className="banner error small"><strong>{j.label} thất bại.</strong> <pre className="inline">{j.message}</pre>
          {j.log && <button className="ghost small" onClick={(e) => { e.stopPropagation(); api.openPath(id, j.log!) }}>Xem log đầy đủ</button>}</div>
      ))}
      <div className="tabs">
        {tabs.map(([k, label]) => (
          <button key={k} className={`${tab === k ? 'on' : ''} ${k === 'approvals' && open ? 'attn' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      <div className="tab-body">
        {tab === 'activity' && <Activity id={id} feed={feed} status={status} notesDelivered={snap.notesDelivered} summary={snap.summary} />}
        {tab === 'preview' && <Preview snap={snap} />}
        <fieldset className="readonly" disabled={locked}>
          {tab === 'approvals' && <Approvals id={id} items={snap.approvals} goAssets={() => setTab('assets')} />}
          {tab === 'assets' && <Assets id={id} assets={snap.assets} usage={usage} jobs={jobs} locks={snap.locks} />}
          {tab === 'shots' && <Shots id={id} plan={snap.plan} assets={snap.assets} jobs={jobs} segments={snap.segments}
            locks={snap.locks} edits={shotEdits} setEdits={setShotEdits} qa={snap.qa} />}
          {tab === 'audio' && <AudioPanel snap={snap} jobs={jobs} />}
          {tab === 'delivery' && <Delivery snap={{ ...snap, jobs }} />}
          {tab === 'inputs' && (
            <div className="page-inner">
              <div className="row"><h3 className="grow">Đầu vào</h3>
                <button disabled={importing} onClick={async () => { const f = await api.pickFiles(); if (f.length) api.project.addInputs(id, f).catch(() => undefined) }}>+ Thêm file</button>
                <button className="ghost" disabled={importing} title={snap.summary.source.kind === 'local' ? `Chép lại từ ${snap.summary.source.path}; file đã đủ được giữ` : 'Tải lại từ thư mục Google Drive; file đã đủ được giữ'}
                  onClick={() => api.project.reimport(id).catch(() => undefined)}>Nhập lại từ nguồn</button>
                <button className="ghost" disabled={importing} onClick={() => setChangingSource(true)}>Đổi nguồn…</button>
                <button className="ghost" onClick={() => api.openPath(id, 'input')}>Mở thư mục</button></div>
              <p className="small muted">Nguồn: {snap.summary.source.kind === 'local' ? snap.summary.source.path : snap.summary.source.url}</p>
              {importProblem && (
                <div className="banner warn small">
                  {importProblem} <button className="small" onClick={() => api.project.reimport(id).catch(() => undefined)}>Nhập lại từ nguồn</button>
                  {' '}<button className="small" onClick={() => setChangingSource(true)}>Đổi nguồn…</button>
                </div>
              )}
              {changingSource && !locked && <ChangeSource id={id} current={snap.summary.source} channelId={snap.summary.channelId} close={() => setChangingSource(false)} />}
              {snap.inputs.map((f) => <div key={f.name} className="file"><span className="grow">{f.name}</span><span className="muted small">{fmtBytes(f.size)}</span></div>)}
              <h3>Yêu cầu ban đầu</h3>
              <pre className="desc">{snap.summary.brief || '(trống)'}</pre>
            </div>
          )}
        </fieldset>
      </div>
    </div>
  )
}
