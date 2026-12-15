import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentStatus, FeedEvent, ProjectSummary } from '@shared/types'
import { autoRunning } from '@shared/types'
import { api, errMsg, fmtWhen } from '../lib'
import { PlanLimitsLine, ProjectUsage, useUsageOverview } from './Usage'
import { ErrorBundleButton } from './ErrorBundle'

const TOOL_ICON: Record<string, string> = { Bash: '⌘', Read: '👁', Write: '✎', Edit: '✎', WebFetch: '🌐', WebSearch: '🔎', TodoWrite: '☑', Glob: '⌕', Grep: '⌕' }

export default function Activity(props: { id: string; feed: FeedEvent[]; status: AgentStatus; notesDelivered: number; summary: ProjectSummary }) {
  const overview = useUsageOverview()
  const wait = props.summary.limitWait
  const auto = autoRunning(props.summary)
  const blocked = !auto && props.summary.mode === 'auto'   // waiting for "Thử lại" / guided mode (banner)
  const [text, setText] = useState('')
  const [showTools, setShowTools] = useState(true)
  const [err, setErr] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [stick, setStick] = useState(true)

  useEffect(() => { if (stick) end.current?.scrollIntoView({ block: 'end' }) }, [props.feed.length, stick])

  // pair tool results with their calls
  const results = useMemo(() => {
    const m = new Map<string, FeedEvent>()
    for (const e of props.feed) if (e.type === 'tool_result' && e.toolId) m.set(e.toolId, e)
    return m
  }, [props.feed])

  const send = async () => {
    const t = text.trim()
    if (!t) return
    setText('')
    try { await api.agent.send(props.id, t) } catch (e) { setErr(errMsg(e)) }
  }
  const working = props.status === 'working' || props.status === 'starting'

  return (
    <div className="activity">
      <div className="toolbar">
        <span className={`dot agent-${props.status}`} />
        <span className="small">{props.status === 'limited'
          ? (wait ? `Hết hạn mức ${props.summary.agentKind === 'codex' ? 'gói ChatGPT' : 'gói Claude'}: agent tự làm tiếp lúc ${fmtWhen(wait.until)}` : 'Đang chờ hạn mức: Claude Code tự thử lại')
          : working ? 'Agent đang làm việc…' : props.status === 'idle' ? 'Agent đang chờ bạn' : props.status === 'error' ? 'Agent gặp lỗi' : 'Agent chưa chạy'}</span>
        <div className="grow" />
        <label className="check small"><input type="checkbox" checked={showTools} onChange={(e) => setShowTools(e.target.checked)} /> Hiện thao tác công cụ</label>
        {auto || blocked
          ? <span className="small muted">{auto ? 'Chế độ tự động: chỉ xem' : 'Chọn “Thử lại” hoặc chuyển sang chế độ có duyệt ở trên'}</span>
          : props.status === 'limited' && wait
          ? <>
              <button title="Hạn mức đã đặt lại sớm hơn (hoặc bạn đã đổi gói): làm tiếp ngay" onClick={() => api.agent.resumeNow(props.id)}>▶ Tiếp tục ngay</button>
              <button className="ghost" onClick={() => api.agent.stop(props.id)}>Tắt agent</button>
            </>
          : props.status === 'stopped' || props.status === 'error'
          ? <button onClick={() => api.agent.start(props.id)}>▶ Chạy / tiếp tục</button>
          : <>
              <button disabled={!working} onClick={() => api.agent.interrupt(props.id)}>⏸ Dừng lượt này</button>
              <button className="ghost" onClick={() => api.agent.stop(props.id)}>Tắt agent</button>
            </>}
        <ErrorBundleButton projectId={props.id} />
      </div>
      <div className="usage-box">
        <ProjectUsage usage={props.summary.usage} videoMinutes={props.summary.videoMinutes} estimate={overview.estimate}
          delivered={props.summary.state.stages.deliver?.status === 'done'} />
        <PlanLimitsLine limits={overview.limits} />
      </div>
      <div className="feed" ref={box} onScroll={(e) => {
        const el = e.currentTarget
        setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80)
      }}>
        {props.feed.length === 0 && <p className="muted center">Chưa có hoạt động. Bấm “Chạy” để agent bắt đầu.</p>}
        {props.feed.map((e, i) => {
          if (e.type === 'tool_result') return null
          if (e.type === 'tool_use') {
            if (!showTools) return null
            const r = e.toolId ? results.get(e.toolId) : undefined
            return (
              <details key={i} className={`ev tool ${r?.isError ? 'err' : ''}`}>
                <summary>
                  <span className="ico">{TOOL_ICON[e.tool || ''] || '•'}</span>
                  <span className="tname">{e.tool}</span>
                  <span className="ellipsis tdesc">{e.text.split('\n')[0]}</span>
                  {!r && <span className="spin" />}
                </summary>
                <pre>{e.text}</pre>
                {r && <pre className="result">{r.text || '(không có output)'}</pre>}
              </details>
            )
          }
          if (e.type === 'app' && typeof e.data?.note === 'number') {
            const got = (e.data.note as number) < props.notesDelivered
            return (
              <div key={i} className="ev note small muted" title="Agent nhận ghi chú này ở bước kế tiếp của nó (không tốn thêm lượt, không ngắt agent)">
                📝 {e.text} · <span className={got ? 'ok' : 'warn-text'}>{got ? 'đã giao' : 'chờ agent'}</span>
              </div>
            )
          }
          return (
            <div key={i} className={`ev ${e.type} ${e.isError ? 'err' : ''}`}>
              {e.type === 'user' && <div className="who">Bạn</div>}
              {e.type === 'assistant' && <div className="who">Agent</div>}
              <div className="body">{e.text}</div>
              <div className="ts">{new Date(e.t).toLocaleTimeString('vi-VN')}</div>
            </div>
          )
        })}
        <div ref={end} />
      </div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      {!auto && !blocked && <div className="composer">
        <textarea rows={2} value={text} placeholder="Nhắn cho agent: chỉnh hướng, yêu cầu sửa, hỏi tiến độ… (Ctrl+Enter để gửi)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } }} />
        <button className="primary" onClick={send} disabled={!text.trim()}>Gửi</button>
      </div>}
    </div>
  )
}
