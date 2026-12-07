import { useEffect, useState } from 'react'
import type { ProjectSnapshot, ThumbImport, ThumbPrompt } from '@shared/types'
import { api, errMsg, fileUrl } from '../lib'

function label(name: string): string {
  if (name === 'thumbnail.jpg') return 'Đang dùng'
  const ai = name.match(/^thumbnail_ai_(\d+)\.jpg$/)
  if (ai) return `AI khác · ${ai[1]}`
  const v = name.match(/^thumbnail_([A-Z])\.jpg$/)
  return v ? `Claude · ${v[1]}` : name
}

/** Asks the agent to mark where the subject really is on an AI picture ("ai_subject"), so check.py
 * measures the right place: the agent looks at the picture, re-makes and re-checks the thumbnail. */
function AskSubject({ id, file }: { id: string; file: string }) {
  const [state, setState] = useState<'idle' | 'sent' | string>('idle')
  const ask = async () => {
    try { await api.thumb.askSubject(id, file); setState('sent') } catch (e) { setState(errMsg(e)) }
  }
  if (state === 'sent') return <span className="small muted">Đã nhờ agent, xem khung chat</span>
  return (
    <>
      <button className="ghost small" title="Ảnh AI có thể không đặt nhân vật đúng chỗ của bản phác: agent xem ảnh, khoanh nhân vật rồi kiểm tra lại (dùng một lượt của agent)"
        onClick={ask}>Nhờ agent khoanh nhân vật</button>
      {state !== 'idle' && <span className="small bad">{state}</span>}
    </>
  )
}

/** Thumbnails made by the skill, plus the optional "re-make the picture with another AI" path. */
export default function ThumbPanel({ snap }: { snap: ProjectSnapshot }) {
  const id = snap.summary.id
  const thumbs = snap.outputs.filter((o) => /^thumbnail(_[A-Z]|_ai_\d+)?\.jpg$/.test(o.name))
    .sort((a, b) => (a.name === 'thumbnail.jpg' ? -1 : b.name === 'thumbnail.jpg' ? 1 : a.name.localeCompare(b.name)))
  const [open, setOpen] = useState<string | null>(null)
  if (!thumbs.length) return null
  return (
    <div className="card">
      <div className="row">
        <strong className="grow">Thumbnail</strong>
        <span className="small muted">Claude tạo bằng skill của kênh. Muốn thử ảnh đẹp hơn: “Tạo lại bằng AI khác”.</span>
      </div>
      <div className="thumbs">
        {thumbs.map((t) => (
          <div key={t.name} className={`thumb ${t.name === 'thumbnail.jpg' ? 'main' : ''}`}>
            <img src={fileUrl(id, `output/${t.name}`, t.mtime)} onClick={() => api.openPath(id, `output/${t.name}`)} />
            <div className="row small">
              <span className="grow">{label(t.name)}</span>
              {t.name !== 'thumbnail.jpg' && <button className="ghost small" onClick={() => api.thumb.setMain(id, `output/${t.name}`)}>Dùng bản này</button>}
              <button className="ghost small" onClick={() => setOpen(`output/${t.name}`)}>Tạo lại bằng AI khác…</button>
            </div>
            {/^thumbnail_ai_\d+\.jpg$/.test(t.name) && <div className="row small"><AskSubject id={id} file={`output/${t.name}`} /></div>}
          </div>
        ))}
      </div>
      {open && <AiModal id={id} thumb={open} close={() => setOpen(null)} />}
    </div>
  )
}

