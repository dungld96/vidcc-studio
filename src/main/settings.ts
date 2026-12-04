import { app, safeStorage } from 'electron'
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

// The Google OAuth client secret is kept encrypted like the refresh token (H5): settings.json is
// a plain file any process of the user can read. Older files with a plain secret are migrated.
const ENC = 'googleClientSecretEnc'

function decrypt(b64: string): string {
  try { return safeStorage.decryptString(Buffer.from(b64, 'base64')) } catch { return '' }
}

function toDisk(s: Settings): Record<string, unknown> {
  if (!s.googleClientSecret || !safeStorage.isEncryptionAvailable()) return { ...s }
  return { ...s, googleClientSecret: '', [ENC]: safeStorage.encryptString(s.googleClientSecret).toString('base64') }
}

export function getSettings(): Settings {
  if (cache) return cache
  let s = defaultSettings()
  let migrate = false
  try {
    if (existsSync(file())) {
      const raw = JSON.parse(readFileSync(file(), 'utf-8')) as Partial<Settings> & { [ENC]?: string }
      const { [ENC]: enc, ...rest } = raw
      s = { ...s, ...rest }
      if (enc) s.googleClientSecret = decrypt(enc)
      else if (rest.googleClientSecret && safeStorage.isEncryptionAvailable()) migrate = true
    }
  } catch {
    /* corrupt settings: fall back to defaults */
  }
  cache = s
  if (migrate) writeFileSync(file(), JSON.stringify(toDisk(s), null, 2), 'utf-8')
  mkdirSync(s.projectsRoot, { recursive: true })
  return s
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const s = { ...getSettings(), ...patch }
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(file(), JSON.stringify(toDisk(s), null, 2), 'utf-8')
  cache = s
  mkdirSync(s.projectsRoot, { recursive: true })
  return s
}
