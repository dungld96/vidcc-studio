import { useEffect, useState } from 'react'
import Home from './pages/Home'
import NewProject from './pages/NewProject'
import QueueAdd from './pages/QueueAdd'
import ProjectView from './pages/Project'
import SettingsPage from './pages/Settings'
import { api } from './lib'
import { useUpdate } from './components/UpdateCard'
import logo from './assets/logo.png'

export type View = { name: 'home'; notice?: string[] } | { name: 'new' } | { name: 'queue-add' } | { name: 'settings' } | { name: 'project'; id: string }

export default function App() {
  const [view, setView] = useState<View>({ name: 'home' })
  const [needsSetup, setNeedsSetup] = useState(false)
  const update = useUpdate()

  useEffect(() => {
    api.checks().then((c) => setNeedsSetup(c.some((x) => !x.ok && x.name !== 'Google Drive')))
  }, [view.name])

  return (
    <div className="app">
      <nav className="topbar">
        <button className="brand" onClick={() => setView({ name: 'home' })}>
          <img className="logo" src={logo} alt="" /> VidCC Studio
        </button>
        <div className="grow" />
        {update?.status === 'ready' && (
          <button className="ghost" title="Bản mới đã tải xong: khởi động lại để cài (hoặc nó tự cài khi bạn thoát app)" onClick={() => api.update.install()}>
            ⟳ Cập nhật {update.version}
          </button>
        )}
        <button className="ghost" onClick={() => setView({ name: 'new' })}>+ Dự án mới</button>
        <button className={`ghost ${needsSetup ? 'warn' : ''}`} onClick={() => setView({ name: 'settings' })}>
          {needsSetup ? '⚠ Cài đặt' : 'Cài đặt'}
        </button>
      </nav>
      <main className="content">
        {view.name === 'home' && <Home open={(id) => setView({ name: 'project', id })} onNew={() => setView({ name: 'new' })} onQueueAdd={() => setView({ name: 'queue-add' })}
          notice={view.notice} needsSetup={needsSetup} onSetup={() => setView({ name: 'settings' })} />}
        {view.name === 'queue-add' && <QueueAdd onDone={(refused) => setView({ name: 'home', notice: refused })} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'new' && <NewProject onCreated={(id) => setView({ name: 'project', id })} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'settings' && <SettingsPage />}
        {view.name === 'project' && <ProjectView id={view.id} />}
      </main>
    </div>
  )
}
