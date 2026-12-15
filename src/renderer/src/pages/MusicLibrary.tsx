import { useEffect, useMemo, useRef, useState } from 'react'
import type { MusicClipEdit, MusicClipMood, MusicGroup, MusicLibraryState } from '@shared/types'
import { api, errMsg } from '../lib'

type Clip = MusicLibraryState['clips'][number]
export const GROUPS: [MusicGroup, string][] = [
  ['BED', 'BED · nền điều tra'], ['TEN', 'TEN · căng thẳng'], ['REV', 'REV · hé lộ'], ['AFT', 'AFT · hậu quả'], ['STING', 'STING · chuyển chương']
]
const MOODS: [MusicClipMood, string][] = [['investigation', 'Điều tra'], ['tension', 'Căng thẳng'], ['reveal', 'Hé lộ'], ['aftermath', 'Hậu quả']]
const LENGTHS: [string, string, (s: number) => boolean][] = [
  ['short', 'Dưới 10 giây', (s) => s < 10], ['mid', '10 giây – 1 phút', (s) => s >= 10 && s < 60],
  ['long', '1 – 3 phút', (s) => s >= 60 && s < 180], ['xl', 'Trên 3 phút', (s) => s >= 180]
]
const ROW = 38
const fmt = (s: number | null) => (s == null ? '…' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`)
const day = (t: number) => new Date(t).toLocaleDateString('vi-VN')
type Sort = 'id' | 'title' | 'length' | 'uses' | 'added'
const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' })

/** "⋮ → ♪ Quản lý nhạc": the app's music library (musiclibrary.ts). Every channel draws from it through the sets it picks (⚙ Kênh →
 * Âm thanh). Built for hundreds of clips: one virtualised table, filters, many-at-once edits, a player at the bottom. */
export default function MusicLibraryPage() {
  const [lib, setLib] = useState<MusicLibraryState | null>(null)
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [q, setQ] = useState('')
  const [set, setSet] = useState<string>('')          // '' all · '__unlabelled' · a set id
  const [group, setGroup] = useState('')
  const [mood, setMood] = useState('')
  const [tag, setTag] = useState('')
  const [len, setLen] = useState('')
  const [sort, setSort] = useState<{ by: Sort; desc: boolean }>({ by: 'id', desc: false })
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [last, setLast] = useState<string | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [drag, setDrag] = useState(false)

  const load = () => api.musicLib.get().then(setLib).catch((e) => setErr(errMsg(e)))
  useEffect(() => { load(); return api.onPush((ev) => { if (ev.kind === 'music-library') load() }) }, [])
  const act = async (fn: () => Promise<unknown>) => { setErr(''); try { await fn() } catch (e) { setErr(errMsg(e)) } }
  const importDone = (r: { added: number; known: number } | null) => {
    if (r) setNote(`Đã thêm ${r.added} đoạn${r.known ? `, ${r.known} đoạn đã có trong thư viện (bỏ qua)` : ''}.${r.added && lib?.analyzer ? ' App đang đo độ dài, độ to và đoán nhóm cho đoạn chưa rõ.' : ''}`)
  }

  const tags = useMemo(() => [...new Set((lib?.clips ?? []).flatMap((c) => c.tags))].sort(), [lib])
  const rows = useMemo(() => {
    if (!lib) return []
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const f = LENGTHS.find(([k]) => k === len)?.[2]
    const out = lib.clips.filter((c) =>
      (!set || (set === '__unlabelled' ? !c.group : c.sets.includes(set))) &&
      (!group || c.group === group) && (!mood || c.mood === mood) && (!tag || c.tags.includes(tag)) &&
      (!f || (c.length != null && f(c.length))) &&
      words.every((w) => `${c.id} ${c.title} ${c.origin} ${c.tags.join(' ')}`.toLowerCase().includes(w)))
    const key = (c: Clip): string | number => sort.by === 'title' ? c.title.toLowerCase() : sort.by === 'length' ? c.length ?? 0
      : sort.by === 'uses' ? c.uses.length : sort.by === 'added' ? c.addedAt : (c.group ? `${c.group}-${String(c.num).padStart(4, '0')}` : `~${c.title}`)
    out.sort((a, b) => {
      const x = key(a), y = key(b)
      return (typeof x === 'string' && typeof y === 'string' ? collator.compare(x, y) : x < y ? -1 : x > y ? 1 : 0) * (sort.desc ? -1 : 1)
    })
    return out
  }, [lib, q, set, group, mood, tag, len, sort])
  const selected = rows.filter((c) => sel.has(c.uid))
  const setName = (id: string) => lib?.sets.find((s) => s.id === id)?.name ?? id

  // a click selects (shift: a range, ctrl/⌘: one more) and plays
  const click = (c: Clip, e: React.MouseEvent) => {
    const next = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? sel : [])
    if (e.shiftKey && last) {
      const a = rows.findIndex((x) => x.uid === last), b = rows.findIndex((x) => x.uid === c.uid)
      for (const x of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x.uid)
    } else if (next.has(c.uid) && (e.ctrlKey || e.metaKey)) next.delete(c.uid)
    else next.add(c.uid)
    setSel(next)
    setLast(c.uid)
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) setPlaying(c.uid)
  }
  const toggle = (uid: string) => { const n = new Set(sel); if (n.has(uid)) n.delete(uid); else n.add(uid); setSel(n); setLast(uid) }
  const edit = (uids: string[], e: MusicClipEdit) => act(() => api.musicLib.update(uids, e))

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDrag(false)
    const paths = [...e.dataTransfer.files].map((f) => api.musicLib.pathOf(f)).filter(Boolean)
    if (paths.length) act(async () => importDone(await api.musicLib.import(paths, 'files', set && set !== '__unlabelled' ? [set] : undefined)))
  }

  if (!lib) return <div className="page">{err && <div className="banner error">{err}</div>}</div>
  const unlabelled = lib.clips.filter((c) => !c.group).length
  const playIdx = rows.findIndex((c) => c.uid === playing)
  const now = lib.clips.find((c) => c.uid === playing)
  const head = (by: Sort, label: string) => (
    <span className="sortable" onClick={() => setSort({ by, desc: sort.by === by ? !sort.desc : by === 'uses' || by === 'added' })}>
      {label}{sort.by === by ? (sort.desc ? ' ▾' : ' ▴') : ''}</span>
  )

  return (
    <div className={`page music-page ${drag ? 'dragging' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false) }} onDrop={onDrop}>
      <div className="row ml-head">
        <h1 className="grow">Thư viện nhạc <span className="small muted">{lib.clips.length} đoạn · dùng chung cho mọi kênh</span></h1>
        <button onClick={() => act(async () => importDone(await api.musicLib.import(null, 'files', set && set !== '__unlabelled' ? [set] : undefined)))}>Nhập file…</button>
        <button onClick={() => act(async () => importDone(await api.musicLib.import(null, 'folder', set && set !== '__unlabelled' ? [set] : undefined)))}>Nhập thư mục…</button>
        <button className="ghost small" onClick={() => act(() => api.musicLib.openDir())}>Mở thư mục</button>
      </div>
      <p className="small muted">Kéo thả file hoặc cả thư mục vào đây để nhập. Tên dạng <code>TEN-01 Money Trail.mp3</code> được hiểu luôn; đoạn chưa rõ nhóm có đề xuất để bạn duyệt. Mỗi kênh chọn bộ nhạc nó dùng ở ⚙ Kênh → Âm thanh.</p>
      {!lib.analyzer && lib.clips.some((c) => c.length == null) && <div className="banner warn small">Chưa cài bộ công cụ Python (Cài đặt → Cài bộ công cụ): app chỉ đọc được tên file, chưa đo độ dài, độ to và chưa đề xuất nhóm. Cài xong, mở lại app để đo.</div>}
      {lib.importing && <div className="banner small">Đang đo và gắn nhãn: {lib.importing.done}/{lib.importing.total} đoạn…</div>}
      {note && <div className="banner ok small" onClick={() => setNote('')}>{note}</div>}
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}

      <div className="ml-body">
        <aside className="ml-sets">
          <SetItem name="Tất cả" n={lib.clips.length} on={set === ''} onClick={() => setSet('')} />
          {unlabelled > 0 && <SetItem name="Chưa phân nhóm" n={unlabelled} on={set === '__unlabelled'} warn onClick={() => setSet('__unlabelled')} />}
          <div className="small muted" style={{ margin: '10px 0 4px' }}>Bộ nhạc</div>
          {lib.sets.map((s) => (
            <SetItem key={s.id} name={s.name} n={lib.clips.filter((c) => c.sets.includes(s.id)).length} on={set === s.id} onClick={() => setSet(s.id)}
              onRename={(name) => act(() => api.musicLib.renameSet(s.id, name))}
              onDelete={() => { if (confirm(`Xoá bộ “${s.name}”? Các đoạn nhạc vẫn ở lại thư viện; kênh đang dùng bộ này sẽ thôi dùng.`)) act(async () => { await api.musicLib.deleteSet(s.id); if (set === s.id) setSet('') }) }} />
          ))}
          <NewSet onCreate={(name) => act(async () => { const s = await api.musicLib.createSet(name); setSet(s.id) })} />
        </aside>

        <section className="ml-main">
          <div className="row ml-filters">
            <input className="grow" placeholder="Tìm theo tên, mã, tag…" value={q} onChange={(e) => setQ(e.target.value)} />
            <select value={group} onChange={(e) => setGroup(e.target.value)}><option value="">Mọi nhóm</option>{GROUPS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}</select>
            <select value={mood} onChange={(e) => setMood(e.target.value)}><option value="">Mọi tâm trạng</option>{MOODS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select>
            <select value={tag} onChange={(e) => setTag(e.target.value)}><option value="">Mọi tag</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>
            <select value={len} onChange={(e) => setLen(e.target.value)}><option value="">Mọi độ dài</option>{LENGTHS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </div>
          {selected.length > 0 && <Bulk lib={lib} n={selected.length} edit={(e) => edit(selected.map((c) => c.uid), e)}
            suggestions={selected.filter((c) => !c.group && c.suggest).length}
            onClear={() => setSel(new Set())}
            onDelete={() => { if (confirm(`Xoá hẳn ${selected.length} đoạn nhạc khỏi thư viện? Video đã làm không bị ảnh hưởng.`)) act(async () => { await api.musicLib.remove(selected.map((c) => c.uid)); setSel(new Set()) }) }} />}

          <div className="ml-table">
            <div className="ml-row ml-th">
              <input type="checkbox" checked={rows.length > 0 && selected.length === rows.length}
                onChange={(e) => setSel(new Set(e.target.checked ? rows.map((c) => c.uid) : []))} title="Chọn tất cả đoạn đang lọc" />
              <span />{head('id', 'Mã')}{head('title', 'Tên')}<span>Nhóm</span><span>Tâm trạng</span><span>Tag</span>
              {head('length', 'Dài')}<span>Lặp</span><span>Bộ</span>{head('uses', 'Đã dùng')}
            </div>
            <Virtual rows={rows} render={(c) => (
              <ClipRow key={c.uid} c={c} sel={sel.has(c.uid)} playing={c.uid === playing} setName={setName}
                onClick={(e) => click(c, e)} onToggle={() => toggle(c.uid)} edit={(e) => edit([c.uid], e)} />
            )} />
            {rows.length === 0 && <p className="small muted" style={{ padding: 12 }}>{lib.clips.length ? 'Không có đoạn nào khớp bộ lọc.' : 'Thư viện trống: kéo thả file hoặc thư mục nhạc vào đây.'}</p>}
          </div>
        </section>
      </div>

      <div className="ml-player">
        <button className="ghost small" disabled={playIdx <= 0} onClick={() => setPlaying(rows[playIdx - 1]?.uid ?? null)}>⏮</button>
        <button className="ghost small" disabled={playIdx < 0 || playIdx >= rows.length - 1} onClick={() => setPlaying(rows[playIdx + 1]?.uid ?? null)}>⏭</button>
        <span className="ellipsis ml-now">{now ? <><strong>{now.id || 'chưa nhóm'}</strong> {now.title} <span className="muted">· {fmt(now.length)}</span></> : <span className="muted">Bấm vào một dòng để nghe</span>}</span>
        <audio key={playing ?? ''} src={now ? `vidcc://m/${now.uid}${now.ext}` : undefined} controls autoPlay={!!now} />
      </div>
    </div>
  )
}

