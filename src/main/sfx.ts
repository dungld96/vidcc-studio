// Sound effects in the app (1.9): the Audio tab reads toolkit/sfx.py's state and edits through it (--by human), so the
// checks and the file contract (work/sfx.json, its lock) stay in one place. The human's cues are theirs from then on.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { promisify } from 'node:util'
import type { ChannelStyle, SfxEdit, SfxSound, SfxState } from '@shared/types'
import { toolEnv, toolkitDir, toolkitPython, toolkitReady, TOOLKIT_MISSING } from './env'
import { projectDir, readJson } from './projects'

const pexec = promisify(execFile)
const script = () => join(toolkitDir(), 'sfx.py')

async function run(args: string[], cwd?: string): Promise<string> {
  if (!toolkitReady()) throw new Error(TOOLKIT_MISSING)
  try {
    const { stdout } = await pexec(toolkitPython(), [script(), ...args],
      { cwd, env: { ...toolEnv(), VIDCC_OWNER: 'app' }, windowsHide: true, timeout: 60000, maxBuffer: 16 << 20 })
    return stdout
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string; message: string }
    throw new Error((x.stderr || x.stdout || x.message).trim().split('\n').pop())
  }
}

let cat: SfxSound[] | null = null
export async function catalog(): Promise<SfxSound[]> {
  cat ??= JSON.parse(await run(['--catalog'])) as SfxSound[]
  return cat
}

/** Where the made sounds' samples are kept: one folder per app version, since the toolkit (and its sounds) ships with it. */
export const sampleDir = () => join(app.getPath('userData'), 'sfx-samples', app.getVersion())

/** A made sound alone, to listen to on the channel page ("▶" next to a choice): vidcc://s/<name>.wav. */
export async function sample(name: string): Promise<string> {
  if (!(await catalog()).some((x) => x.name === name)) throw new Error(`Không có âm “${name}”.`)
  const file = join(sampleDir(), `${name}.wav`)
  if (!existsSync(file)) await run(['--sample', name, file])
  return `vidcc://s/${encodeURIComponent(name)}.wav`
}

export async function state(id: string): Promise<SfxState> {
  const dir = projectDir(id)
  const out = await run([dir, 'state'], dir)
  return JSON.parse(out.trim().split('\n').pop() || '{}') as SfxState
}

export async function edit(id: string, e: SfxEdit): Promise<SfxState> {
  const dir = projectDir(id)
  const num = (k: string, v: number | null | undefined) => (v === undefined || v === null ? [] : [k, String(v)])
  const args = e.op === 'add' ? ['add', e.sound, '--at', String(e.at), ...num('--dur', e.dur), ...num('--gain', e.gain)]
    : e.op === 'set' ? ['set', e.cue, ...num('--at', e.at), ...num('--dur', e.dur), ...num('--gain', e.gain),
      ...(e.sound ? ['--sound', e.sound] : []), ...(e.lock === undefined ? [] : [e.lock ? '--lock' : '--unlock'])]
      : [e.op, e.cue]
  await run([dir, ...args, '--by', 'human'], dir)
  return state(id)
}

/** The project's copy of its channel's style (null for a project from before styles). */
export function projectStyle(id: string): ChannelStyle | null {
  return readJson<ChannelStyle | null>(join(projectDir(id), 'channel', 'style', 'style.json'), null)
}
