import { useEffect, useState } from 'react'
import type { BotStatus, BotVia, CheckResult, Settings } from '@shared/types'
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
  const [bots, setBots] = useState<Partial<Record<BotVia, BotStatus>>>({})
  const [codex, setCodex] = useState<{ signedIn: boolean; busy?: boolean; message?: string }>({ signedIn: false })

  const recheck = () => { setChecks(null); api.checks().then(setChecks); api.google.status().then(setG) }
  useEffect(() => {
    api.settings.get().then((v) => { setS(v); setCustomModel(!isAlias(v.model)) })
    api.codex.status().then((c) => setCodex(c)).catch(() => {})
    recheck()
    for (const via of ['telegram', 'slack'] as const) api.bots.status(via).then((b) => setBots((x) => ({ ...x, [via]: b }))).catch(() => {})
    return api.onPush((ev) => {
      if (ev.kind === 'job' && ev.projectId === '_setup' && ev.job.message) setSetupLog((l) => (l + '\n' + ev.job.message).slice(-6000))
      if (ev.kind === 'bot') setBots((x) => ({ ...x, [ev.via]: ev.status }))
    })
  }, [])

  if (!s) return null
  const set = (p: Partial<Settings>) => setS({ ...s, ...p })
  const save = async () => { await api.settings.save(withoutDefaults(s)); setMsg('Đã lưu'); recheck(); setTimeout(() => setMsg(''), 2000) }
  const loginCodex = async () => {
    setCodex((c) => ({ ...c, busy: true, message: 'Đang mở trình duyệt: đăng nhập tài khoản ChatGPT rồi quay lại đây.' }))
    await api.settings.save(withoutDefaults(s))   // the codex path just typed
    const r = await api.codex.login().catch((e) => ({ ok: false, message: errMsg(e) }))
    setCodex({ signedIn: r.ok, message: r.message })
    recheck()
  }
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
        <label className="field"><span>Model duyệt ảnh (subagent)</span>
          <select value={s.reviewModel || 'sonnet'} onChange={(e) => set({ reviewModel: e.target.value })}>
            <option value="sonnet">Sonnet (khuyên dùng)</option><option value="haiku">Haiku (rẻ nhất, dễ bỏ sót hơn)</option>
            <option value="inherit">Giống model chính</option><option value="opus">Opus</option>
          </select>
        </label>
        <p className="small muted">Agent giao việc xem contact sheet, trang duyệt shot và ảnh làm nét cho một subagent riêng: ảnh không nằm lại trong ngữ cảnh của agent chính, nên mỗi lượt sau rẻ hơn. Áp dụng từ lần agent khởi động sau.</p>
        <label className="field"><span>Quyền của agent</span>
          <select value={s.permissionMode} onChange={(e) => set({ permissionMode: e.target.value as Settings['permissionMode'] })}>
            <option value="acceptEdits">Tự động trong thư mục dự án (khuyên dùng)</option>
            <option value="auto">Auto mode của Claude Code (bộ phân loại an toàn duyệt từng lệnh)</option>
          </select>
        </label>
        <p className="small muted">Agent được phép: đọc/ghi file, chạy lệnh (Bash), tìm kiếm và tải trang web. Không có thao tác nào chờ hỏi quyền; thao tác bị từ chối hiện trong nhật ký. Agent không bao giờ nhận mật khẩu hay token Google.</p>
      </section>

      <section className="card">
        <div className="row">
          <h2 className="grow">Codex (thử nghiệm)</h2>
          <label className="switch" title="Cho phép chọn Codex làm agent cho dự án mới">
            <input type="checkbox" checked={s.codexEnabled} onChange={(e) => set({ codexEnabled: e.target.checked })} />
            <span className="slider" />
          </label>
        </div>
        <p className="small muted">
          Dùng Codex (OpenAI, tài khoản ChatGPT, không cần API key) làm agent thay Claude Code. Đang thử nghiệm: chất lượng video chưa được so đầy đủ với Claude Code.
          Mỗi dự án giữ agent nó đã bắt đầu; đổi ở đây chỉ áp dụng cho dự án và trợ lý kênh tạo sau.
        </p>
        {s.codexEnabled && <>
          <label className="field"><span>Agent cho dự án mới</span>
            <select value={s.agentKind} onChange={(e) => set({ agentKind: e.target.value as Settings['agentKind'] })}>
              <option value="claude">Claude Code (mặc định)</option><option value="codex">Codex (thử nghiệm)</option>
            </select>
          </label>
          <label className="field"><span>Lệnh / đường dẫn codex</span><input value={s.codexPath} onChange={(e) => set({ codexPath: e.target.value })} /></label>
          <div className="row">
            <span className={codex.signedIn ? 'ok' : 'bad'}>{codex.signedIn ? '✓ Đã đăng nhập cho VidCC' : '✗ Chưa đăng nhập cho VidCC'}</span>
            <span className="grow" />
            <button disabled={codex.busy} onClick={loginCodex}>{codex.busy ? 'Đang chờ trình duyệt…' : codex.signedIn ? 'Đăng nhập lại' : 'Đăng nhập Codex'}</button>
          </div>
          {codex.message && <p className="small">{codex.message}</p>}
          <p className="small muted">Đăng nhập lưu riêng cho VidCC (không dùng và không đổi ~/.codex của bạn); agent không đọc được.</p>
          <div className="grid2">
            <label className="field"><span>Model</span><input value={s.codexModel} onChange={(e) => set({ codexModel: e.target.value.trim() })} placeholder="Mặc định của Codex" /></label>
            <label className="field"><span>Effort</span>
              <select value={s.codexEffort} onChange={(e) => set({ codexEffort: e.target.value as Settings['codexEffort'] })}>
                <option value="">Mặc định</option><option value="minimal">minimal</option><option value="low">low</option>
                <option value="medium">medium</option><option value="high">high</option><option value="xhigh">xhigh</option>
              </select>
            </label>
          </div>
          <label className="field"><span>Model duyệt ảnh (subagent)</span><input value={s.codexReviewModel} onChange={(e) => set({ codexReviewModel: e.target.value.trim() })} placeholder="Giống model chính" /></label>
        </>}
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

      <section className="card">
        <div className="row">
          <h2 className="grow">Freesound (sound effect)</h2>
          <label className="switch" title="Bật để agent tìm sound effect trên Freesound (chỉ CC0 / CC BY, theo phong cách kênh)">
            <input type="checkbox" checked={s.freesoundEnabled} onChange={(e) => set({ freesoundEnabled: e.target.checked })} />
            <span className="slider" />
          </label>
        </div>
        <p className="small muted">
          Tuỳ chọn, miễn phí. Agent tìm và tải sound effect trên Freesound khi phong cách kênh cho phép (ngoài Wikimedia Commons, không cần key). Lấy API key ở freesound.org → đăng nhập → “Apply for an API key”. Key được mã hoá và chỉ app dùng: agent tìm qua app, không bao giờ thấy key. Chỉ lấy âm CC0 hoặc CC BY (ghi công tự vào mô tả video), không lấy âm phi thương mại.
        </p>
        {s.freesoundEnabled && (
          <label className="field"><span>API key (Client secret / token)</span>
            <input type="password" value={s.freesoundApiKey} onChange={(e) => set({ freesoundApiKey: e.target.value })} placeholder="token…" /></label>
        )}
      </section>

      <BotCard via="telegram" s={s} set={set} status={bots.telegram ?? null} onStatus={(b) => setBots((x) => ({ ...x, telegram: b }))} />
      <BotCard via="slack" s={s} set={set} status={bots.slack ?? null} onStatus={(b) => setBots((x) => ({ ...x, slack: b }))} />

      <div className="row sticky-save">
        <button className="primary" onClick={save}>Lưu cài đặt</button>
        {msg && <span className="small">{msg}</span>}
      </div>
    </div>
  )
}