/** Only the rows in view are drawn: hundreds of clips scroll smoothly. */
function Virtual(props: { rows: Clip[]; render: (c: Clip) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [h, setH] = useState(600)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const first = Math.max(0, Math.floor(top / ROW) - 8)
  const count = Math.ceil(h / ROW) + 16
  return (
    <div className="ml-scroll" ref={ref} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ height: props.rows.length * ROW, position: 'relative' }}>
        <div style={{ position: 'absolute', top: first * ROW, left: 0, right: 0 }}>{props.rows.slice(first, first + count).map(props.render)}</div>
      </div>
    </div>
  )
}

function ClipRow(props: { c: Clip; sel: boolean; playing: boolean; setName: (id: string) => string; onClick: (e: React.MouseEvent) => void; onToggle: () => void; edit: (e: MusicClipEdit) => void }) {
  const { c, edit } = props
  const [title, setTitle] = useState(c.title)
  const [tags, setTags] = useState(c.tags.join(', '))
  useEffect(() => { setTitle(c.title); setTags(c.tags.join(', ')) }, [c.title, c.tags.join(',')])
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur() }
  return (
    <div className={`ml-row ${props.sel ? 'sel' : ''} ${props.playing ? 'playing' : ''}`} onClick={props.onClick} title={c.origin}>
      <input type="checkbox" checked={props.sel} onClick={stop} onChange={props.onToggle} />
      <span>{props.playing ? '♪' : ''}</span>
      <span className="nowrap"><strong>{c.id || '—'}</strong></span>
      <input value={title} placeholder="(không tên)" onClick={stop} onChange={(e) => setTitle(e.target.value)} onKeyDown={blurOnEnter}
        onBlur={() => { if (title.trim() !== c.title) edit({ title }) }} />
      {c.group
        ? <select value={c.group} onClick={stop} onChange={(e) => edit({ group: e.target.value as MusicGroup })}>{GROUPS.map(([g]) => <option key={g} value={g}>{g}</option>)}</select>
        : c.suggest
          ? <span className="ml-suggest" onClick={stop}><button className="small" title={`Đề xuất: ${c.suggest.why}`} onClick={() => edit({ acceptSuggestion: true })}>✓ {c.suggest.group}?</button>
              <select value="" onChange={(e) => e.target.value && edit({ group: e.target.value as MusicGroup })}><option value="">…</option>{GROUPS.map(([g]) => <option key={g} value={g}>{g}</option>)}</select></span>
          : <select value="" onClick={stop} onChange={(e) => e.target.value && edit({ group: e.target.value as MusicGroup })}><option value="">Chọn nhóm</option>{GROUPS.map(([g]) => <option key={g} value={g}>{g}</option>)}</select>}
      {c.group === 'STING' ? <span className="muted small">chuyển chương</span>
        : <select value={c.mood} onClick={stop} onChange={(e) => edit({ mood: e.target.value as MusicClipMood })}>{MOODS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select>}
      <input value={tags} placeholder="tag, tag" onClick={stop} onChange={(e) => setTags(e.target.value)} onKeyDown={blurOnEnter}
        onBlur={() => { const t = tags.split(',').map((x) => x.trim()).filter(Boolean); if (t.join(',') !== c.tags.join(',')) edit({ tags: t }) }} />
      <span className="nowrap" title={c.lufs != null ? `${c.lufs.toFixed(1)} LUFS` : ''}>{fmt(c.length)}</span>
      {c.group === 'STING' ? <span /> : <input type="checkbox" checked={c.loop} onClick={stop} onChange={(e) => edit({ loop: e.target.checked })} title="Lặp lại được (crossfade) khi chương dài hơn đoạn nhạc" />}
      <span className="ellipsis small" title={c.sets.map(props.setName).join(', ')}>{c.sets.map(props.setName).join(', ')}</span>
      <span className="small nowrap" title={c.uses.map((u) => `${u.name} (${day(u.at)})`).join('\n')}>{c.uses.length ? `${c.uses.length} video · ${day(c.uses[0].at)}` : <span className="muted">chưa dùng</span>}</span>
    </div>
  )
}

