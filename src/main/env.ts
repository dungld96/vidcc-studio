// Locates the external tools VidCC needs and prepares the Python toolkit venv.
import { app } from 'electron'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { CheckResult } from '@shared/types'
import { getSettings } from './settings'

const pexec = promisify(execFile)
const isWin = process.platform === 'win32'

/** Folder that holds toolkit/ and playbook/ (repo root in dev, resources/ when packaged). */
export function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : app.getAppPath()
}
export const toolkitDir = () => join(resourcesDir(), 'toolkit')
export const playbookFile = () => join(resourcesDir(), 'playbook', 'AGENT.md')
/** Claude Code skills shipped with the app (copied into each project's .claude/skills). */
export const skillsDir = () => join(resourcesDir(), 'skills')
export const venvDir = () => join(app.getPath('userData'), 'pyenv')

export function venvPython(): string {
  return isWin ? join(venvDir(), 'Scripts', 'python.exe') : join(venvDir(), 'bin', 'python')
}

/** Python used to run toolkit scripts: the private venv once it exists. */
export function toolkitPython(): string {
  return existsSync(venvPython()) ? venvPython() : getSettings().pythonPath
}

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

export function gitBashPath(): string {
  const s = getSettings().gitBashPath
  if (s && existsSync(s)) return s
  if (!isWin) return ''
  const cands = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'bin', 'bash.exe')
  ]
  return cands.find((c) => existsSync(c)) || ''
}

/** Forward-slash path, readable from Git Bash and Python alike. */
export const posix = (p: string) => p.replace(/\\/g, '/')

/** Environment for the agent and for toolkit runs. */
export function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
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

export async function runChecks(): Promise<CheckResult[]> {
  const s = getSettings()
  const out: CheckResult[] = []
  try {
    const { stdout } = await run(s.claudePath, ['--version'])
    out.push({ name: 'Claude Code', ok: true, detail: stdout.trim() })
  } catch (e) {
    out.push({
      name: 'Claude Code', ok: false, detail: String((e as Error).message).slice(0, 200),
      fix: 'Cài Claude Code (npm i -g @anthropic-ai/claude-code hoặc bộ cài chính thức), chạy `claude` một lần để đăng nhập bằng tài khoản Pro/Max, rồi bấm Kiểm tra lại.'
    })
  }
  if (isWin) {
    const gb = gitBashPath()
    out.push(gb
      ? { name: 'Git Bash', ok: true, detail: gb }
      : { name: 'Git Bash', ok: false, detail: 'Không tìm thấy bash.exe', fix: 'Claude Code trên Windows cần Git for Windows (git-scm.com). Cài xong hoặc chỉ đường dẫn bash.exe trong Cài đặt.' })
  }
  try {
    const [py, pre] = pythonCommand(s.pythonPath)
    const { stdout, stderr } = await run(py, [...pre, '--version'])
    out.push({ name: 'Python', ok: true, detail: (stdout || stderr).trim() })
  } catch (e) {
    out.push({ name: 'Python', ok: false, detail: String((e as Error).message).slice(0, 200), fix: 'Cài Python 3.11+ từ python.org (tick "Add to PATH"), hoặc chỉ đường dẫn python.exe trong Cài đặt.' })
  }
  if (existsSync(venvPython())) {
    try {
      await pexec(venvPython(), ['-c', 'import numpy, PIL, cv2'], { timeout: 30000, windowsHide: true })
      out.push({ name: 'Bộ công cụ Python', ok: true, detail: venvDir() })
    } catch {
      out.push({ name: 'Bộ công cụ Python', ok: false, detail: 'Thiếu thư viện', fix: 'Bấm "Cài bộ công cụ".' })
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
  if (!existsSync(venvPython())) {
    // pythonPath may be "py", "py -3.13", "python" or a full path to python.exe
    const [base, pre] = pythonCommand(s.pythonPath)
    steps.push([base, [...pre, '-m', 'venv', venvDir()]])
  }
  steps.push([venvPython(), ['-m', 'pip', 'install', '--upgrade', 'pip']])
  steps.push([venvPython(), ['-m', 'pip', 'install', '-r', join(toolkitDir(), 'requirements.txt')]])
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
      p.stdout.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(onLine))
      p.stderr.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(onLine))
      p.on('error', (e) => { onLine(String(e)); resolve(false) })
      p.on('close', (code) => {
        if (code !== 0 && args.includes('-r')) {
          onLine('Cài thư viện thất bại. Nếu log báo thiếu bản dựng sẵn (wheel) cho phiên bản Python này, hãy cài Python 3.12 hoặc 3.13 và chọn nó trong Cài đặt (ví dụ: py -3.13).')
        }
        resolve(code === 0)
      })
    })
  }, Promise.resolve(true))
}
