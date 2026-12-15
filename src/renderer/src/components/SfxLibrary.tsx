import { useEffect, useState } from 'react'
import type { ChannelSummary, SfxLibEntry } from '@shared/types'
import { api, errMsg } from '../lib'

const LIC: Record<string, string> = { cc0: 'CC0', pd: 'Public domain', 'cc-by': 'CC BY', 'cc-by-sa': 'CC BY-SA', own: 'Của kênh' }

/** ⚙ Kênh → Thư viện sound effect (1.9): the human's own files and sounds kept from earlier videos. New projects copy it;
 * existing ones take it with "Cập nhật theo kênh". */
export default function SfxLibrary(props: { channel: ChannelSummary }) {
  const ch = props.channel
  const [list, setList] = useState<SfxLibEntry[] | null>(null)
  const [form, setForm] = useState({ name: '', what: '', bed: false })
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const load = () => api.sfxLib.list(ch.id).then(setList).catch((e) => setErr(errMsg(e)))
  useEffect(() => { load() }, [ch.id, ch.rev])
  const add = async () => {
    setErr('')
    try { if (await api.sfxLib.add(ch.id, form)) { setForm({ name: '', what: '', bed: false }); load() } } catch (e) { setErr(errMsg(e)) }
  }
  // many files or whole folders: each takes its file name; the description and "Âm nền" apply to all of them
  const addMany = async (how: 'files' | 'folder') => {
    setErr(''); setNote('')
    try {
      const r = await api.sfxLib.addMany(ch.id, how, { what: form.what, bed: form.bed })
      if (!r) return
      setForm({ name: '', what: '', bed: false }); load()
      setNote(`Đã thêm ${r.added} âm${r.known ? `, bỏ qua ${r.known} file đã có trong thư viện` : ''}.`)
    } catch (e) { setErr(errMsg(e)) }
  }
  return (
    <section className="card">
      <div className="ch-sec-head"><h2>Thư viện âm của kênh</h2>
        <span className="ch-info" title="File của bạn và âm agent đã tải cho video trước (bấm “Lưu vào thư viện kênh” ở tab Âm thanh của dự án). Agent dùng được trong mọi dự án của kênh. Dự án đã có nhận thư viện mới khi bấm “Cập nhật theo kênh”.">ⓘ</span>
        <span className="small muted">thêm / xoá có hiệu lực ngay</span></div>
      {list && list.length > 0 && (
        <table className="sfx-cues small">
          <thead><tr><th>Tên</th><th>Loại</th><th>Nguồn · giấy phép</th><th /></tr></thead>
          <tbody>{list.map((e) => (
            <tr key={e.id}>
              <td title={e.what}>lib:{e.id} · {e.name}<div className="muted">{e.what}</div></td>
              <td>{e.bed ? 'Nền' : 'Nhấn'}</td>
              <td>{e.source === 'channel' ? 'File của bạn' : e.source}{e.author ? ` · ${e.author}` : ''} · {LIC[e.license] ?? e.license}</td>
              <td className="row" style={{ justifyContent: 'flex-end' }}>
                <audio src={`vidcc://c/${ch.id}/sfx/${encodeURIComponent(e.file)}`} controls preload="none" style={{ height: 28, width: 180 }} />
                <button className="ghost small" onClick={() => api.sfxLib.remove(ch.id, e.id).then(load).catch((x) => setErr(errMsg(x)))}>Xoá</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {list && list.length === 0 && <p className="small muted">Chưa có âm nào.</p>}
      <div className="row" style={{ marginTop: 8 }}>
        <input placeholder="Tên ngắn (vd. chuông chùa)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="grow" placeholder="Mô tả cho agent: âm gì, dùng khi nào" value={form.what} onChange={(e) => setForm({ ...form, what: e.target.value })} />
        <label className="check small"><input type="checkbox" checked={form.bed} onChange={(e) => setForm({ ...form, bed: e.target.checked })} /> Âm nền (lặp được)</label>
        <button disabled={!form.name.trim()} onClick={add}>Thêm file…</button>
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="ghost" onClick={() => addMany('files')}>Thêm nhiều file…</button>
        <button className="ghost" onClick={() => addMany('folder')}>Thêm cả thư mục…</button>
        <span className="small muted">Tên lấy từ tên file (để agent hiểu, đặt tên file rõ nghĩa, vd. <code>chuong_chua.wav</code>). Mô tả và “Âm nền” ở trên áp cho tất cả; file trùng nội dung được bỏ qua; tối đa 300 file mỗi lần.</span>
      </div>
      <p className="small muted">Chỉ thêm âm bạn có quyền dùng trên YouTube.</p>
      {note && <div className="banner ok-banner" onClick={() => setNote('')}>{note}</div>}
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </section>
  )
}