function Bulk(props: { lib: MusicLibraryState; n: number; suggestions: number; edit: (e: MusicClipEdit) => void; onClear: () => void; onDelete: () => void }) {
  const [t, setT] = useState('')
  const pick = (fn: (v: string) => void) => (e: React.ChangeEvent<HTMLSelectElement>) => { if (e.target.value) fn(e.target.value); e.target.value = '' }
  const tagList = () => t.split(',').map((x) => x.trim()).filter(Boolean)
  return (
    <div className="row ml-bulk small">
      <strong>{props.n} đã chọn</strong>
      <select defaultValue="" onChange={pick((v) => props.edit({ group: v as MusicGroup }))}><option value="">Đổi nhóm…</option>{GROUPS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}</select>
      <select defaultValue="" onChange={pick((v) => props.edit({ mood: v as MusicClipMood }))}><option value="">Tâm trạng…</option>{MOODS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select>
      <input placeholder="tag, tag" value={t} onChange={(e) => setT(e.target.value)} style={{ width: 120 }} />
      <button className="small" disabled={!t.trim()} onClick={() => { props.edit({ addTags: tagList() }); setT('') }}>+ Tag</button>
      <button className="small ghost" disabled={!t.trim()} onClick={() => { props.edit({ removeTags: tagList() }); setT('') }}>− Tag</button>
      <select defaultValue="" onChange={pick((v) => props.edit({ addSets: [v] }))}><option value="">Thêm vào bộ…</option>{props.lib.sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <select defaultValue="" onChange={pick((v) => props.edit({ removeSets: [v] }))}><option value="">Bỏ khỏi bộ…</option>{props.lib.sets.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      {props.suggestions > 0 && <button className="small" onClick={() => props.edit({ acceptSuggestion: true })}>✓ Nhận {props.suggestions} đề xuất nhóm</button>}
      <div className="grow" />
      <button className="small danger" onClick={props.onDelete}>Xoá</button>
      <button className="small ghost" onClick={props.onClear}>Bỏ chọn</button>
    </div>
  )
}

function SetItem(props: { name: string; n: number; on: boolean; warn?: boolean; onClick: () => void; onRename?: (n: string) => void; onDelete?: () => void }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(props.name)
  if (editing) return (
    <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { setEditing(false); if (v.trim() && v !== props.name) props.onRename?.(v) }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(props.name); setEditing(false) } }} />
  )
  return (
    <div className={`ml-set ${props.on ? 'on' : ''} ${props.warn ? 'warn-text' : ''}`} onClick={props.onClick}>
      <span className="grow ellipsis">{props.name}</span><span className="muted small">{props.n}</span>
      {props.onRename && <button className="ghost tiny" title="Đổi tên" onClick={(e) => { e.stopPropagation(); setV(props.name); setEditing(true) }}>✎</button>}
      {props.onDelete && <button className="ghost tiny" title="Xoá bộ (các đoạn nhạc vẫn ở lại)" onClick={(e) => { e.stopPropagation(); props.onDelete!() }}>×</button>}
    </div>
  )
}

function NewSet(props: { onCreate: (name: string) => void }) {
  const [v, setV] = useState('')
  return (
    <div className="row" style={{ marginTop: 6 }}>
      <input className="grow" placeholder="Bộ mới, vd. Điều tra tối" value={v} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { props.onCreate(v); setV('') } }} />
      <button className="small" disabled={!v.trim()} onClick={() => { props.onCreate(v); setV('') }}>+</button>
    </div>
  )
}