const BOT_STATE: Record<BotStatus['state'], string> = {
  off: 'Đang tắt', 'no-token': 'Chưa có token', starting: 'Đang kết nối…', running: 'Đang chạy',
  retrying: 'Mất kết nối, đang thử lại', stopped: 'Đã dừng'
}

const WHAT_BOTS_DO = <>
  Điều khiển app từ điện thoại khi không ngồi ở máy: tạo một dự án <b>Tự động hoàn toàn</b> từ link Google Drive và chạy ngay,
  xem dự án đang chạy, dừng dự án, nhận thông báo khi bắt đầu, khi hết hạn mức và khi kết thúc. Mỗi lần chỉ một dự án; không tạo
  được khi đang có việc chạy. Duyệt, sửa và tải lên Drive vẫn làm trên máy này. App phải mở và máy không được ngủ.
</>

/** A remote control bot (3.6): the switch and the tokens are settings (saved with "Lưu cài đặt"); pairing and the test
 * message act at once. Telegram and Slack can be on together; notes go to both. */
function BotCard(p: { via: BotVia; s: Settings; set: (x: Partial<Settings>) => void; status: BotStatus | null; onStatus: (b: BotStatus) => void }) {
  const { s, status: b, via } = p
  const [msg, setMsg] = useState('')
  const slack = via === 'slack'
  const on = slack ? s.slackEnabled : s.telegramEnabled
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg('')
    try { await fn(); if (ok) setMsg(ok) } catch (e) { setMsg(errMsg(e)) }
  }
  const live = b?.state === 'running'
  const pairText = slack ? `ghepnoi ${b?.pairing?.code ?? ''}` : `/start ${b?.pairing?.code ?? ''}`
  const link = !slack && b?.bot && b.pairing ? `https://t.me/${b.bot}?start=${b.pairing.code}` : ''
  const label = slack ? 'Kết nối Slack bot' : 'Kết nối Telegram bot'
  return (
    <section className="card">
      <div className="row">
        <h2 className="grow">{slack ? 'Slack bot' : 'Telegram bot'}</h2>
        <span className="small">{label}</span>
        <label className="switch" title={label}>
          <input type="checkbox" checked={on} onChange={(e) => p.set(slack ? { slackEnabled: e.target.checked } : { telegramEnabled: e.target.checked })} />
          <span className="slider" />
        </label>
      </div>
      <p className="small muted">{WHAT_BOTS_DO}{slack ? ' Bật được cùng lúc với Telegram bot.' : ''}</p>
      {on && <>
        {slack ? <>
          <ol className="small muted">
            <li>Mở <a href="https://api.slack.com/apps">api.slack.com/apps</a> → <b>Create New App</b> → <b>From a manifest</b> → chọn workspace → dán manifest (nút bên dưới, tab JSON) → <b>Create</b>.</li>
            <li><b>Install to Workspace</b>, rồi copy <b>Bot User OAuth Token</b> (<code>xoxb-…</code>) ở <b>OAuth &amp; Permissions</b>.</li>
            <li>Ở <b>Basic Information → App-Level Tokens</b>: <b>Generate Token and Scopes</b>, thêm quyền <code>connections:write</code>, copy token (<code>xapp-…</code>).</li>
            <li>Dán 2 token vào đây, bấm <b>Lưu cài đặt</b>, rồi <b>Ghép nối</b>. Bot chỉ nghe đúng tài khoản Slack đã ghép, trong tin nhắn riêng với bot; lệnh gõ không có dấu <code>/</code>: <code>moi</code>, <code>trangthai</code>, <code>dung</code>, <code>tieptuc</code>, <code>huy</code>.</li>
          </ol>
          <div className="row">
            <button onClick={() => act(async () => navigator.clipboard.writeText(await api.bots.slackManifest()), 'Đã copy manifest')}>Copy manifest</button>
            <span className="small muted">Token được mã hoá, chỉ app dùng, agent không thấy.</span>
          </div>
          <div className="grid2">
            <label className="field"><span>Bot token</span>
              <input type="password" value={s.slackBotToken} onChange={(e) => p.set({ slackBotToken: e.target.value.trim() })} placeholder="xoxb-…" />
            </label>
            <label className="field"><span>App-level token</span>
              <input type="password" value={s.slackAppToken} onChange={(e) => p.set({ slackAppToken: e.target.value.trim() })} placeholder="xapp-…" />
            </label>
          </div>
        </> : <>
          <p className="small muted">
            Trên Telegram, nhắn <b>@BotFather</b> → <code>/newbot</code> → đặt tên, rồi dán token vào đây và bấm <b>Lưu cài đặt</b>.
            Token được mã hoá, chỉ app dùng, agent không thấy. Sau đó bấm <b>Ghép nối</b>: bot chỉ nghe đúng tài khoản Telegram đã ghép.
          </p>
          <label className="field"><span>Bot token</span>
            <input type="password" value={s.telegramBotToken} onChange={(e) => p.set({ telegramBotToken: e.target.value.trim() })} placeholder="123456789:AA…" />
          </label>
        </>}
        {b && <div className="row">
          <span className={b.state === 'running' ? 'ok' : b.state === 'stopped' || b.state === 'retrying' ? 'bad' : 'muted'}>
            {BOT_STATE[b.state]}{b.bot ? ` · ${slack ? '' : '@'}${b.bot}` : ''}
          </span>
          {b.reason && <span className="small muted grow">{b.reason}</span>}
        </div>}
        {b?.paired ? (
          <div className="row">
            <span className="ok grow">✓ Đã ghép với {b.paired.name}</span>
            <button disabled={!live} onClick={() => act(() => api.bots.test(via), 'Đã gửi tin nhắn thử')}>Gửi thử</button>
            <button onClick={() => act(async () => p.onStatus(await api.bots.unpair(via)))}>Huỷ ghép nối</button>
          </div>
        ) : b?.pairing ? (
          <div className="field">
            <span>{slack ? 'Trong Slack, mở tin nhắn riêng với app (mục Apps → VidCC Studio) và gửi' : `Trên Telegram, mở bot @${b.bot} và gửi`} (mã dùng được tới {new Date(b.pairing.until).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}):</span>
            <div className="row">
              <code className="grow">{pairText}</code>
              {link && <button onClick={() => api.openExternal(link)}>Mở Telegram</button>}
            </div>
          </div>
        ) : (
          <div className="row">
            <button disabled={!live} onClick={() => act(async () => p.onStatus(await api.bots.pair(via)))}>Ghép nối</button>
            {!live && <span className="small muted">{b?.state === 'retrying' || b?.state === 'starting'
              ? `Ghép nối được khi bot đã kết nối ${slack ? 'Slack' : 'Telegram'}.` : 'Lưu cài đặt với token để bot chạy, rồi ghép nối.'}</span>}
          </div>
        )}
        {msg && <p className="small">{msg}</p>}
      </>}
    </section>
  )
}
