import { useEffect, useState } from 'react'
import type { ChannelSummary, TitleRules } from '@shared/types'
import { api, errMsg } from '../lib'

/** The channel's title rules (3.7): its prompt, the length in characters, how many candidates. Also in the channel review. */
export function TitleRulesForm(props: { value: TitleRules; onChange: (t: TitleRules) => void; readOnly?: boolean }) {
  const t = props.value
  const ro = !!props.readOnly
  const int = (s: string, fallback: number) => (s.trim() === '' || Number.isNaN(Number(s)) ? fallback : Math.round(Number(s)))
  return <>
    <label className="field"><span>Hướng dẫn tạo / chọn tiêu đề (prompt cho agent: giọng văn, công thức hay dùng, từ nên tránh, ví dụ tiêu đề tốt / dở của kênh)</span>
      <textarea rows={7} readOnly={ro} value={t.guide} onChange={(e) => props.onChange({ ...t, guide: e.target.value })} />
    </label>
    <div className="grid3">
      <label className="field"><span>Độ dài tối thiểu (ký tự)</span>
        <input type="number" readOnly={ro} min={1} max={100} value={t.min} onChange={(e) => props.onChange({ ...t, min: int(e.target.value, t.min) })} /></label>
      <label className="field"><span>Độ dài tối đa (ký tự, YouTube cho tới 100)</span>
        <input type="number" readOnly={ro} min={1} max={100} value={t.max} onChange={(e) => props.onChange({ ...t, max: int(e.target.value, t.max) })} /></label>
      <label className="field"><span>Số phương án agent viết</span>
        <input type="number" readOnly={ro} min={1} max={10} value={t.candidates} onChange={(e) => props.onChange({ ...t, candidates: int(e.target.value, t.candidates) })} /></label>
    </div>
  </>
}
/** The channel's own Google account (else the shared one from Cài đặt): signing in and out takes effect at once.
 * Tokens stay in the app; the agent never sees them. */
export function GoogleAccount(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [g, setG] = useState({ configured: false, connected: false, own: false })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const load = () => api.google.status(ch.id).then(setG)
  useEffect(() => { load() }, [ch.id, ch.updatedAt, ch.googleOwn])
  const act = async (f: () => Promise<unknown>) => { setErr(''); setBusy(true); try { await f() } catch (e) { setErr(errMsg(e)) } setBusy(false); load() }
  return <>
    <div className="row">
      {g.own
        ? <><span className="ok">✓ Kênh dùng tài khoản Google riêng</span><button disabled={busy} onClick={() => act(() => api.google.disconnect(ch.id))}>Ngắt tài khoản riêng</button></>
        : <>
            <span className="small">{g.connected ? 'Đang dùng tài khoản chung (Cài đặt).' : 'Chưa có tài khoản nào được kết nối.'}</span>
            <button disabled={busy || !g.configured} title={g.configured ? '' : 'Nhập OAuth Client ID trong Cài đặt trước'} onClick={() => act(() => api.google.connect(ch.id))}>
              {busy ? 'Đang chờ đăng nhập…' : 'Đăng nhập tài khoản riêng cho kênh'}</button>
          </>}
    </div>
    {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
  </>
}

/** A draft channel's Google account and delivery folder (an active channel edits them in its "Chung" tab). */
export function ChannelDrive(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [url, setUrl] = useState(ch.driveFolder?.url ?? '')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => { setUrl(ch.driveFolder?.url ?? '') }, [ch.id, ch.updatedAt])
  const act = async (f: () => Promise<unknown>) => { setErr(''); try { await f() } catch (e) { setErr(errMsg(e)) } }

  return (
    <section className="card">
      <h2>Google Drive của kênh</h2>
      <p className="small muted">Tài khoản dùng để nhập đầu vào từ Drive và tải video lên của các dự án trong kênh. Kênh chưa đăng nhập riêng thì dùng tài khoản chung trong Cài đặt. Token được mã hoá, chỉ app dùng; agent không thấy.</p>
      <GoogleAccount channel={ch} />
      <label className="field" style={{ marginTop: 12 }}><span>Thư mục Drive giao bài (link thư mục; để trống: không có)</span>
        <div className="row">
          <input className="grow" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/..." />
          <button disabled={url.trim() === (ch.driveFolder?.url ?? '')} onClick={() => act(async () => {
            await api.channels.updateDefaults(ch.id, { driveUrl: url.trim() || null }); setMsg('Đã lưu'); setTimeout(() => setMsg(''), 3000)
          })}>Lưu</button>
        </div>
        <span className="small muted">Dự án mới của kênh được chọn sẵn “tải kết quả lên thư mục này” (bạn vẫn bấm nút tải lên ở bước Bàn giao). Đầu vào lấy từ một thư mục Drive thì vẫn có thể giao về chính thư mục đó.</span>
      </label>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      {msg && <span className="small">{msg}</span>}
    </section>
  )
}
