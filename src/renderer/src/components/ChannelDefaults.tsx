import { useEffect, useState } from 'react'
import type { ChannelDefaults, ChannelSummary, MusicMood, ProjectSummary, TitleRules } from '@shared/types'
import { CHANNEL_DEFAULTS, titleRulesOf } from '@shared/types'
import { api, errMsg } from '../lib'

const MOODS: [MusicMood | '', string][] = [['', 'Agent tự chọn theo nội dung'], ['somber', 'Trầm buồn'], ['tense', 'Căng thẳng'], ['hopeful', 'Hy vọng'], ['calm', 'Êm dịu']]

/** "⚙ Kênh → Mặc định cho dự án mới" (3.5 step 4): what a new project of the channel starts with, so creating one
 * asks for nothing but its inputs. Changing it never touches existing projects (only the agent notes follow
 * "Cập nhật theo kênh"). */
export function ChannelDefaultsEditor(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [d, setD] = useState<ChannelDefaults>(ch.defaults ?? CHANNEL_DEFAULTS)
  const [dirty, setDirty] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  useEffect(() => { setD(ch.defaults ?? CHANNEL_DEFAULTS); setDirty(false) }, [ch.id, ch.updatedAt])
  useEffect(() => { api.projects.list().then((l) => setProjects(l.filter((p) => p.channelId === ch.id))) }, [ch.id])

  const set = (p: Partial<ChannelDefaults>) => { setD({ ...d, ...p }); setDirty(true) }
  const r = d.render, a = d.audio
  const title = titleRulesOf(ch.language, d.title)
  const setR = (p: ChannelDefaults['render']) => set({ render: clean({ ...r, ...p }) })
  const setA = (p: ChannelDefaults['audio']) => set({ audio: clean({ ...a, ...p }) })
  const save = async () => {
    setErr('')
    try {
      await api.channels.updateDefaults(ch.id, { defaults: d })
      setDirty(false)
      const followed = d.notes.trim() !== (ch.defaults?.notes ?? '').trim() || JSON.stringify(title) !== JSON.stringify(titleRulesOf(ch.language, ch.defaults?.title))
      setMsg('Đã lưu. Áp dụng cho dự án tạo sau.' + (followed && ch.projects ? ' Ghi chú cho agent và cách đặt tiêu đề tới dự án đã có khi bấm “Cập nhật theo kênh”.' : ''))
      setTimeout(() => setMsg(''), 6000)
    } catch (e) { setErr(errMsg(e)) }
  }
  const fromProject = async (pid: string) => {
    if (!pid) return
    try { const got = await api.channels.defaultsFromProject(pid); set({ render: got.render, audio: got.audio }) } catch (e) { setErr(errMsg(e)) }
  }

  return (
    <section className="card">
      <h2>Mặc định cho dự án mới</h2>
      <p className="small muted">Dự án mới của kênh bắt đầu với những thiết lập này; khi tạo dự án chỉ cần chọn đầu vào. Sửa ở đây không đổi dự án đã có.</p>
      <label className="field"><span>Mô tả yêu cầu mặc định (điền sẵn khi tạo dự án, sửa được cho từng video)</span>
        <textarea rows={4} value={d.brief} onChange={(e) => set({ brief: e.target.value })} placeholder="Ví dụ: phim tài liệu lịch sử trầm, ưu tiên tư liệu phạm vi công cộng, có thẻ chương…" />
      </label>
      <label className="field"><span>Ghi chú cho agent (agent đọc ở mọi dự án của kênh: giọng văn, nguồn nên dùng / tránh, những điều video của kênh luôn / không bao giờ làm)</span>
        <textarea rows={5} value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
      </label>
      <h3>Tiêu đề video</h3>
      <p className="small muted">Agent viết vài phương án tiêu đề YouTube theo hướng dẫn này, chọn một (output/title.txt) và kiểm tra độ dài; bạn chọn lại hoặc sửa ở tab Bàn giao.</p>
      <TitleRulesForm value={title} onChange={(t) => set({ title: t })} />
      <div className="grid3">
        <label className="field"><span>Cách làm</span>
          <select value={d.mode} onChange={(e) => set({ mode: e.target.value as ChannelDefaults['mode'] })}>
            <option value="guided">Có duyệt</option><option value="auto">Tự động hoàn toàn</option>
          </select>
        </label>
        <label className="check" style={{ alignSelf: 'end', marginBottom: 14 }}>
          <input type="checkbox" checked={d.light} onChange={(e) => set({ light: e.target.checked })} /> Tạo thêm bản nhẹ 720p
        </label>
        <label className="field"><span>Lấy thiết lập hình & tiếng từ một dự án</span>
          <select value="" onChange={(e) => fromProject(e.target.value)} disabled={!projects.length}>
            <option value="">{projects.length ? 'Chọn dự án…' : 'Kênh chưa có dự án'}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <h3>Hình</h3>
      <div className="grid3">
        <label className="check"><input type="checkbox" checked={r.subtitles !== false} onChange={(e) => setR({ subtitles: e.target.checked ? undefined : false })} /> Phụ đề in trên hình</label>
        <label className="field"><span>Cỡ phụ đề (mặc định 54)</span>
          <input type="number" min={30} max={90} value={r.sub_size ?? ''} placeholder="54" onChange={(e) => setR({ sub_size: num(e.target.value) })} /></label>
        <label className="field"><span>Hạt phim (0 = tắt, mặc định 2.5)</span>
          <input type="number" min={0} max={8} step={0.5} value={r.grain ?? ''} placeholder="2.5" onChange={(e) => setR({ grain: num(e.target.value) })} /></label>
        <label className="field"><span>Chuyển cảnh mờ dần (giây, mặc định 0.7)</span>
          <input type="number" min={0} max={2} step={0.1} value={r.crossfade ?? ''} placeholder="0.7" onChange={(e) => setR({ crossfade: num(e.target.value) })} /></label>
      </div>
      <h3>Âm thanh</h3>
      <div className="grid3">
        <label className="field"><span>Nhạc nền</span>
          <select value={a.music === false ? 'off' : a.music === true ? 'on' : ''} onChange={(e) => setA({ music: e.target.value === '' ? undefined : e.target.value === 'on' })}>
            <option value="">Agent tự quyết</option><option value="on">Có nhạc nền</option><option value="off">Không nhạc nền</option>
          </select></label>
        <label className="field"><span>Tâm trạng nhạc</span>
          <select value={a.mood ?? ''} onChange={(e) => setA({ mood: (e.target.value || undefined) as MusicMood | undefined })}>
            {MOODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
        <label className="field"><span>Độ to nhạc (dB, mặc định −10)</span>
          <input type="number" min={-30} max={0} step={1} value={a.level_db ?? ''} placeholder="-10" onChange={(e) => setA({ level_db: num(e.target.value) })} /></label>
      </div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
      <div className="row">
        <button className="primary" disabled={!dirty} onClick={save}>Lưu</button>
        {dirty && <button className="ghost small" onClick={() => { setD(ch.defaults ?? CHANNEL_DEFAULTS); setDirty(false) }}>Bỏ thay đổi</button>}
        {msg && <span className="small">{msg}</span>}
      </div>
    </section>
  )
}

const num = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? undefined : Number(v))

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
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
}

