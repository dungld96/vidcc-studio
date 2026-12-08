import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'
import { api } from '../lib'

/** Live self-update state (0.4), from the main process's 'update' pushes. */
export function useUpdate(): UpdateState | null {
  const [u, setU] = useState<UpdateState | null>(null)
  useEffect(() => {
    api.update.state().then(setU)
    return api.onPush((ev) => { if (ev.kind === 'update') setU(ev.update) })
  }, [])
  return u
}

const when = (t?: number) => (t ? new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '')

function line(u: UpdateState): string {
  switch (u.status) {
    case 'off': return u.reason ?? 'Không tự cập nhật.'
    case 'idle': return 'Sẽ kiểm tra cập nhật sau ít giây.'
    case 'checking': return 'Đang kiểm tra…'
    case 'latest': return `Đang dùng bản mới nhất (kiểm tra lúc ${when(u.checkedAt)}).`
    case 'downloading': return `Đang tải bản ${u.version ?? ''}… ${Math.round((u.progress ?? 0) * 100)}%`
    case 'ready': return `Bản ${u.version} đã tải xong. Sẽ được cài khi thoát app, hoặc khởi động lại ngay để cập nhật.`
    case 'error': return `Không cập nhật được: ${u.error ?? ''}`
  }
}

/** Settings → "Cập nhật". */
export function UpdateCard() {
  const u = useUpdate()
  if (!u) return null
  return (
    <section className="card">
      <div className="row">
        <h2 className="grow">Cập nhật</h2>
        <span className="small muted">Phiên bản {u.current}</span>
        {u.status === 'ready'
          ? <button className="primary" onClick={() => api.update.install()}>Khởi động lại để cập nhật</button>
          : <button disabled={u.status === 'off' || u.status === 'checking' || u.status === 'downloading'} onClick={() => api.update.check()}>Kiểm tra cập nhật</button>}
      </div>
      <p className={`small ${u.status === 'error' ? 'warn-text' : 'muted'}`}>{line(u)}</p>
      {u.status !== 'off' && <p className="small muted">App tự tải bản mới khi có, không làm gián đoạn việc đang chạy. Bản mới chỉ được cài khi bạn thoát app hoặc bấm khởi động lại; mở lại thì agent làm tiếp phần đang dở.</p>}
    </section>
  )
}
