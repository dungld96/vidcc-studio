import { useRef, useState } from 'react'
import type { Plan, ProjectSnapshot } from '@shared/types'
import { api, fileUrl, fmtTime, segmentSummary } from '../lib'

export default function Preview({ snap }: { snap: ProjectSnapshot }) {
  const id = snap.summary.id
  const final = snap.outputs.find((o) => o.name === 'final.mp4')
  const segs = snap.segments.filter((s) => s.rendered)
  const [src, setSrc] = useState<string>(final ? 'output/final.mp4' : segs[0] ? `work/segments/seg_${String(segs[0].n).padStart(3, '0')}.mp4` : '')
  const video = useRef<HTMLVideoElement>(null)
  const bust = final?.mtime
  const plan: Plan | null = snap.plan
  const sum = segmentSummary(snap)

  const jump = (t: number) => {
    if (src !== 'output/final.mp4') setSrc('output/final.mp4')
    setTimeout(() => { if (video.current) { video.current.currentTime = t; video.current.play() } }, 150)
  }

  return (
    <div className="preview">
      <div className="player">
        {sum.todo > 0 && (
          <div className="banner warn small">
            {sum.stale > 0 && `${sum.stale} đoạn đã render theo nội dung cũ`}{sum.stale > 0 && sum.missing > 0 && ', '}
            {sum.missing > 0 && `${sum.missing} đoạn chưa render`}
            {final ? ': bản hoàn chỉnh đang xem chưa có các thay đổi mới nhất.' : '.'} Bấm ghép lại ở tab Bàn giao: các đoạn này được render lại trước.
          </div>
        )}
        {src ? <video ref={video} key={src} src={fileUrl(id, src, src.startsWith('output') ? bust : undefined)} controls /> : <div className="empty">Chưa có video. Sau khi render, các đoạn và bản hoàn chỉnh sẽ hiện ở đây.</div>}
        <div className="row small">
          <span className="muted grow">{src}</span>
          {src && <button className="ghost small" onClick={() => api.showItem(id, src)}>Mở trong thư mục</button>}
        </div>
      </div>
      <div className="side">
        {final && <button className={src === 'output/final.mp4' ? 'on' : ''} onClick={() => setSrc('output/final.mp4')}>▶ Bản hoàn chỉnh</button>}
        {plan && plan.chapters.length > 0 && final && (
          <>
            <h4>Chương</h4>
            {plan.chapters.map((c) => <button key={c.s} className="ghost chapter-link" onClick={() => jump(c.s)}>{fmtTime(c.s)} {c.num} {c.title}</button>)}
          </>
        )}
        <h4>Đoạn đã render ({segs.length}/{snap.segments.length})</h4>
        <div className="seglist">
          {snap.segments.map((s) => (
            <button key={s.n} disabled={!s.rendered}
              className={`${src.endsWith(`seg_${String(s.n).padStart(3, '0')}.mp4`) ? 'on' : ''} ${s.state === 'stale' ? 'stale' : ''}`}
              title={s.state === 'stale' ? 'Render theo nội dung cũ' : s.state === 'missing' ? 'Chưa render' : undefined}
              onClick={() => setSrc(`work/segments/seg_${String(s.n).padStart(3, '0')}.mp4`)}>
              {s.n} · {s.a != null ? fmtTime(s.a) : '—'}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
