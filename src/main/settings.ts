import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from '@shared/types'

const file = () => join(app.getPath('userData'), 'settings.json')

export function defaultSettings(): Settings {
  return {
    agentKind: 'claude',
    codexPath: 'codex',
    codexModel: '',
    codexEffort: '',
    codexReviewModel: '',
    claudePath: 'claude',
    pythonPath: process.platform === 'win32' ? 'py' : 'python3',
    gitBashPath: '',
    projectsRoot: join(app.getPath('documents'), 'VidCC Projects'),
    model: '',
    effort: '',
    reviewModel: 'sonnet',
    permissionMode: 'acceptEdits',
    googleClientId: '',
    googleClientSecret: '',
    renderJobs: 0,
    currentChannel: null,
    language: 'vi',
    imageApiEnabled: false,
    imageApiBaseUrl: 'https://api.openai.com/v1',
    imageApiKey: '',
    imageApiModel: 'gpt-image-1',
    telegramEnabled: false,
    telegramBotToken: '',
    slackEnabled: false,
    slackBotToken: '',
    slackAppToken: '',
    freesoundEnabled: false,
    freesoundApiKey: ''
  }
}

let cache: Settings | null = null

// Secrets in settings are kept encrypted like the Google refresh token (H5): settings.json is a
// plain file any process of the user can read. Older files with a plain secret are migrated.
const SECRETS = { googleClientSecret: 'googleClientSecretEnc', imageApiKey: 'imageApiKeyEnc', telegramBotToken: 'telegramBotTokenEnc',
  slackBotToken: 'slackBotTokenEnc', slackAppToken: 'slackAppTokenEnc', freesoundApiKey: 'freesoundApiKeyEnc' } as const
type SecretKey = keyof typeof SECRETS

function decrypt(b64: string): string {
  try { return safeStorage.decryptString(Buffer.from(b64, 'base64')) } catch { return '' }
}

function toDisk(s: Settings): Record<string, unknown> {
  const out: Record<string, unknown> = { ...s }
  if (!safeStorage.isEncryptionAvailable()) return out
  for (const [k, enc] of Object.entries(SECRETS) as [SecretKey, string][]) {
    if (s[k]) { out[k] = ''; out[enc] = safeStorage.encryptString(s[k]).toString('base64') }
  }
  return out
}

export function getSettings(): Settings {
  if (cache) return cache
  let s = defaultSettings()
  let migrate = false
  try {
    if (existsSync(file())) {
      const raw = JSON.parse(readFileSync(file(), 'utf-8')) as Record<string, unknown>
      const encs: Partial<Record<SecretKey, string>> = {}
      for (const [k, enc] of Object.entries(SECRETS) as [SecretKey, string][]) {
        if (typeof raw[enc] === 'string') encs[k] = raw[enc] as string
        delete raw[enc]
      }
      // 1.5.x kept Codex behind an experimental switch: a choice of Codex made while it was off never applied
      if (raw.codexEnabled === false && raw.agentKind === 'codex') raw.agentKind = 'claude'
      if ('codexEnabled' in raw) { delete raw.codexEnabled; migrate = true }
      s = { ...s, ...(raw as Partial<Settings>) }
      for (const k of Object.keys(SECRETS) as SecretKey[]) {
        const enc = encs[k]
        if (enc) s[k] = decrypt(enc)
        else if (s[k] && safeStorage.isEncryptionAvailable()) migrate = true
      }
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
