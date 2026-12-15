// "Gói lỗi" (0.4): one zip the user sends when something goes wrong, holding what it takes to see
// why: the app's log, the machine check, and for a project its state, events, toolkit logs and
// JSON files, plus a list of every file (names and sizes only). Pictures, video, audio and the
// input texts are not included. Credentials never are: the settings are copied with the Google
// client id and secret, the image API key and the bots' tokens blanked, token files are not read, and their values are scrubbed from
// every text that goes in.
import { app } from 'electron'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { arch, cpus, freemem, platform, release, totalmem } from 'node:os'
import { join, relative } from 'node:path'
import { runChecks } from './env'
import { logDir } from './applog'
import { projectDir, readMeta } from './projects'
import { getSettings } from './settings'
import { zip, type ZipEntry } from './zip'

const MAX_FILE = 8 * 1024 * 1024      // a longer text keeps its end (the latest events)
const MAX_LISTED = 20000               // files.txt stops there
/** Project files that go in whole (small text); paths are project-relative, forward slashes. */
const PROJECT_TEXT = /^(project\.json|\.vidcc\/.+\.(json|jsonl|log|txt|lock)|work\/[^/]+\.json|work\/(assets|audio)\/[^/]+\.json|work\/review\/[^/]+\.json|work\/segments\/(status\.json|list\.txt)|output\/(report\.md|description\.txt|chapters\.txt|[^/]+\.json))$/
/** Never read, whatever their name (H5): tokens and anything that looks like a credential. */
const SECRET_NAME = /token|secret|credential|cookie|\.bin$/i

function tail(buf: Buffer): Buffer {
  return buf.length <= MAX_FILE ? buf : Buffer.concat([Buffer.from(`[… ${buf.length - MAX_FILE} byte đầu đã bỏ …]\n`), buf.subarray(buf.length - MAX_FILE)])
}

/** Every value that must not leave the machine, so a stray copy in a log is replaced too. */
function secrets(): string[] {
  const s = getSettings()
  return [s.googleClientSecret, s.googleClientId, s.imageApiKey, s.telegramBotToken, s.slackBotToken, s.slackAppToken, s.freesoundApiKey].filter((x) => x && x.length >= 8)
}

function scrub(buf: Buffer, values: string[]): Buffer {
  if (!values.length) return buf
  let t = buf.toString('utf-8')
  for (const v of values) t = t.split(v).join('[đã ẩn]')
  return Buffer.from(t, 'utf-8')
}

function walk(root: string, visit: (rel: string, size: number, mtime: Date) => void): void {
  const stack = ['']
  let n = 0
  while (stack.length && n < MAX_LISTED) {
    const rel = stack.pop()!
    let names: string[] = []
    try { names = readdirSync(join(root, rel)) } catch { continue }
    for (const name of names.sort()) {
      const r = rel ? `${rel}/${name}` : name
      if (r === '.claude' || r === '.agents' || r === 'node_modules') continue   // skills copied in by the app
      let st
      try { st = statSync(join(root, r)) } catch { continue }
      if (st.isDirectory()) stack.push(r)
      else { visit(r, st.size, st.mtime); if (++n >= MAX_LISTED) return }
    }
  }
}

export interface BundleResult { data: Buffer; name: string }

/** The bundle for a project (or the app alone when projectId is null). */
export async function makeBundle(projectId: string | null): Promise<BundleResult> {
  const hide = secrets()
  const entries: ZipEntry[] = []
  const add = (name: string, data: Buffer | string, mtime?: Date) =>
    entries.push({ name, data: scrub(typeof data === 'string' ? Buffer.from(data, 'utf-8') : data, hide), mtime })
  const s = getSettings()
  const info = {
    createdAt: new Date().toISOString(),
    app: { version: app.getVersion(), packaged: app.isPackaged, locale: app.getLocale() },
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    os: { platform: platform(), release: release(), arch: arch(), cpus: cpus().length, cpu: cpus()[0]?.model, memGB: +(totalmem() / 2 ** 30).toFixed(1), freeGB: +(freemem() / 2 ** 30).toFixed(1) },
    settings: { ...s, googleClientId: s.googleClientId ? '[có]' : '', googleClientSecret: s.googleClientSecret ? '[có]' : '', imageApiKey: s.imageApiKey ? '[có]' : '', telegramBotToken: s.telegramBotToken ? '[có]' : '',
      slackBotToken: s.slackBotToken ? '[có]' : '', slackAppToken: s.slackAppToken ? '[có]' : '', freesoundApiKey: s.freesoundApiKey ? '[có]' : '' },
    project: projectId
  }
  add('info.json', JSON.stringify(info, null, 2))
  try {
    add('checks.json', JSON.stringify(await runChecks(), null, 2))
  } catch (e) {
    add('checks.json', JSON.stringify({ error: String(e) }))
  }
  const userData = app.getPath('userData')
  for (const f of ['limits.json', 'limits-codex.json']) {   // never the codex/ folder: it holds the Codex login
    try { add(`app/${f}`, readFileSync(join(userData, f))) } catch { /* not there */ }
  }
  for (const f of ['main.1.log', 'main.log']) {
    try { add(`app/logs/${f}`, tail(readFileSync(join(logDir(), f)))) } catch { /* not there */ }
  }
  let label = 'app'
  if (projectId) {
    const dir = projectDir(projectId)
    label = readMeta(dir)?.name || projectId
    const list: string[] = []
    walk(dir, (rel, size, mtime) => {
      list.push(`${String(size).padStart(12)}  ${mtime.toISOString()}  ${rel}`)
      if (!PROJECT_TEXT.test(rel) || SECRET_NAME.test(rel)) return
      try { add(`project/${rel}`, tail(readFileSync(join(dir, rel))), mtime) } catch { /* gone meanwhile */ }
    })
    add('project/files.txt', `${relative(s.projectsRoot, dir) || dir}\n${list.length >= MAX_LISTED ? `(chỉ ${MAX_LISTED} file đầu)\n` : ''}\n${list.join('\n')}\n`)
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
  const safe = label.normalize('NFC').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app'
  return { data: zip(entries), name: `vidcc-goi-loi-${safe}-${stamp}.zip` }
}
