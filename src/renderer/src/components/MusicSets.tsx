import { useEffect, useState } from 'react'
import type { ChannelSummary, MusicLibraryState } from '@shared/types'
import { api, errMsg } from '../lib'

/** Opens the "Thư viện nhạc" screen (App listens). */
export const openMusicLibrary = () => window.dispatchEvent(new CustomEvent('vidcc:open-music'))

/** ⚙ Kênh → Âm thanh: which sets of the app's music library this channel's videos draw from. The clips themselves are
 * managed on the "Thư viện nhạc" screen; the volume is the channel's audio defaults above. */
export default function MusicSets(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [lib, setLib] = useState<MusicLibraryState | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    const load = () => api.musicLib.get().then(setLib).catch((e) => setErr(errMsg(e)))
    load()
    return api.onPush((ev) => { if (ev.kind === 'music-library') load() })
  }, [])
  const chosen = ch.musicSets ?? []
  const save = (sets: string[]) => api.musicLib.channelSets(ch.id, sets).catch((e) => setErr(errMsg(e)))
  const toggle = (id: string, on: boolean) => save(on ? [...chosen.filter((s) => s !== '*'), id] : chosen.filter((s) => s !== id))
  const usable = (set: string) => (lib?.clips ?? []).filter((c) => c.group && (set === '*' || c.sets.includes(set))).length
  const total = new Set((lib?.clips ?? []).filter((c) => c.group && (chosen.includes('*') || c.sets.some((s) => chosen.includes(s)))).map((c) => c.uid)).size

  return (
    <section className="card">
      <div className="ch-sec-head"><h2>Nhạc nền từ thư viện</h2>
        <span className="ch-info" title="Agent đọc kịch bản, gắn tâm trạng cho từng chương rồi chọn một đoạn nhạc trong các bộ kênh dùng (ưu tiên đoạn ít dùng, không lặp một đoạn ở hai chương liền nhau), thêm đoạn chuyển STING ở đầu chương. Không chọn bộ nào thì video dùng nhạc tự soạn. Dự án đã có nhận thay đổi khi bấm “Cập nhật theo kênh” hoặc lần mở app sau.">ⓘ</span>
        <span className="small muted">{chosen.length ? `${total} đoạn dùng được` : 'không dùng: nhạc tự soạn'}</span>
        <div className="grow" />
        <button className="ghost small" onClick={openMusicLibrary}>Mở Thư viện nhạc</button>
      </div>
      {lib && (
        <div className="music-sets">
          <label className="check small"><input type="checkbox" checked={chosen.includes('*')} onChange={(e) => save(e.target.checked ? ['*'] : [])} />
            <strong>Toàn bộ thư viện</strong> <span className="muted">({usable('*')} đoạn)</span></label>
          {lib.sets.map((s) => (
            <label key={s.id} className="check small"><input type="checkbox" disabled={chosen.includes('*')} checked={chosen.includes('*') || chosen.includes(s.id)}
              onChange={(e) => toggle(s.id, e.target.checked)} /> {s.name} <span className="muted">({usable(s.id)} đoạn)</span></label>
          ))}
          {!lib.sets.length && <p className="small muted">Chưa có bộ nhạc nào. Mở Thư viện nhạc để nhập nhạc và chia bộ, hoặc chọn “Toàn bộ thư viện”.</p>}
        </div>
      )}
      <p className="small muted">Độ to của nhạc so với lời đọc là mục “Nhạc nền” ở tab Âm thanh của kênh (vd. -12 dB và hạ thêm 8 dB khi có lời đọc: nhạc thấp hơn giọng khoảng 20 dB).</p>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </section>
  )
}
