import { useEffect, useState } from 'react'
import type { ChannelSummary, MusicClip, MusicClipMood, MusicGroup } from '@shared/types'
import { api, errMsg } from '../lib'

const GROUPS: [MusicGroup, string][] = [
  ['BED', 'BED · nền điều tra'], ['TEN', 'TEN · căng thẳng'], ['REV', 'REV · hé lộ'], ['AFT', 'AFT · hậu quả'], ['STING', 'STING · chuyển chương']
]
const MOODS: [MusicClipMood, string][] = [['investigation', 'Điều tra'], ['tension', 'Căng thẳng'], ['reveal', 'Hé lộ'], ['aftermath', 'Hậu quả']]

/** ⚙ Kênh → Thư viện nhạc nền: the channel's clips (<channel>/music/). The agent gives each chapter a mood and picks a
 * clip from here (toolkit/musiclib.py). Copying files into the folder by hand works too. */
export default function MusicLibrary(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [lib, setLib] = useState<{ clips: MusicClip[]; unnamed: string[]; dir: string } | null>(null)
  const [group, setGroup] = useState<MusicGroup>('BED')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => api.musicLib.list(ch.id).then(setLib).catch((e) => setErr(errMsg(e)))
  useEffect(() => { load() }, [ch.id, ch.rev])
  const act = async (fn: () => Promise<unknown>) => {
    setErr('')
    setBusy(true)
    try { await fn() } catch (e) { setErr(errMsg(e)) }
    setBusy(false)
    load()
  }
  const counts = GROUPS.map(([g]) => [g, lib?.clips.filter((c) => c.group === g).length ?? 0] as const).filter(([, n]) => n)

  return (
    <section className="card">
      <div className="ch-sec-head"><h2>Thư viện nhạc nền</h2>
        <span className="ch-info" title="Agent đọc kịch bản, gắn tâm trạng cho từng chương rồi chọn một đoạn nhạc ở đây (không lặp một đoạn ở hai chương liền nhau), thêm đoạn chuyển (STING) ở đầu chương. Thư viện trống thì dự án dùng nhạc tự soạn. Bạn cũng có thể chép file thẳng vào thư mục music của kênh, đặt tên theo dạng BED-01 Tên.mp3. Dự án đã có nhận thư viện mới khi bấm “Cập nhật theo kênh” hoặc lần mở app sau.">ⓘ</span>
        <span className="small muted">{counts.length ? counts.map(([g, n]) => `${n} ${g}`).join(' · ') : 'trống'}</span></div>

      {lib && lib.clips.length > 0 && (
        <div className="music-lib-wrap"><table className="sfx-cues small music-lib">
          <thead><tr><th>Mã</th><th>Nhóm</th><th>Tên</th><th>Tâm trạng</th><th>Tag</th><th>Lặp</th><th /></tr></thead>
          <tbody>{lib.clips.map((c) => <Row key={c.file} ch={ch} c={c} busy={busy} act={act} />)}</tbody>
        </table></div>
      )}
      {lib && lib.clips.length === 0 && <p className="small muted">Chưa có đoạn nhạc nào: các dự án của kênh dùng nhạc tự soạn.</p>}

      {lib && lib.unnamed.length > 0 && (
        <div className="banner warn small">
          File trong thư mục chưa đặt tên theo dạng <code>NHÓM-SỐ tên.mp3</code> nên agent chưa dùng được. Chọn nhóm để app đặt tên:
          {lib.unnamed.map((f) => <Adopt key={f} file={f} busy={busy} onPick={(g) => act(() => api.musicLib.adopt(ch.id, f, g))} />)}
        </div>
      )}

      <div className="row" style={{ marginTop: 8 }}>
        <select value={group} onChange={(e) => setGroup(e.target.value as MusicGroup)} title="Nhóm cho file chưa đặt tên theo dạng NHÓM-SỐ (file đã đặt đúng giữ nhóm của nó)">
          {GROUPS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}
        </select>
        <button disabled={busy} onClick={() => act(() => api.musicLib.add(ch.id, { group }))}>Thêm file nhạc…</button>
        <div className="grow" />
        <button className="ghost small" onClick={() => act(() => api.musicLib.openDir(ch.id))}>Mở thư mục</button>
      </div>
      <p className="small muted">Chọn được nhiều file một lúc; app chép vào thư mục <code>music</code> của kênh và tự đặt tên <code>NHÓM-SỐ tên.mp3</code>. Chỉ dùng nhạc bạn có quyền dùng trên YouTube.</p>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </section>
  )
}

function Row(props: { ch: ChannelSummary; c: MusicClip; busy: boolean; act: (fn: () => Promise<unknown>) => void }) {
  const { ch, c, act } = props
  const [title, setTitle] = useState(c.title)
  const [tags, setTags] = useState(c.tags.join(', '))
  const [sure, setSure] = useState(false)
  useEffect(() => { setTitle(c.title); setTags(c.tags.join(', ')) }, [c.file, c.title, c.tags.join(',')])
  const upd = (e: Parameters<typeof api.musicLib.update>[2]) => act(() => api.musicLib.update(ch.id, c.file, e))
  const saveTitle = () => { if (title.trim() !== c.title) upd({ title }) }
  const saveTags = () => {
    const t = tags.split(',').map((x) => x.trim()).filter(Boolean)
    if (t.join(',') !== c.tags.join(',')) upd({ tags: t })
  }
  return (
    <tr>
      <td className="nowrap"><strong>{c.id}</strong><div className="muted">{(c.bytes / 1e6).toFixed(1)} MB</div></td>
      <td><select value={c.group} disabled={props.busy} onChange={(e) => upd({ group: e.target.value as MusicGroup })}>
        {GROUPS.map(([g]) => <option key={g} value={g}>{g}</option>)}</select></td>
      <td><input value={title} placeholder="(không tên)" onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></td>
      <td>{c.group === 'STING' ? <span className="muted">chuyển chương</span>
        : <select value={c.mood} disabled={props.busy} onChange={(e) => upd({ mood: e.target.value as MusicClipMood })}>
            {MOODS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select>}</td>
      <td><input value={tags} placeholder="vd. synth, đông nam á" onChange={(e) => setTags(e.target.value)} onBlur={saveTags}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} /></td>
      <td>{c.group === 'STING' ? '' : <input type="checkbox" checked={c.loop} disabled={props.busy} title="Lặp lại được (có crossfade) khi chương dài hơn đoạn nhạc"
        onChange={(e) => upd({ loop: e.target.checked })} />}</td>
      <td className="music-act">
        <audio src={`vidcc://c/${ch.id}/music/${encodeURIComponent(c.file)}`} controls preload="none" />
        {sure
          ? <><button className="danger small" onClick={() => act(() => api.musicLib.remove(ch.id, c.file))}>Xoá hẳn</button>
              <button className="ghost small" onClick={() => setSure(false)}>Thôi</button></>
          : <button className="ghost small" onClick={() => setSure(true)}>Xoá</button>}
      </td>
    </tr>
  )
}

function Adopt(props: { file: string; busy: boolean; onPick: (g: MusicGroup) => void }) {
  return (
    <div className="row" style={{ marginTop: 4 }}>
      <span className="grow ellipsis">{props.file}</span>
      <select defaultValue="" disabled={props.busy} onChange={(e) => e.target.value && props.onPick(e.target.value as MusicGroup)}>
        <option value="" disabled>Chọn nhóm…</option>
        {GROUPS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}
      </select>
    </div>
  )
}
