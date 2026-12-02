// Locates the external tools VidCC needs and prepares the Python toolkit venv.
import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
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

async function run(cmd: string, args: string[], timeout = 20000) {
  return pexec(cmd, args, { timeout, windowsHide: true, shell: isWin && !cmd.endsWith('.exe') })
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
    const { stdout, stderr } = await run(s.pythonPath, ['--version'])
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
    const base = s.pythonPath
    steps.push([base, [...(base === 'py' ? ['-3'] : []), '-m', 'venv', venvDir()]])
  }
  steps.push([venvPython(), ['-m', 'pip', 'install', '--upgrade', 'pip']])
  steps.push([venvPython(), ['-m', 'pip', 'install', '-r', join(toolkitDir(), 'requirements.txt')]])
  return steps.reduce<Promise<boolean>>(async (prev, [cmd, args]) => {
    if (!(await prev)) return false
    onLine(`$ ${cmd} ${args.join(' ')}`)
    return new Promise((resolve) => {
      const p = spawn(cmd, args, { windowsHide: true, shell: isWin && !cmd.endsWith('.exe') })
      p.stdout.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(onLine))
      p.stderr.on('data', (d) => String(d).split(/\r?\n/).filter(Boolean).forEach(onLine))
      p.on('error', (e) => { onLine(String(e)); resolve(false) })
      p.on('close', (code) => resolve(code === 0))
    })
  }, Promise.resolve(true))
}
