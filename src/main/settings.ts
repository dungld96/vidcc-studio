import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from '@shared/types'

const file = () => join(app.getPath('userData'), 'settings.json')

export function defaultSettings(): Settings {
  return {
    claudePath: 'claude',
    pythonPath: process.platform === 'win32' ? 'py' : 'python3',
    gitBashPath: '',
    projectsRoot: join(app.getPath('documents'), 'VidCC Projects'),
    model: '',
    effort: '',
    permissionMode: 'acceptEdits',
    googleClientId: '',
    googleClientSecret: '',
    renderJobs: 0,
    defaultIntro: null,
    defaultOutro: null,
    language: 'vi'
  }
}

let cache: Settings | null = null

export function getSettings(): Settings {
  if (cache) return cache
  let s = defaultSettings()
  try {
    if (existsSync(file())) s = { ...s, ...JSON.parse(readFileSync(file(), 'utf-8')) }
  } catch {
    /* corrupt settings: fall back to defaults */
  }
  cache = s
  mkdirSync(s.projectsRoot, { recursive: true })
  return s
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const s = { ...getSettings(), ...patch }
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file(), JSON.stringify(s, null, 2), 'utf-8')
  cache = s
  mkdirSync(s.projectsRoot, { recursive: true })
  return s
}
