import { useEffect, useState } from 'react'
import type { AudioConfig, ProjectSnapshot, SfxCue, SfxEdit, SfxSound, SfxState } from '@shared/types'
import { api, errMsg, fmtTime } from '../lib'
import { soundName } from '../sounds'

const WHERE: Record<string, string> = { opening: 'tiêu đề mở đầu', chapter: 'thẻ chương', map: 'bản đồ', label: 'nhãn tên' }

/** Sound effects in the Audio tab (1.9): what the channel decides, the project's switch, every cue (the automatic
 * accents can be muted; cues can be added, moved, made louder or softer, locked). Edits go through sfx.py --by human. */
export default function SfxPanel(props: { snap: ProjectSnapshot; cfg: AudioConfig; save: (p: Partial<AudioConfig>) => void; busy: boolean;
  listen: (at: number) => void }) {
  const id = props.snap.summary.id
  const [st, setSt] = useState<SfxState | null>(null)
  const [err, setErr] = useState('')
  const [add, setAdd] = useState<{ sound: string; at: string; dur: string }>({ sound: '', at: '', dur: '15' })
  const planKey = props.snap.plan ? `${props.snap.plan.duration}|${props.snap.plan.chapters.length}` : ''
  const load = () => api.audio.sfx(id).then(setSt).catch((e) => setErr(errMsg(e)))
  useEffect(() => { load() }, [id, planKey, props.cfg.sfx])
  if (!st) return err ? <div className="banner error">{err}</div> : null
  const s = st.style
  if (!s) return null
  const ed = async (e: SfxEdit) => {
    setErr('')
    try { setSt(await api.audio.sfxEdit(id, e)) } catch (x) { setErr(errMsg(x)) }
  }
  const named = (n: string) => { const x = st.sounds.find((y) => y.name === n); return x && x.kind && x.kind !== 'made' ? `${x.title || x.what} (${n})` : soundName(n) }
  const allowed = st.sounds.filter((x) => (x.kind && x.kind !== 'made' ? true : s.sounds.includes(x.name)) && (!x.bed || s.ambience))
  const fetched = st.sounds.filter((x) => x.kind === 'download')
  const pick = st.sounds.find((x) => x.name === add.sound)
  const doAdd = () => {
    const at = Number(parseAt(add.at).replace(',', '.'))
    if (!add.sound || !Number.isFinite(at)) return setErr('Chọn âm và thời điểm (giây, hoặc phút:giây)')
    ed({ op: 'add', sound: add.sound, at, dur: pick?.bed ? Number(add.dur) || 15 : null })
  }
  const parseAt = (v: string) => {
    const m = v.match(/^(\d+):(\d{1,2}(?:[.,]\d+)?)$/)
    return m ? String(Number(m[1]) * 60 + Number(m[2].replace(',', '.'))) : v
  }
  const accents = Object.entries(s.accents ?? {}).filter(([, v]) => v)

  return (
    <div className="card sfx-panel">
      <div className="row">
        <label className="check grow">
          <input type="checkbox" disabled={!s.enabled} checked={s.enabled && props.cfg.sfx !== false} onChange={(e) => props.save({ sfx: e.target.checked })} />
          <strong>Sound effect</strong>
        </label>
        <span className="small muted">{!s.enabled ? 'Kênh đang tắt sound effect (⚙ Kênh → Phong cách sản xuất).'
          : `Theo phong cách kênh: ${accents.length ? accents.map(([k, v]) => `${named(v as string)} ở ${WHERE[k] ?? k}`).join(', ') : 'không có âm nhấn tự động'}; tối đa ${s.max_per_minute} âm nhấn mỗi phút${s.ambience ? ', có âm nền' : ''}${s.online?.enabled ? ', agent được tải âm trên mạng' : ''}.`}</span>
      </div>
      {st.active && <>
        {st.problems.length > 0 && <ul className="small report">{st.problems.map((p, i) => <li key={i} className={p.hard ? 'bad' : ''}>{p.hard ? '✗' : '!'} {p.text}</li>)}</ul>}
        <table className="sfx-cues small">
          <thead><tr><th>Lúc</th><th>Âm</th><th>Độ to</th><th>Ai đặt</th><th /></tr></thead>
          <tbody>
            {st.cues.length === 0 && <tr><td colSpan={5} className="muted">Chưa có sound effect nào.</td></tr>}
            {st.cues.map((c) => <CueRow key={c.id} c={c} ed={ed} listen={props.listen} busy={props.busy} name={named(c.sound)} />)}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8 }}>
          <select value={add.sound} onChange={(e) => setAdd({ ...add, sound: e.target.value })}>
            <option value="">+ Thêm âm…</option>
            {allowed.map((x) => <option key={x.name} value={x.name}>{named(x.name)}{x.bed ? ' · nền' : ''}</option>)}
          </select>
          <input style={{ width: 110 }} placeholder="lúc (m:ss)" value={add.at} onChange={(e) => setAdd({ ...add, at: e.target.value })} onBlur={(e) => setAdd({ ...add, at: parseAt(e.target.value) })} />
          {pick?.bed && <input style={{ width: 90 }} placeholder="dài (giây)" value={add.dur} onChange={(e) => setAdd({ ...add, dur: e.target.value })} />}
          <button disabled={!add.sound || !add.at} onClick={doAdd}>Thêm</button>
        </div>
        {fetched.length > 0 && <Fetched id={id} list={fetched} />}
        <p className="small muted">Âm nhấn tự động đi theo danh sách cảnh; tắt riêng từng cái được. Âm bạn thêm, sửa hoặc khoá là của bạn: agent không đổi. Âm nền tự hạ khi có lời đọc như nhạc. Sửa xong bấm “Áp dụng: ghép lại video” (không phải render lại hình).</p>
      </>}
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </div>
  )
}

