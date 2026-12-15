import { useEffect, useState } from 'react'
import type { AudioConfig, ChannelStyle, JobInfo, MusicMood, MusicStatus, ProjectSnapshot } from '@shared/types'
import { agentRendering, ago, api, errMsg, fileUrl, fmtTime } from '../lib'
import ConfirmModal, { type ConfirmState, introOutroWarning } from './ConfirmModal'
import SfxPanel from './SfxPanel'

// The moods of each palette (the channel picks the palette and which moods it uses: channel/style/style.json "music")
const MOODS: Record<string, [MusicMood, string, string][]> = {
  chamber: [
    ['somber', 'Trầm buồn', 'Rê thứ, piano mộc và dàn dây, giai điệu thưa: mất mát, chiến tranh, chuyện buồn.'],
    ['tense', 'Căng thẳng', 'Đô thứ, tối hơn, nốt piano trầm lặp lại: xung đột, khủng hoảng.'],
    ['hopeful', 'Hy vọng', 'Fa trưởng, sáng, giai điệu piano dày hơn: phát triển, đổi mới.'],
    ['calm', 'Êm dịu', 'La thứ, rất thưa và nhẹ: kể chuyện, nghe lúc làm việc / ngủ.']
  ],
  bright: [
    ['hopeful', 'Vui tươi', 'Fa trưởng, marimba rải nhanh, bass gảy, shaker: mặc định của kênh vui.'],
    ['calm', 'Nhẹ nhàng', 'La thứ, nhịp chậm hơn, thưa: đoạn kể nhẹ.'],
    ['tense', 'Gay cấn', 'Đô thứ, nhịp nhanh nhất: một bước ngoặt.'],
    ['somber', 'Lắng', 'Rê thứ, chậm: đoạn trầm hiếm hoi.']
  ],
  ambient: [
    ['tense', 'U tối', 'Đô thứ, nền dây trầm kéo dài, không nhịp: hồi hộp, bí ẩn.'],
    ['somber', 'Trầm lắng', 'Rê thứ, nền dây chậm, nốt piano lẻ: mất mát, suy ngẫm.'],
    ['hopeful', 'Mênh mang', 'Fa trưởng, nền dây sáng, rộng: khám phá, tiến bộ.'],
    ['calm', 'Tĩnh lặng', 'La thứ, rất thưa và êm: giải thích, nghe khi ngủ.']
  ]
}

