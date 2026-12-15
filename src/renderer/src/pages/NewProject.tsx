import { useEffect, useState } from 'react'
import type { ChannelSummary, CheckResult, ProjectMode } from '@shared/types'
import { api, errMsg } from '../lib'
import ClipPicker from '../components/ClipPicker'
import ConfirmModal, { type ConfirmState, introOutroWarning } from '../components/ConfirmModal'

const BRIEF_HINT = `Ví dụ: Đọc kịch bản, tìm ảnh/clip tư liệu phù hợp (ưu tiên nguồn phạm vi công cộng), đoạn nào thiếu thì tạo bản đồ/đồ hoạ, dựng video khớp với audio, phụ đề in trên hình, phong cách phim tài liệu lịch sử trầm, có thẻ chương. Tham khảo kênh youtube.com/@... Xuất bản đăng YouTube.`

export default function NewProject(props: { channel: ChannelSummary; onCreated: (id: string) => void; onCancel: () => void }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'local' | 'drive'>('local')
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  // 3.5 step 4: the channel's defaults fill the form; only the inputs are left to choose
  const d = props.channel.defaults
  const [brief, setBrief] = useState(d?.brief ?? '')
  const [toChannel, setToChannel] = useState(!!props.channel.driveFolder)
  const [deliver, setDeliver] = useState(true)
  const [light, setLight] = useState(!!d?.light)
  const [intro, setIntro] = useState<string | null>(null)
  const [outro, setOutro] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [codex, setCodex] = useState(false)   // 3.8: new projects get Codex (Settings, experimental)
  useEffect(() => { api.settings.get().then((st) => setCodex(st.codexEnabled && st.agentKind === 'codex')).catch(() => {}) }, [])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [drive, setDrive] = useState({ configured: false, connected: false, own: false })
  const [mode, setMode] = useState<ProjectMode>(d?.mode ?? 'guided')
  const [checks, setChecks] = useState<CheckResult[] | null>(null)
  // autonomous mode starts with nobody watching: the machine must be ready first
  useEffect(() => { if (mode === 'auto' && !checks) api.checks().then(setChecks).catch(() => setChecks([])) }, [mode, checks])
  const notReady = mode === 'auto' ? (checks ?? []).filter((c) => !c.ok && (c.name !== 'Google Drive' || kind === 'drive')) : []   // Drive is optional

  useEffect(() => {
    api.google.status(props.channel.id).then(setDrive)
    // Pre-select the channel's defaults; the user can change or clear them here.
    api.stock.list(props.channel.id).then((clips) => {
      const ok = (id: string | null) => (id && clips.some((c) => c.id === id && !c.missing) ? id : null)
      setIntro(ok(props.channel.defaultIntro))
      setOutro(ok(props.channel.defaultOutro))
    })
  }, [props.channel.id])

  const pick = async () => {
    const p = await api.pickFolder()
    if (p) {
      setPath(p)
      if (!name) setName(p.split(/[\\/]/).pop() || '')
    }
  }

  const create = async () => {
    setErr('')
    if (!name.trim()) return setErr('Đặt tên dự án')
    if (kind === 'local' && !path) return setErr('Chọn thư mục đầu vào')
    if (kind === 'drive' && !url) return setErr('Dán link thư mục Google Drive')
    if (mode === 'auto' && (!checks || notReady.length)) return setErr('Máy chưa sẵn sàng cho chế độ tự động (xem bên dưới).')
    const warn = introOutroWarning(intro, outro, 'tạo dự án', () => doCreate())
    if (warn) return setConfirm(warn)
    return doCreate()
  }

  const doCreate = async () => {
    setBusy(true)
    try {
      const id = await api.projects.create({
        name: name.trim(), brief, light, intro, outro, autoStart: true, mode, deliverToSourceFolder: kind === 'drive' && deliver, channelId: props.channel.id,
        deliverToChannelFolder: toChannel,
        source: kind === 'local' ? { kind: 'local', path } : { kind: 'drive', url }
      })
      props.onCreated(id)
    } catch (e) {
      setErr(errMsg(e))
      setBusy(false)
    }
  }

  return (
    <div className="page narrow">
      <h1>Dự án mới</h1>
      <p className="muted">Kênh: <b>{props.channel.name}</b> (đổi kênh ở thanh trên cùng).</p>
      <label className="field">
        <span>Tên dự án</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="VIDEO_0002 ..." />
      </label>

      <div className="field">
        <span>Đầu vào</span>
        <div className="seg">
          <button className={kind === 'local' ? 'on' : ''} onClick={() => setKind('local')}>Thư mục trên máy</button>
          <button className={kind === 'drive' ? 'on' : ''} onClick={() => setKind('drive')}>Google Drive</button>
        </div>
        {kind === 'local' ? (
          <div className="row">
            <input className="grow" value={path} readOnly placeholder="Thư mục chứa kịch bản, audio (.mp3/.wav), phụ đề (.srt)…" />
            <button onClick={pick}>Chọn…</button>
          </div>
        ) : (
          <>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://drive.google.com/drive/folders/..." />
            {!drive.connected && !drive.own && <p className="small warn-text">Chưa kết nối Google Drive. Vào Cài đặt → Google Drive, hoặc ⚙ Kênh → Google Drive của kênh.</p>}
            <label className="check"><input type="checkbox" checked={deliver} onChange={(e) => setDeliver(e.target.checked)} /> Cho phép tải kết quả lên lại thư mục này (bạn vẫn bấm nút tải lên ở bước Bàn giao)</label>
          </>
        )}
        <p className="small muted">Cần có: audio thuyết minh + phụ đề .srt khớp audio. Kịch bản và tài liệu tham khảo giúp agent hiểu nội dung tốt hơn.</p>
      </div>

      {codex && <p className="small"><span className="pill">Codex</span> Dự án này sẽ dùng Codex làm agent (thử nghiệm, chọn trong Cài đặt). Agent của dự án không đổi được sau khi bắt đầu.</p>}
      <label className="field">
        <span>Mô tả yêu cầu (như khi bạn giao việc cho Claude)</span>
        <textarea rows={8} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={BRIEF_HINT} />
      </label>

      <div className="field">
        <span>Intro / outro của kênh</span>
        <ClipPicker channelId={props.channel.id} intro={intro} outro={outro} onChange={(k, v) => (k === 'intro' ? setIntro(v) : setOutro(v))} />
      </div>


      {props.channel.driveFolder && (
        <label className="check" style={{ marginBottom: 16 }}>
          <input type="checkbox" checked={toChannel} onChange={(e) => setToChannel(e.target.checked)} />
          Tải kết quả lên thư mục Drive của kênh <span className="small muted">(khi không giao về thư mục Drive nguồn; bạn vẫn bấm nút tải lên ở bước Bàn giao)</span>
        </label>
      )}
      <label className="check" style={{ marginBottom: 16 }}>
        <input type="checkbox" checked={light} onChange={(e) => setLight(e.target.checked)} />
        Tạo thêm bản nhẹ để xem trước <span className="small muted">(720p, nén tối đa — tiện gửi duyệt hoặc xem trên điện thoại)</span>
      </label>

      <div className="field">
        <span>Cách làm</span>
        <div className="seg">
          <button className={mode === 'guided' ? 'on' : ''} onClick={() => setMode('guided')}>Có duyệt</button>
          <button className={mode === 'auto' ? 'on' : ''} onClick={() => setMode('auto')}>Tự động hoàn toàn</button>
        </div>
        {mode === 'guided'
          ? <p className="small muted">Agent làm và hỏi bạn ở những chỗ cần quyết định (duyệt tư liệu…). Bạn nhắn, sửa cảnh, duyệt bất cứ lúc nào.</p>
          : <>
              <p className="small muted">Agent tự làm từ đầu vào tới bộ file sẵn sàng đăng YouTube (video, thumbnail, mô tả, chương, báo cáo), tự duyệt tư liệu và ghi lại mọi quyết định trong báo cáo. <b>Trong lúc chạy bạn chỉ xem được</b>: không nhắn, không duyệt, không sửa; muốn can thiệp thì bấm “Dừng & chuyển sang thủ công”. Mỗi lần chỉ một video chạy tự động: nếu đang có video khác chạy, dự án vào hàng đợi sản xuất và tự chạy khi tới lượt. Không tải được tư liệu thì agent tìm nguồn khác hoặc tự tạo hình minh hoạ (bản đồ, thẻ chữ, sơ đồ, đoạn chuyển động), không dừng giữa chừng. Hết hạn mức gói Claude thì agent chờ rồi tự làm tiếp. Xong, dự án về chế độ có duyệt; tải lên Drive / YouTube vẫn do bạn bấm.</p>
              {!checks && <p className="small muted">Đang kiểm tra máy…</p>}
              {notReady.length > 0 && (
                <div className="banner warn small">Chưa chạy tự động được vì máy còn thiếu:
                  <ul>{notReady.map((c) => <li key={c.name}><b>{c.name}</b>: {c.detail}{c.fix ? ` — ${c.fix}` : ''}</li>)}</ul>
                  <button className="ghost small" onClick={() => setChecks(null)}>Kiểm tra lại</button>
                </div>
              )}
            </>}
      </div>

      {err && <div className="banner error">{err}</div>}
      <div className="row">
        <button className="primary" disabled={busy || (mode === 'auto' && (!checks || notReady.length > 0))} onClick={create}>
          {busy ? 'Đang nhập dữ liệu…' : mode === 'auto' ? 'Tạo & chạy tự động' : 'Tạo & bắt đầu'}</button>
        <button className="ghost" onClick={props.onCancel}>Huỷ</button>
      </div>
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}
