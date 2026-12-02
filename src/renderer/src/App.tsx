import { useEffect, useState } from 'react'
import Home from './pages/Home'
import NewProject from './pages/NewProject'
import ProjectView from './pages/Project'
import SettingsPage from './pages/Settings'
import { api } from './lib'

export type View = { name: 'home' } | { name: 'new' } | { name: 'settings' } | { name: 'project'; id: string }

export default function App() {
  const [view, setView] = useState<View>({ name: 'home' })
  const [needsSetup, setNeedsSetup] = useState(false)

  useEffect(() => {
    api.checks().then((c) => setNeedsSetup(c.some((x) => !x.ok && x.name !== 'Google Drive')))
  }, [view.name])

  return (
    <div className="app">
      <nav className="topbar">
        <button className="brand" onClick={() => setView({ name: 'home' })}>
          <span className="logo">▶</span> VidCC Studio
        </button>
        <div className="grow" />
        <button className="ghost" onClick={() => setView({ name: 'new' })}>+ Dự án mới</button>
        <button className={`ghost ${needsSetup ? 'warn' : ''}`} onClick={() => setView({ name: 'settings' })}>
          {needsSetup ? '⚠ Cài đặt' : 'Cài đặt'}
        </button>
      </nav>
      <main className="content">
        {view.name === 'home' && <Home open={(id) => setView({ name: 'project', id })} onNew={() => setView({ name: 'new' })} needsSetup={needsSetup} onSetup={() => setView({ name: 'settings' })} />}
        {view.name === 'new' && <NewProject onCreated={(id) => setView({ name: 'project', id })} onCancel={() => setView({ name: 'home' })} />}
        {view.name === 'settings' && <SettingsPage />}
        {view.name === 'project' && <ProjectView id={view.id} />}
      </main>
    </div>
  )
}