export default function AudioPanel({ snap, jobs }: { snap: ProjectSnapshot; jobs: JobInfo[] }) {
  const id = snap.summary.id
  const [cfg, setCfg] = useState<AudioConfig | null>(null)
  const [preview, setPreview] = useState<{ src: string; start: number } | null>(null)
  const [start, setStart] = useState(0)
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const running = jobs.some((j) => j.status === 'running' && j.kind !== 'upload')
  const agentRun = !!agentRendering(snap.locks)

  const [musicSt, setMusicSt] = useState<MusicStatus | null>(null)
  const [style, setStyle] = useState<ChannelStyle | null>(null)
  useEffect(() => { api.audio.get(id).then(setCfg); api.audio.style(id).then(setStyle).catch(() => setStyle(null)) }, [id, snap.summary.channel?.rev])
  // work/audio.json changed on disk (the agent set a mood, or another tab saved): follow it
  const diskKey = JSON.stringify(snap.audio)
  useEffect(() => { setCfg(snap.audio) }, [diskKey])
  // Re-check whether music.wav matches the settings when they, the plan's timing, or a job change.
  const planKey = snap.plan ? `${snap.plan.duration}|${snap.plan.chapters.map((c) => c.s).join(',')}` : ''
  const lastJob = Math.max(0, ...jobs.map((j) => j.endedAt ?? 0))
  const cfgKey = cfg ? `${cfg.mood}|${cfg.seed}|${cfg.chapter_accents}|${cfg.source}|${cfg.music}` : ''
  useEffect(() => { if (snap.plan) api.audio.musicStatus(id).then(setMusicSt) }, [id, planKey, lastJob, cfgKey])
  if (!cfg) return null

  const save = async (patch: Partial<AudioConfig>) => {
    setErr('')
    try { setCfg(await api.audio.save(id, patch)) } catch (e) { setErr(errMsg(e)) }
  }
  const run = async (fn: () => Promise<unknown>) => {
    setErr('')
    try { return await fn() } catch (e) { setErr(errMsg(e)); return null }
  }
  const listen = async (from = start) => {
    const rel = (await run(() => api.runTool(id, 'preview', from))) as string | null
    if (rel) setPreview({ src: fileUrl(id, rel, Date.now()), start: from })
  }
  const palette = String(style?.music?.palette ?? 'chamber')
  const allowed = style?.music?.moods
  const moods = (MOODS[palette] ?? MOODS.chamber).filter(([k]) => !allowed || allowed.includes(k) || cfg.mood === k)
  const chapters = snap.plan?.chapters ?? []

  return (
    <div className="page-inner audio-panel">
      <div className="card">
        <div className="row">
          <label className="check grow"><input type="checkbox" checked={cfg.music} onChange={(e) => save({ music: e.target.checked })} /> <strong>Nhạc nền</strong></label>
          <span className="small muted">Tắt thì chỉ chuẩn hoá âm lượng lời đọc ({cfg.target_lufs} LUFS).</span>
        </div>

        {cfg.music && (
          <>
            <div className="seg" style={{ margin: '12px 0' }}>
              <button className={cfg.source === 'generated' ? 'on' : ''} onClick={() => save({ source: 'generated' })}>Nhạc tự soạn</button>
              {(cfg.source === 'library' || !!musicSt?.library) &&
                <button className={cfg.source === 'library' ? 'on' : ''} onClick={() => save({ source: 'library' })}>Thư viện nhạc của kênh</button>}
              <button className={cfg.source === 'file' ? 'on' : ''} onClick={() => save({ source: 'file' })}>Bài nhạc của tôi</button>
            </div>

            {cfg.source === 'library' ? (
              <LibraryCues st={musicSt} />
            ) : cfg.source === 'generated' ? (
              <>
                <div className="moods">
                  {moods.map(([k, label, desc]) => (
                    <button key={k} className={`mood ${cfg.mood === k ? 'on' : ''}`} onClick={() => save({ mood: k })}>
                      <strong>{label}</strong><span className="small muted">{desc}</span>
                    </button>
                  ))}
                </div>
                <label className="check small"><input type="checkbox" checked={cfg.chapter_accents} onChange={(e) => save({ chapter_accents: e.target.checked })} /> {palette === 'bright' ? 'Câu marimba ngắn và nhạc dâng nhẹ ở đầu mỗi chương' : palette === 'ambient' ? 'Vài nốt piano chậm và nền dâng nhẹ ở đầu mỗi chương' : 'Câu piano ngắn và dàn dây dâng nhẹ ở đầu mỗi chương'}</label>
                <p className="small muted">Nhạc được soạn riêng cho video này bằng thuật toán (không dùng nhạc có sẵn) nên không lo bản quyền hay Content ID. Đổi tâm trạng xong, nhạc tự soạn lại khi nghe thử hoặc ghép video.</p>
                {musicSt && <MusicLine st={musicSt} />}
              </>
            ) : (
              <div className="row">
                <span className="grow ellipsis">{cfg.file || 'Chưa chọn bài'}</span>
                <button onClick={() => run(() => api.audio.pickTrack(id).then(() => api.audio.get(id).then(setCfg)))}>Chọn file nhạc…</button>
                <p className="small muted" style={{ width: '100%' }}>Bài nhạc được lặp cho đủ độ dài và mờ dần ở cuối. Hãy dùng nhạc bạn có quyền sử dụng (ví dụ YouTube Audio Library).</p>
              </div>
            )}

            <div className="grid2" style={{ marginTop: 12 }}>
              <label className="field">
                <span>Độ to nhạc so với lời đọc: {cfg.level_db} dB {cfg.level_db >= -7 ? '(to)' : cfg.level_db <= -14 ? '(rất nhẹ)' : ''}</span>
                <input type="range" min={-20} max={-4} step={1} value={cfg.level_db} onChange={(e) => setCfg({ ...cfg, level_db: Number(e.target.value) })} onMouseUp={() => save({ level_db: cfg.level_db })} onKeyUp={() => save({ level_db: cfg.level_db })} />
              </label>
              <label className="field">
                <span>Hạ nhạc khi có lời đọc: {cfg.duck_db} dB</span>
                <input type="range" min={0} max={16} step={1} value={cfg.duck_db} onChange={(e) => setCfg({ ...cfg, duck_db: Number(e.target.value) })} onMouseUp={() => save({ duck_db: cfg.duck_db })} onKeyUp={() => save({ duck_db: cfg.duck_db })} />
              </label>
            </div>
          </>
        )}

        {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}

        <div className="row" style={{ marginTop: 8 }}>
          {cfg.music && cfg.source === 'generated' && <>
            <button disabled={running || agentRun || !snap.plan} title="Soạn một bản khác cùng tâm trạng; lần ghép sau dùng bản này"
              onClick={() => run(() => api.runTool(id, 'music', 1).then(() => api.audio.get(id).then(setCfg)))}>Biến tấu khác</button>
            {cfg.seed != null && <button className="ghost" disabled={running || agentRun || !snap.plan}
              onClick={() => run(() => api.runTool(id, 'music', 0).then(() => api.audio.get(id).then(setCfg)))}>Về bản mặc định</button>}
          </>}
          <select value={start} onChange={(e) => setStart(Number(e.target.value))}>
            <option value={0}>Nghe thử từ đầu</option>
            {chapters.map((c) => <option key={c.s} value={Math.max(0, Math.floor(c.s - 3))}>Từ {fmtTime(c.s)} · {c.num} {c.title}</option>)}
          </select>
          <button disabled={running || !snap.plan} onClick={() => listen()}>▶ Nghe thử 75 giây</button>
          <div className="grow" />
          <button className="primary" disabled={running || agentRun || !snap.plan} onClick={() => {
            const go = () => run(() => api.runTool(id, 'assemble'))
            const warn = introOutroWarning(snap.summary.intro, snap.summary.outro, 'ghép video', go)
            if (warn) setConfirm(warn)
            else go()
          }}>Áp dụng: ghép lại video</button>
        </div>
        {!snap.plan && <p className="small muted">Cần có danh sách cảnh (công đoạn Kế hoạch cảnh) để nhạc theo đúng thời điểm các chương.</p>}
        {preview && (
          <div className="row" style={{ marginTop: 10 }}>
            <audio key={preview.src} src={preview.src} controls autoPlay style={{ width: '100%' }} />
            <span className="small muted">Đoạn {fmtTime(preview.start)}–{fmtTime(preview.start + 75)}, đã trộn và chuẩn hoá như bản cuối.</span>
          </div>
        )}
      </div>
      {snap.plan && <SfxPanel snap={snap} cfg={cfg} save={save} busy={running} listen={(at) => { setStart(at); listen(at) }} />}
      <p className="small muted">Khi ghép video (tab Bàn giao hoặc nút trên), âm thanh luôn đi qua bước trộn: nhạc tự hạ khi có lời, toàn bộ chuẩn hoá về {cfg.target_lufs} LUFS theo mức YouTube. Phần hình không phải render lại.</p>
      <ConfirmModal state={confirm} close={() => setConfirm(null)} />
    </div>
  )
}

