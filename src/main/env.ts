// Locates the external tools VidCC needs and prepares the Python toolkit venv.
import { app } from 'electron'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CheckResult } from '@shared/types'
import { getSettings } from './settings'
import { lineReader } from './lines'

const pexec = promisify(execFile)
const isWin = process.platform === 'win32'

/** Folder that holds toolkit/ and playbook/ (repo root in dev, resources/ when packaged). */
export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}
export const toolkitDir = () => join(resourcesDir(), 'toolkit')
export const playbookFile = () => join(resourcesDir(), 'playbook', 'AGENT.md')
/** What the Codex agent reads after its playbook (3.8): how its tools differ from Claude Code's. */
export const codexPlaybookFile = () => join(resourcesDir(), 'playbook', 'CODEX.md')
/** The channel assistant's playbook (3.5 step 5). */
export const channelPlaybookFile = () => join(resourcesDir(), 'playbook', 'CHANNEL.md')
/** Claude Code skills shipped with the app (copied into each project's .claude/skills). */
export const skillsDir = () => join(resourcesDir(), 'skills')
/** The production agent's subagents (copied into each project's .claude/agents). */
export const subagentsDir = () => join(resourcesDir(), 'playbook', 'agents')
export const venvDir = () => join(app.getPath('userData'), 'pyenv')

export function venvPython(): string {
  return isWin ? join(venvDir(), 'Scripts', 'python.exe') : join(venvDir(), 'bin', 'python')
}

/**
 * Python used to run toolkit scripts: only the private venv (M11). The Python in Settings only
 * builds it: running the toolkit with it would fail ("py -3.13" is not a program), miss the
 * libraries, or render with other versions than the pinned ones while the cache calls it fresh.
 */
export function toolkitPython(): string {
  return venvPython()
}
export const toolkitReady = () => existsSync(venvPython())
export const TOOLKIT_MISSING = 'Bộ công cụ Python chưa được cài. Vào Cài đặt → “Cài bộ công cụ”.'

export function ffmpegPath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    let p: string = require('ffmpeg-static')
    if (p && app.isPackaged) p = p.replace('app.asar', 'app.asar.unpacked')
    if (p && existsSync(p)) return p
  } catch {
    /* not installed */
  }
  return 'ffmpeg'
}

/** bash.exe of Git for Windows, never WSL's (System32\bash.exe), which Claude Code cannot use. */
const isGitBash = (p: string) => /\\bash\.exe$/i.test(p) && !/\\(System32|SysWOW64|WindowsApps)\\/i.test(p) && existsSync(p)

/** Where Git for Windows says it is installed (any drive, per-user or machine-wide). */
function gitInstallDirs(): string[] {
  const out: string[] = []
  for (const key of ['HKLM\\SOFTWARE\\GitForWindows', 'HKCU\\SOFTWARE\\GitForWindows', 'HKLM\\SOFTWARE\\WOW6432Node\\GitForWindows']) {
    try {
      const m = /InstallPath\s+REG_SZ\s+(.+)/i.exec(execFileSync('reg', ['query', key, '/v', 'InstallPath'], { encoding: 'utf-8', windowsHide: true, timeout: 5000 }))
      if (m) out.push(m[1].trim())
    } catch { /* not installed this way */ }
  }
  // git.exe on PATH sits in <git>\cmd, <git>\bin or <git>\mingw64\bin (scoop, winget, another drive)
  try {
    for (const g of execFileSync('where', ['git'], { encoding: 'utf-8', windowsHide: true, timeout: 5000 }).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      out.push(join(g, '..', '..'), join(g, '..', '..', '..'))
    }
  } catch { /* git not on PATH */ }
  return out
}

let bashCache: { setting: string; path: string } | null = null

/** Git Bash for Claude Code on Windows: the path in Settings if it exists, else found by itself
 * (usual install folders, the Git for Windows registry key, git.exe on PATH). Cached: toolEnv()
 * runs for every process the app starts; "Kiểm tra lại" (runChecks) looks again. */
export function gitBashPath(fresh = false): string {
  const s = getSettings().gitBashPath.trim()
  if (s && existsSync(s)) return s
  if (!isWin) return ''
  if (!fresh && bashCache?.setting === s) return bashCache.path
  const local = process.env.LOCALAPPDATA || ''
  const fixed = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    join(local, 'Programs', 'Git', 'bin', 'bash.exe')
  ]
  let found = fixed.find(isGitBash)
  if (!found) found = gitInstallDirs().map((d) => join(d, 'bin', 'bash.exe')).find(isGitBash)
  bashCache = { setting: s, path: found || '' }
  return bashCache.path
}

