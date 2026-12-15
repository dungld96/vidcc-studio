import { useEffect, useRef, useState } from 'react'
import Home from './pages/Home'
import NewProject from './pages/NewProject'
import QueueAdd from './pages/QueueAdd'
import ProjectView from './pages/Project'
import SettingsPage from './pages/Settings'
import ChannelPage, { NewChannel } from './pages/Channel'
import MusicLibraryPage from './pages/MusicLibrary'
import { api } from './lib'
import { confirmLeave } from './unsaved'
import { useChannels } from './channels'
import { useUpdate } from './components/UpdateCard'
import logo from './assets/logo.png'

export type View = { name: 'home'; notice?: string[] } | { name: 'new' } | { name: 'queue-add' } | { name: 'settings' } | { name: 'project'; id: string }
  | { name: 'channel'; id: string } | { name: 'channel-new' } | { name: 'music' }

const NEW_CHANNEL = '__new__'

export default function App() {
  const [view, setViewNow] = useState<View>({ name: 'home' })
  // leaving a page with unsaved edits (the channel page) asks first
  const setView = (v: View) => {
    if (v.name === view.name && (!('id' in v) || ('id' in view && v.id === view.id))) return
    if (confirmLeave()) setViewNow(v)
  }
  const [needsSetup, setNeedsSetup] = useState(false)
  const [saved, setSaved] = useState<string | null | undefined>(undefined)   // Settings → currentChannel
  const channels = useChannels()
  const update = useUpdate()

  useEffect(() => {
    api.checks().then((c) => setNeedsSetup(c.some((x) => !x.ok && x.name !== 'Google Drive')))
  }, [view.name])
  useEffect(() => { api.settings.get().then((s) => setSaved(s.currentChannel)) }, [])
  // "Mở Thư viện nhạc" on the channel page
  useEffect(() => { const f = () => setView({ name: 'music' }); window.addEventListener('vidcc:open-music', f); return () => window.removeEventListener('vidcc:open-music', f) })

  // The channel the app works in (3.5): the one last chosen, else the first one
  const current = channels && saved !== undefined ? (channels.find((c) => c.id === saved) ?? channels[0] ?? null) : null
  const choose = (id: string) => {
    if (!confirmLeave()) return
    if (id === NEW_CHANNEL) return setView({ name: 'channel-new' })
    setSaved(id)
    api.settings.save({ currentChannel: id })
    if (view.name !== 'home' && view.name !== 'channel') setView({ name: 'home' })
    else if (view.name === 'channel') setView({ name: 'channel', id })
  }

  return (
    <div className="app">
      <nav className="topbar">
        <button className="brand" onClick={() => setView({ name: 'home' })}>
          <img className="logo" src={logo} alt="" /> VidCC Studio
        </button>
        {channels && (
          <div className="row channel-switch">
            <span className="small muted">Kênh</span>
            <select value={current?.id ?? ''} onChange={(e) => choose(e.target.value)}>
              {!current && <option value="">— Chưa có kênh —</option>}
              {channels.map((c) => <option key={c.id} value={c.id}>{c.name}{c.status === 'draft' ? ' (nháp)' : ''}</option>)}
              <option value={NEW_CHANNEL}>+ Kênh mới…</option>
            </select>
            {current && <button className="ghost small" title="Cài đặt của kênh: tên, ngôn ngữ, intro/outro" onClick={() => setView({ name: 'channel', id: current.id })}>⚙ Kênh</button>}
          </div>
        )}
        <div className="grow" />
        {update?.status === 'ready' && (
          <button className="ghost" title="Bản mới đã tải xong: khởi động lại để cài (hoặc nó tự cài khi bạn thoát app)" onClick={() => api.update.install()}>
            ⟳ Cập nhật {update.version}
          </button>
        )}
        <button className="ghost" disabled={!current || current.status === 'draft'}
          title={!current ? 'Tạo kênh trước' : current.status === 'draft' ? 'Kênh còn là bản nháp: duyệt và kích hoạt trước' : `Dự án mới trong kênh ${current.name}`}
          onClick={() => setView({ name: 'new' })}>+ Dự án mới</button>
        <button className={`ghost ${needsSetup ? 'warn' : ''}`} onClick={() => setView({ name: 'settings' })}>
          {needsSetup ? '⚠ Cài đặt' : 'Cài đặt'}
        </button>
        <MoreMenu items={[{ label: '♪ Quản lý nhạc', title: 'Thư viện nhạc nền dùng chung cho mọi kênh', on: view.name === 'music', onClick: () => setView({ name: 'music' }) }]} />
      </nav>
      <main className="content">
        {view.name === 'home' && channels && <Home channel={current} channels={channels} open={(id) => setView({ name: 'project', id })} onNew={() => setView({ name: 'new' })}
          onQueueAdd={() => setView({ name: 'queue-add' })} onNewChannel={() => setView({ name: 'channel-new' })}
          notice={view.notice} needsSetup={needsSetup} onSetup={() => setView({ name: 'settings' })} />}
        {view.name === 'queue-add' && current && <QueueAdd channel={current} onDone={(refused) => setView({ name: 'home', notice: refused })} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'new' && current && <NewProject channel={current} onCreated={(id) => setView({ name: 'project', id })} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'settings' && <SettingsPage />}
        {view.name === 'music' && <MusicLibraryPage />}
        {view.name === 'project' && <ProjectView id={view.id} />}
        {view.name === 'channel' && <ChannelPage id={view.id} channels={channels} />}
        {view.name === 'channel-new' && <NewChannel channels={channels} onCreated={(id) => { setSaved(id); api.settings.save({ currentChannel: id }); setView({ name: 'channel', id }) }}
          onCancel={() => setView({ name: 'home' })} />}
      </main>
    </div>
  )
}

/** "⋮" after Cài đặt: the app's other screens (for now the music library). Closes on a pick, a click elsewhere or Esc. */
function MoreMenu(props: { items: { label: string; title?: string; on?: boolean; onClick: () => void }[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="ch-menu" ref={ref}>
      <button className={`ghost more-btn ${open || props.items.some((i) => i.on) ? 'on' : ''}`} aria-label="Thêm" title="Thêm" onClick={() => setOpen(!open)}>⋮</button>
      {open && <div className="ch-menu-list app-menu">
        {props.items.map((i) => (
          <button key={i.label} className={`ghost ${i.on ? 'on' : ''}`} title={i.title} onClick={() => { setOpen(false); i.onClick() }}>{i.label}</button>
        ))}
      </div>}
    </div>
  )
}