const WHY: Record<MusicStatus['changed'][number], string> = {
  missing: 'chưa soạn', v: 'có thuật toán nhạc mới', palette: 'kênh đã đổi bảng âm', mood: 'đã đổi tâm trạng', seed: 'đã đổi biến tấu',
  accents: 'đã bật/tắt câu mở chương', duration: 'thời lượng video đã đổi', chapters: 'mốc chương đã đổi',
  source: 'đã đổi nguồn nhạc', cues: 'đã đổi đoạn nhạc của chương', stings: 'đã đổi nhạc chuyển chương',
  clips: 'thư viện nhạc của kênh đã đổi', settings: 'kênh đã đổi cách trộn thư viện nhạc'
}

const MOOD_VI: Record<string, string> = { investigation: 'Điều tra', tension: 'Căng thẳng', reveal: 'Hé lộ', aftermath: 'Hậu quả' }

/** source "library": which clip each chapter gets (work/music_cues.json, resolved by musiclib.py), read-only. */
function LibraryCues({ st }: { st: MusicStatus | null }) {
  const w = st?.want
  if (!w || w.source !== 'library') return <p className="small muted">Đang đọc thư viện nhạc…</p>
  if (!w.library) return <p className="small warn-text">Thư viện nhạc của kênh đang trống (thư mục <code>music</code> trong thư mục kênh): video sẽ không có nhạc nền. Bỏ file nhạc vào đó, bấm “Cập nhật theo kênh”, hoặc chọn “Nhạc tự soạn”.</p>
  return <>
    <table className="small cues">
      <thead><tr><th>Chương</th><th>Từ</th><th>Tâm trạng</th><th>Đoạn nhạc</th></tr></thead>
      <tbody>{(w.cues ?? []).map((c, i) => (
        <tr key={i}><td>{c.title || i + 1}</td><td>{fmtTime(c.s)}</td><td>{MOOD_VI[c.mood] ?? c.mood}</td><td>{c.clip ?? '—'}</td></tr>
      ))}</tbody>
    </table>
    <p className="small muted">Agent gắn tâm trạng cho từng chương và chọn đoạn nhạc ({w.library} đoạn trong thư viện kênh), không lặp cùng một đoạn ở hai chương liền nhau{w.stings?.length ? `; ${w.stings.length} đoạn chuyển chương` : ''}. Muốn đổi, nhắn cho agent.</p>
    {st && (st.fresh ? <p className="small">♪ Nhạc nền đã dựng theo bảng này.</p>
      : <p className="small warn-text">♪ Nhạc nền chưa theo bảng này ({[...new Set(st.changed.map((c) => WHY[c]))].join(', ')}): sẽ tự dựng lại khi nghe thử hoặc ghép video.</p>)}
  </>
}

/** Which score is in work/audio/music.wav, and whether it still matches the settings. */
function MusicLine({ st }: { st: MusicStatus }) {
  if (st.fresh && st.have) {
    const label = (MOODS[st.have.palette ?? 'chamber'] ?? MOODS.chamber).find(([k]) => k === st.have!.mood)?.[1] ?? st.have.mood
    return <p className="small">♪ Đang dùng: <strong>{label}</strong>, {st.have.seed === 1905 ? 'bản mặc định' : `biến tấu #${st.have.seed}`}
      {st.have.composedAt ? `, soạn ${ago(st.have.composedAt * 1000)}` : ''}.</p>
  }
  const why = [...new Set(st.changed.map((c) => WHY[c]))].join(', ')
  return <p className="small warn-text">♪ Nhạc nền chưa theo cài đặt hiện tại ({why}): sẽ tự soạn lại khi nghe thử hoặc ghép video (khoảng 20 giây cho video 45 phút).</p>
}