const LIC: Record<string, string> = { cc0: 'CC0', pd: 'Public domain', 'cc-by': 'CC BY', 'cc-by-sa': 'CC BY-SA', own: 'Của kênh' }

/** Sounds the agent fetched for this video (Commons / Freesound): their licence and credit, kept for the channel on a click. */
function Fetched({ id, list }: { id: string; list: SfxSound[] }) {
  const [done, setDone] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const keep = async (name: string) => {
    setErr('')
    try { const e = await api.sfxLib.promote(id, name.slice(3)); setDone({ ...done, [name]: `lib:${e.id}` }) } catch (x) { setErr(errMsg(x)) }
  }
  return (
    <div className="sfx-fetched small">
      <strong>Âm tải trên mạng cho video này</strong>
      <ul>{list.map((x) => (
        <li key={x.name}>
          <span>{x.title || x.what} ({x.name}) · {x.source} · {LIC[x.license ?? ''] ?? x.license}</span>
          {x.page && <a href={x.page} target="_blank" rel="noreferrer"> nguồn</a>}
          {x.credit && <div className="muted">Ghi công trong mô tả: {x.credit}</div>}
          {done[x.name] ? <span className="muted"> · đã lưu ({done[x.name]})</span>
            : <button className="ghost small" onClick={() => keep(x.name)}>Lưu vào thư viện kênh</button>}
        </li>
      ))}</ul>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </div>
  )
}

function CueRow({ c, ed, listen, busy, name }: { c: SfxCue; ed: (e: SfxEdit) => void; listen: (at: number) => void; busy: boolean; name: string }) {
  const [gain, setGain] = useState(c.gain_db)
  useEffect(() => setGain(c.gain_db), [c.gain_db])
  const auto = c.by === 'auto'
  return (
    <tr className={c.muted ? 'muted' : ''}>
      <td>{fmtTime(c.t)}{c.dur ? ` · ${Math.round(c.dur)} s` : ''}</td>
      <td title={c.note || ''}>{name}{c.note ? <span className="muted"> · {c.note}</span> : null}</td>
      <td>{auto ? '' : <input type="range" min={-12} max={12} step={1} value={gain} title={`${gain > 0 ? '+' : ''}${gain} dB`}
        onChange={(e) => setGain(Number(e.target.value))} onMouseUp={() => ed({ op: 'set', cue: c.id, gain })} onKeyUp={() => ed({ op: 'set', cue: c.id, gain })} />}</td>
      <td>{auto ? 'Kênh (tự động)' : c.by === 'human' ? 'Bạn' : 'Agent'}{c.locked ? ' 🔒' : ''}</td>
      <td className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="ghost small" disabled={busy} onClick={() => listen(Math.max(0, Math.floor(c.t - 5)))}>▶</button>
        {auto
          ? <button className="ghost small" onClick={() => ed({ op: c.muted ? 'unmute' : 'mute', cue: c.id })}>{c.muted ? 'Bật lại' : 'Tắt'}</button>
          : <>
            <button className="ghost small" onClick={() => ed({ op: 'set', cue: c.id, lock: !c.locked })}>{c.locked ? 'Mở khoá' : 'Khoá'}</button>
            <button className="ghost small" onClick={() => ed({ op: 'remove', cue: c.id })}>Xoá</button>
          </>}
      </td>
    </tr>
  )
}