/** "⚙ Kênh → Google Drive của kênh": the channel's own Google account (else the shared one from Cài đặt) and the
 * Drive folder its videos are delivered to. Tokens stay in the app; the agent never sees them. */
export function ChannelDrive(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [g, setG] = useState({ configured: false, connected: false, own: false })
  const [url, setUrl] = useState(ch.driveFolder?.url ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const load = () => api.google.status(ch.id).then(setG)
  useEffect(() => { load(); setUrl(ch.driveFolder?.url ?? '') }, [ch.id, ch.updatedAt, ch.googleOwn])
  const act = async (f: () => Promise<unknown>) => { setErr(''); setBusy(true); try { await f() } catch (e) { setErr(errMsg(e)) } setBusy(false); load() }

  return (
    <section className="card">
      <h2>Google Drive của kênh</h2>
      <p className="small muted">Tài khoản dùng để nhập đầu vào từ Drive và tải video lên của các dự án trong kênh. Kênh chưa đăng nhập riêng thì dùng tài khoản chung trong Cài đặt. Token được mã hoá, chỉ app dùng; agent không thấy.</p>
      <div className="row">
        {g.own
          ? <><span className="ok">✓ Kênh dùng tài khoản Google riêng</span><button disabled={busy} onClick={() => act(() => api.google.disconnect(ch.id))}>Ngắt tài khoản riêng</button></>
          : <>
              <span className="small">{g.connected ? 'Đang dùng tài khoản chung (Cài đặt).' : 'Chưa có tài khoản nào được kết nối.'}</span>
              <button disabled={busy || !g.configured} title={g.configured ? '' : 'Nhập OAuth Client ID trong Cài đặt trước'} onClick={() => act(() => api.google.connect(ch.id))}>
                {busy ? 'Đang chờ đăng nhập…' : 'Đăng nhập tài khoản riêng cho kênh'}</button>
            </>}
      </div>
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