const GIT_BASH_FIX = 'Claude Code trên Windows cần Git Bash: cài Git for Windows (git-scm.com, giữ mặc định), hoặc chỉ đường dẫn bash.exe (thường là C:\\Program Files\\Git\\bin\\bash.exe) trong Cài đặt, rồi bấm Kiểm tra lại.'

/** Why the agent cannot start on this machine for want of Git Bash, or null. */
export function gitBashProblem(): string | null {
  if (!isWin || gitBashPath()) return null
  const s = getSettings().gitBashPath.trim()
  return s ? `Không tìm thấy Git Bash ở "${s}" (đường dẫn trong Cài đặt). ${GIT_BASH_FIX}` : `Không tìm thấy Git Bash. ${GIT_BASH_FIX}`
}

/** Forward-slash path, readable from Git Bash and Python alike. */
export const posix = (p: string) => p.replace(/\\/g, '/')

/** Environment for the agent and for toolkit runs. */
// The app's local Freesound proxy (freesound.ts): toolkit/sfxlib.py searches through it, the key stays in the app
let freesoundProxy = ''
export const setFreesoundProxy = (url: string) => { freesoundProxy = url; process.env.VIDCC_FREESOUND_PROXY = url }

export function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(freesoundProxy ? { VIDCC_FREESOUND_PROXY: freesoundProxy } : {}),
    VIDCC_TOOLKIT: posix(toolkitDir()),
    VIDCC_PY: posix(toolkitPython()),
    VIDCC_FFMPEG: posix(ffmpegPath()),
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8'
  }
  const gb = gitBashPath()
  if (gb) env.CLAUDE_CODE_GIT_BASH_PATH = gb
  // Let long renders run in the foreground without being moved to the background.
  env.BASH_DEFAULT_TIMEOUT_MS = env.BASH_DEFAULT_TIMEOUT_MS || '600000'
  return env
}

/**
 * Resolve a command name to a real executable so it can be spawned without a
 * shell. Going through cmd.exe splits unquoted arguments on spaces, which broke
 * paths like "C:\Users\X\AppData\Roaming\VidCC Studio\pyenv".
 * Returns { cmd, shell }: shell is true only for .cmd/.bat shims.
 */
export function resolveExe(name: string): { cmd: string; shell: boolean } {
  if (!isWin) return { cmd: name, shell: false }
  if (/[\\/]/.test(name) || /\.(exe|com)$/i.test(name)) return { cmd: name, shell: /\.(cmd|bat)$/i.test(name) }
  try {
    const hits = execFileSync('where', [name], { encoding: 'utf-8', windowsHide: true }).split(/\r?\n/).map((h) => h.trim()).filter(Boolean)
    const exe = hits.find((h) => /\.(exe|com)$/i.test(h))
    if (exe) return { cmd: exe, shell: false }
    const shim = hits.find((h) => /\.(cmd|bat)$/i.test(h))
    if (shim) return { cmd: shim, shell: true }
  } catch {
    /* not on PATH */
  }
  return { cmd: name, shell: false }
}

/** Split the Python setting ("py", "py -3.13", "python", "C:\\...\\python.exe") into command + launcher args. */
export function pythonCommand(setting: string): [string, string[]] {
  const m = /^(py)(\s+-[\d.]+)?$/i.exec(setting.trim())
  return m ? [m[1], [m[2]?.trim() || '-3']] : [setting.trim(), []]
}

/** Quote one argument for cmd.exe (only used for .cmd/.bat shims). */
export const quoteArg = (a: string) => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)

async function run(cmd: string, args: string[], timeout = 20000) {
  const r = resolveExe(cmd)
  return pexec(r.cmd, r.shell ? args.map(quoteArg) : args, { timeout, windowsHide: true, shell: r.shell })
}

const MIN_PY = [3, 12]   // numpy 2.5 (toolkit/requirements.txt) has no wheels for older Pythons
const PY_FIX = 'Cài Python 3.12 hoặc 3.13 từ python.org (tick "Add python.exe to PATH"), rồi đặt Python trong Cài đặt là "py -3.13" (hoặc đường dẫn python.exe) và bấm Kiểm tra lại.'

function pyVersionOk(text: string): boolean {
  const m = /Python (\d+)\.(\d+)/.exec(text)
  return !!m && (Number(m[1]) > MIN_PY[0] || (Number(m[1]) === MIN_PY[0] && Number(m[2]) >= MIN_PY[1]))
}