function AiModal({ id, thumb, close }: { id: string; thumb: string; close: () => void }) {
  const [p, setP] = useState<ThumbPrompt | null>(null)
  const [err, setErr] = useState('')
  const [withText, setWithText] = useState(false)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<ThumbImport | null>(null)
  const [stamp, setStamp] = useState(0)
  const [apiOn, setApiOn] = useState<{ model: string } | null>(null)
  const [making, setMaking] = useState(false)

  useEffect(() => {
    api.settings.get().then((s) => setApiOn(s.imageApiEnabled ? { model: s.imageApiModel } : null)).catch(() => {})
  }, [])
  useEffect(() => {
    setBusy(true)
    api.thumb.prompt(id, thumb).then((r) => { setP(r); setStamp(Date.now()) }).catch((e) => setErr(errMsg(e))).finally(() => setBusy(false))
  }, [id, thumb])
  const text = p ? (withText ? p.withText : p.prompt) : ''
  const copy = async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  const bring = async () => {
    setBusy(true); setErr('')
    try { const r = await api.thumb.importAi(id, thumb); if (r) { setRes(r); setStamp(Date.now()) } } catch (e) { setErr(errMsg(e)) }
    setBusy(false)
  }
  const generate = async () => {
    setBusy(true); setMaking(true); setErr('')
    try { const r = await api.thumb.generateAi(id, thumb); setRes(r); setStamp(Date.now()) } catch (e) { setErr(errMsg(e)) }
    setBusy(false); setMaking(false)
  }

  return (
    <div className="modal" onClick={close}>
      <div className="modal-body ai-thumb" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h3 className="grow">Tạo lại hình thumbnail bằng AI khác</h3><button className="ghost" onClick={close}>Đóng</button></div>
        {busy && !p && <p className="muted">Đang viết prompt…</p>}
        {err && <div className="banner error">{err}</div>}
        {p && <>
          <div className="step">
            <strong>1. Copy prompt</strong>
            <div className="seg">
              <button className={!withText ? 'on' : ''} onClick={() => setWithText(false)}>Không chữ (khuyên dùng)</button>
              <button className={withText ? 'on' : ''} onClick={() => setWithText(true)}>AI tự viết chữ</button>
            </div>
            <p className="small muted">{withText
              ? 'AI tự viết chữ Nhật: dễ sai chữ Hán và lệch kiểu chữ của kênh. Soát từng chữ trước khi dùng; ảnh này dùng thẳng, không đưa lại vào app.'
              : 'AI chỉ vẽ hình. Đưa ảnh lại vào app (bước 3), app chèn headline, nhãn, tên kênh đúng phong cách và kiểm tra chuẩn YouTube.'}</p>
            <textarea readOnly rows={10} value={text} />
            <button className="primary" onClick={copy}>{copied ? 'Đã copy ✓' : 'Copy prompt'}</button>
          </div>
          <div className="step">
            <strong>2. Đính kèm các ảnh này, đúng thứ tự</strong>
            <div className="row">
              {p.attach.map((a, i) => (
                <figure key={a}><img src={fileUrl(id, a, stamp)} /><figcaption className="small">{i + 1}. {a.split('/').pop()}</figcaption></figure>
              ))}
            </div>
            <button className="ghost" onClick={() => api.openPath(id, 'output/thumbnail_prompt')}>Mở thư mục ảnh đính kèm</button>
          </div>
          {!withText && <div className="step">
            <strong>3. Đưa ảnh AI đã tạo vào</strong>
            <div className="row">
              <button disabled={busy} onClick={bring}>{busy && !making ? 'Đang chèn chữ & kiểm tra…' : 'Chọn ảnh…'}</button>
              <span className="small muted">PNG/JPG. App chèn chữ theo thumbnail gốc và lưu thành output/thumbnail_ai_N.jpg.</span>
            </div>
            {apiOn && <div className="row">
              <button className="primary" disabled={busy} onClick={generate}>{making ? 'Đang tạo ảnh qua API…' : 'Tạo luôn bằng API'}</button>
              <span className="small muted">{making
                ? 'Có thể mất 1–3 phút. Xem tiến trình ở mục công việc; huỷ được bằng nút huỷ công việc.'
                : `Gửi prompt “Không chữ” + các ảnh ở bước 2 tới ${apiOn.model || 'model'} (Cài đặt → API tạo ảnh), rồi chèn chữ & kiểm tra như ảnh tự chọn. Tính phí theo tài khoản API của bạn.`}</span>
            </div>}
            {res && <div className="row top">
              {res.file && <img className="result" src={fileUrl(id, res.file, stamp)} />}
              <div className="grow">
                {res.note && <p className="small muted">{res.note}</p>}
                <div className={res.ok ? 'ok' : 'bad'}>{res.ok ? 'Đạt chuẩn YouTube' : 'Có lỗi bắt buộc — thử ảnh khác hoặc tạo lại'}</div>
                <ul className="report small">{res.report.map((l, i) => <li key={i}>{l}</li>)}</ul>
                {res.file && res.report.some((l) => l.includes('Vị trí chủ thể trên ảnh AI')) &&
                  <p className="small muted">App đang đoán vị trí nhân vật theo bản phác. Nếu AI vẽ nhân vật ở chỗ khác, nhờ agent khoanh lại để kiểm tra đúng chỗ (chữ có che nhân vật không, nhân vật có nổi không).</p>}
                <div className="row">
                  {res.file && <button className="primary" onClick={async () => { await api.thumb.setMain(id, res.file!); close() }}>Dùng làm thumbnail chính</button>}
                  {res.file && <AskSubject id={id} file={res.file} />}
                </div>
              </div>
            </div>}
          </div>}
        </>}
      </div>
    </div>
  )
}
