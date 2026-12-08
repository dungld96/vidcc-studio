import { useEffect, useState } from 'react'
import type { CheckResult, Settings } from '@shared/types'
import { api, errMsg } from '../lib'
import { ErrorBundleButton } from '../components/ErrorBundle'
import { UpdateCard } from '../components/UpdateCard'

// The channel the app shows is saved by the channel switcher; never overwrite it with this page's stale copy
// (nor the old intro/outro defaults the channel migration reads).
const withoutDefaults = ({ defaultIntro: _i, defaultOutro: _o, currentChannel: _c, ...rest }: Settings) => (void _i, void _o, void _c, rest)

// Claude Code's model aliases (always the latest of each family); anything else goes under "Khác…".
const MODELS: [string, string][] = [
  ['', 'Mặc định của Claude Code'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']
]
const CUSTOM = '__custom__'
const isAlias = (m: string) => MODELS.some(([v]) => v === m)

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null)
  const [customModel, setCustomModel] = useState(false)
  const [checks, setChecks] = useState<CheckResult[] | null>(null)
  const [setupLog, setSetupLog] = useState('')
  const [installing, setInstalling] = useState(false)
  const [g, setG] = useState({ configured: false, connected: false })
  const [msg, setMsg] = useState('')

  const recheck = () => { setChecks(null); api.checks().then(setChecks); api.google.status().then(setG) }
  useEffect(() => {
    api.settings.get().then((v) => { setS(v); setCustomModel(!isAlias(v.model)) })
    recheck()
    return api.onPush((ev) => { if (ev.kind === 'job' && ev.projectId === '_setup' && ev.job.message) setSetupLog((l) => (l + '\n' + ev.job.message).slice(-6000)) })
  }, [])

  if (!s) return null
  const set = (p: Partial<Settings>) => setS({ ...s, ...p })
  const save = async () => { await api.settings.save(withoutDefaults(s)); setMsg('Đã lưu'); recheck(); setTimeout(() => setMsg(''), 2000) }
  const install = async () => {
    setInstalling(true)
    setSetupLog('')
    await api.settings.save(withoutDefaults(s))
    const r = await api.setupToolkit()
    setSetupLog((l) => l + '\n' + (r.ok ? '✓ Hoàn tất' : '✗ Thất bại — xem log'))
    setInstalling(false)
    recheck()
  }

  return (
    <div className="page narrow">
      <h1>Cài đặt</h1>

      <section className="card">
        <div className="row"><h2 className="grow">Kiểm tra máy</h2><ErrorBundleButton projectId={null} /><button onClick={recheck}>Kiểm tra lại</button></div>
        {!checks && <p className="muted">Đang kiểm tra…</p>}
        {checks?.map((c) => (
          <div key={c.name} className="check-row">
            <span className={c.ok ? 'ok' : 'bad'}>{c.ok ? '✓' : '✗'}</span>
            <strong>{c.name}</strong>
            <span className="muted small grow ellipsis">{c.detail}</span>
            {!c.ok && c.fix && <div className="small fix">{c.fix}</div>}
          </div>
        ))}
        <div className="row">
          <button className="primary" disabled={installing} onClick={install}>{installing ? 'Đang cài…' : 'Cài bộ công cụ Python'}</button>
          <span className="small muted">Tạo môi trường Python riêng cho app và cài numpy, pillow, opencv (~150 MB).</span>
        </div>
        {setupLog && <pre className="log">{setupLog.trim()}</pre>}
      </section>

      <UpdateCard />

      <section className="card">
        <h2>Claude Code</h2>
        <p className="small muted">App chạy Claude Code đã cài trên máy, dùng tài khoản Pro/Max bạn đã đăng nhập (chạy <code>claude</code> một lần trong terminal để đăng nhập). Không cần API key.</p>
        <label className="field"><span>Lệnh / đường dẫn claude</span><input value={s.claudePath} onChange={(e) => set({ claudePath: e.target.value })} /></label>
        <label className="field"><span>Git Bash (bash.exe) — để trống để tự tìm</span><input value={s.gitBashPath} onChange={(e) => set({ gitBashPath: e.target.value })} placeholder="C:\Program Files\Git\bin\bash.exe" /></label>
        <div className="grid2">
          <div className="field"><span>Model</span>
            <select value={customModel ? CUSTOM : s.model} onChange={(e) => {
              const v = e.target.value
              setCustomModel(v === CUSTOM)
              if (v !== CUSTOM) set({ model: v })
            }}>
              {MODELS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              <option value={CUSTOM}>Khác…</option>
            </select>
            {customModel && <input value={s.model} onChange={(e) => set({ model: e.target.value.trim() })} placeholder="Tên model đầy đủ, ví dụ claude-opus-5-5" autoFocus />}
          </div>
          <label className="field"><span>Effort</span>
            <select value={s.effort} onChange={(e) => set({ effort: e.target.value as Settings['effort'] })}>
              <option value="">Mặc định</option><option value="low">low</option><option value="medium">medium</option>
              <option value="high">high</option><option value="xhigh">xhigh</option><option value="max">max</option>
            </select>
          </label>
        </div>
        <label className="field"><span>Quyền của agent</span>
          <select value={s.permissionMode} onChange={(e) => set({ permissionMode: e.target.value as Settings['permissionMode'] })}>
            <option value="acceptEdits">Tự động trong thư mục dự án (khuyên dùng)</option>
            <option value="auto">Auto mode của Claude Code (bộ phân loại an toàn duyệt từng lệnh)</option>
          </select>
        </label>
        <p className="small muted">Agent được phép: đọc/ghi file, chạy lệnh (Bash), tìm kiếm và tải trang web. Không có thao tác nào chờ hỏi quyền; thao tác bị từ chối hiện trong nhật ký. Agent không bao giờ nhận mật khẩu hay token Google.</p>
      </section>

      <section className="card">
        <h2>Python & dự án</h2>
        <label className="field"><span>Python để tạo môi trường (py / python / đường dẫn python.exe)</span><input value={s.pythonPath} onChange={(e) => set({ pythonPath: e.target.value })} /></label>
        <label className="field"><span>Thư mục chứa các kênh và dự án (mỗi kênh một thư mục con)</span>
          <div className="row"><input className="grow" value={s.projectsRoot} onChange={(e) => set({ projectsRoot: e.target.value })} />
            <button onClick={async () => { const p = await api.pickFolder(); if (p) set({ projectsRoot: p }) }}>Chọn…</button></div>
        </label>
        <label className="field inline"><span>Số tiến trình render (0 = tự động)</span><input type="number" min={0} max={16} value={s.renderJobs} onChange={(e) => set({ renderJobs: Number(e.target.value) })} /></label>
      </section>

      <p className="small muted">Intro / outro nằm trong cài đặt của từng kênh (nút “⚙ Kênh” trên thanh trên cùng).</p>

      <section className="card">
        <h2>Google Drive (tài khoản chung)</h2>
        <p className="small muted">Các kênh dùng tài khoản này, trừ kênh đăng nhập tài khoản riêng ở ⚙ Kênh → Google Drive của kênh.</p>
        <p className="small muted">
          Tạo OAuth client loại <b>Desktop app</b> trong Google Cloud Console (APIs &amp; Services → Credentials), bật Google Drive API, rồi dán Client ID / Client secret vào đây. Token được mã hoá và chỉ app dùng.
        </p>
        <div className="grid2">
          <label className="field"><span>Client ID</span><input value={s.googleClientId} onChange={(e) => set({ googleClientId: e.target.value })} /></label>
          <label className="field"><span>Client secret</span><input type="password" value={s.googleClientSecret} onChange={(e) => set({ googleClientSecret: e.target.value })} /></label>
        </div>
        <div className="row">
          {g.connected ? (
            <><span className="ok">✓ Đã kết nối</span><button onClick={async () => { await api.google.disconnect(); recheck() }}>Ngắt kết nối</button></>
          ) : (
            <button disabled={!s.googleClientId} onClick={async () => {
              try { await api.settings.save(withoutDefaults(s)); await api.google.connect(); recheck() } catch (e) { setMsg(errMsg(e)) }
            }}>Kết nối Google Drive</button>
          )}
        </div>
      </section>

      <section className="card">
        <div className="row">
          <h2 className="grow">API tạo ảnh (thumbnail)</h2>
          <label className="switch" title="Bật để có nút “Tạo ảnh ngay” trong hộp thoại tạo thumbnail bằng AI khác">
            <input type="checkbox" checked={s.imageApiEnabled} onChange={(e) => set({ imageApiEnabled: e.target.checked })} />
            <span className="slider" />
          </label>
        </div>
        <p className="small muted">
          Tuỳ chọn. Gọi thẳng một API tạo ảnh chuẩn OpenAI (<code>/images/edits</code>, <code>/images/generations</code>) để tạo hình thumbnail ngay trong hộp thoại “Tạo lại bằng AI khác…”. Chỉ là lựa chọn thêm cho tiện: copy prompt + ảnh sang ChatGPT hay AI khác rồi tải ảnh lên vẫn dùng như cũ. API key được mã hoá, chỉ app dùng, agent không thấy.
        </p>
        {s.imageApiEnabled && <>
          <label className="field"><span>Base URL</span><input value={s.imageApiBaseUrl} onChange={(e) => set({ imageApiBaseUrl: e.target.value })} placeholder="https://api.openai.com/v1" /></label>
          <div className="grid2">
            <label className="field"><span>API key</span><input type="password" value={s.imageApiKey} onChange={(e) => set({ imageApiKey: e.target.value })} placeholder="sk-…" /></label>
            <label className="field"><span>Model</span><input value={s.imageApiModel} onChange={(e) => set({ imageApiModel: e.target.value })} placeholder="gpt-image-1" /></label>
          </div>
        </>}
      </section>

      <div className="row sticky-save">
        <button className="primary" onClick={save}>Lưu cài đặt</button>
        {msg && <span className="small">{msg}</span>}
      </div>
    </div>
  )
}