/** name -> version from toolkit/requirements.txt (exact pins, H7). */
export function pinnedVersions(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    for (const m of readFileSync(join(toolkitDir(), 'requirements.txt'), 'utf-8').matchAll(/^([A-Za-z0-9_.-]+)==([^\s\\]+)/gm)) out[m[1].toLowerCase()] = m[2]
  } catch { /* no toolkit */ }
  return out
}

export async function runChecks(): Promise<CheckResult[]> {
  const s = getSettings()
  const out: CheckResult[] = []
  // Claude Code and Git Bash (which only Claude Code needs) are required when it is the chosen agent; with Codex they are
  // shown when present (projects started with Claude Code keep it) and never block autonomous mode or the setup banner.
  const claude = s.agentKind !== 'codex'
  try {
    const { stdout } = await run(s.claudePath, ['--version'])
    out.push({ name: 'Claude Code', ok: true, detail: stdout.trim() })
  } catch (e) {
    if (claude) out.push({
      name: 'Claude Code', ok: false, detail: String((e as Error).message).slice(0, 200),
      fix: 'Cài Claude Code (npm i -g @anthropic-ai/claude-code hoặc bộ cài chính thức), chạy `claude` một lần để đăng nhập bằng tài khoản Pro/Max, rồi bấm Kiểm tra lại.'
    })
  }
  if (s.agentKind === 'codex') {   // 3.8: only when Codex is the chosen agent
    try {
      const { stdout } = await run(s.codexPath || 'codex', ['--version'])
      const signedIn = existsSync(join(app.getPath('userData'), 'codex', 'auth.json'))
      out.push(signedIn
        ? { name: 'Codex', ok: true, detail: `${stdout.trim()} · đã đăng nhập cho VidCC` }
        : { name: 'Codex', ok: false, detail: `${stdout.trim()} · chưa đăng nhập cho VidCC`, fix: 'Bấm “Đăng nhập Codex” ở mục Agent bên dưới (tài khoản ChatGPT), rồi bấm Kiểm tra lại.' })
    } catch (e) {
      out.push({
        name: 'Codex', ok: false, detail: String((e as Error).message).slice(0, 200),
        fix: 'Cài Codex CLI (npm i -g @openai/codex hoặc bộ cài chính thức), rồi bấm Kiểm tra lại. Không cần đăng nhập trong terminal: đăng nhập ở mục Agent bên dưới.'
      })
    }
  }
  if (isWin) {
    const gb = gitBashPath(true)
    const set = s.gitBashPath.trim()
    if (!gb) {
      if (claude) out.push({ name: 'Git Bash', ok: false, detail: set ? `Không có file "${set}"` : 'Không tìm thấy bash.exe', fix: GIT_BASH_FIX })
    } else {
      try {
        const { stdout } = await pexec(gb, ['--version'], { timeout: 15000, windowsHide: true })
        const note = set && gb !== set ? ' (tự tìm)' : ''
        out.push({ name: 'Git Bash', ok: true, detail: `${gb}${note} · ${stdout.split(/\r?\n/)[0].trim()}` })
      } catch (e) {
        if (claude) out.push({ name: 'Git Bash', ok: false, detail: `${gb}: không chạy được (${String((e as Error).message).slice(0, 150)})`, fix: GIT_BASH_FIX })
      }
    }
  }
  try {
    const [py, pre] = pythonCommand(s.pythonPath)
    const { stdout, stderr } = await run(py, [...pre, '--version'])
    const ver = (stdout || stderr).trim()
    out.push(pyVersionOk(ver)
      ? { name: 'Python', ok: true, detail: ver }
      : { name: 'Python', ok: false, detail: `${ver}: cần Python ${MIN_PY.join('.')} trở lên`, fix: PY_FIX })
  } catch (e) {
    out.push({ name: 'Python', ok: false, detail: String((e as Error).message).slice(0, 200), fix: PY_FIX })
  }
  if (existsSync(venvPython())) {
    // the toolkit's libraries must be exactly the pinned ones (toolkit/requirements.txt)
    const want = pinnedVersions()
    try {
      const { stdout } = await pexec(venvPython(), ['-c',
        `import json, importlib.metadata as m, numpy, PIL, cv2; print(json.dumps({p: m.version(p) for p in ${JSON.stringify(Object.keys(want))}}))`],
      { timeout: 30000, windowsHide: true })
      const have = JSON.parse(stdout.trim().split('\n').pop() || '{}') as Record<string, string>
      const off = Object.entries(want).filter(([p, v]) => have[p] !== v).map(([p, v]) => `${p} ${have[p] ?? 'thiếu'} (cần ${v})`)
      out.push(off.length
        ? { name: 'Bộ công cụ Python', ok: false, detail: `Cần cập nhật: ${off.join(', ')}`, fix: 'Bấm "Cài bộ công cụ Python" để cài đúng phiên bản đã kiểm.' }
        : { name: 'Bộ công cụ Python', ok: true, detail: `${venvDir()} · ${Object.entries(have).map(([p, v]) => `${p} ${v}`).join(', ')}` })
    } catch {
      out.push({ name: 'Bộ công cụ Python', ok: false, detail: 'Thiếu thư viện', fix: 'Bấm "Cài bộ công cụ Python".' })
    }
  } else {
    out.push({ name: 'Bộ công cụ Python', ok: false, detail: 'Chưa cài', fix: 'Bấm "Cài bộ công cụ" (tạo venv riêng và cài numpy, pillow, opencv).' })
  }
  const ff = ffmpegPath()
  try {
    await pexec(ff, ['-version'], { timeout: 15000, windowsHide: true })
    out.push({ name: 'ffmpeg', ok: true, detail: ff })
  } catch {
    out.push({ name: 'ffmpeg', ok: false, detail: ff, fix: 'Cài lại app (ffmpeg đi kèm) hoặc thêm ffmpeg vào PATH.' })
  }
  out.push(s.googleClientId
    ? { name: 'Google Drive', ok: true, detail: 'Đã cấu hình OAuth client' }
    : { name: 'Google Drive', ok: false, detail: 'Chưa cấu hình (không bắt buộc)', fix: 'Chỉ cần nếu muốn lấy đầu vào từ Drive / tải kết quả lên Drive. Xem README → Google Drive.' })
  return out
}

/** Create the private venv and install toolkit requirements. Streams log lines. */
export function setupToolkit(onLine: (l: string) => void): Promise<boolean> {
  const s = getSettings()
  const steps: [string, string[]][] = []
  // A venv made with a Python older than the pins allow is rebuilt with the chosen Python.
  if (existsSync(venvPython())) {
    let ver = ''
    try { ver = execFileSync(venvPython(), ['--version'], { encoding: 'utf-8', windowsHide: true }) } catch { /* broken venv */ }
    if (!pyVersionOk(ver)) {
      onLine(`Môi trường cũ dùng ${ver.trim() || 'Python không chạy được'}; tạo lại với Python ${MIN_PY.join('.')}+.`)
      rmSync(venvDir(), { recursive: true, force: true })
    }
  }
  if (!existsSync(venvPython())) {
    // pythonPath may be "py", "py -3.13", "python" or a full path to python.exe
    const [base, pre] = pythonCommand(s.pythonPath)
    steps.push([base, [...pre, '-m', 'venv', venvDir()]])
  }
  // exact versions, every file checked against its sha256, wheels only (no compiling on the user's machine)
  steps.push([venvPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', '--require-hashes', '--only-binary', ':all:',
    '-r', join(toolkitDir(), 'requirements.txt')]])
  return steps.reduce<Promise<boolean>>(async (prev, [cmd, args], i) => {
    if (!(await prev)) return false
    if (i > 0 && !existsSync(venvPython())) {
      onLine(`Không tìm thấy ${venvPython()} sau khi tạo môi trường. Kiểm tra đường dẫn Python trong Cài đặt.`)
      return false
    }
    const r = resolveExe(cmd)
    onLine(`$ ${r.cmd} ${args.map(quoteArg).join(' ')}`)
    return new Promise((resolve) => {
      const p = spawn(r.cmd, r.shell ? args.map(quoteArg) : args, { windowsHide: true, shell: r.shell })
      const say = (l: string) => { if (l.trim()) onLine(l) }
      const out = lineReader(say), err = lineReader(say)
      p.stdout.on('data', out.push); p.stdout.on('end', out.end)
      p.stderr.on('data', err.push); p.stderr.on('end', err.end)
      p.on('error', (e) => { onLine(String(e)); resolve(false) })
      p.on('close', (code) => {
        if (code !== 0 && args.includes('-r')) {
          onLine('Cài thư viện thất bại. Nếu log báo không có bản dựng sẵn (no matching distribution / wheel) thì Python của bạn chưa được hỗ trợ: cài Python 3.12 hoặc 3.13 và chọn nó trong Cài đặt (ví dụ: py -3.13). Nếu log báo mã băm không khớp (hashes do not match), gói tải về đã bị thay đổi: đừng cài tiếp, kiểm tra mạng/proxy.')
        }
        resolve(code === 0)
      })
    })
  }, Promise.resolve(true))
}
