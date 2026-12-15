#!/usr/bin/env node
// Agent replay test: runs src/main/agent.ts against a fake Claude Code (fake-claude.mjs, scenarios in run.mjs) and a
// fake `codex app-server` (fake-codex.mjs, scenarios in run-codex.mjs), and compares everything it leaves behind with
// expected.json / expected-codex.json: the feed, usage.json, agent_run.json, session.json, limits, the CLI's
// arguments and input, the UI pushes, the prompts.
//   node scripts/agent-replay/check.mjs            compare
//   node scripts/agent-replay/check.mjs --update   rewrite the expected files (only for an intended change)
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = join(here, '..', '..')
const hooks = pathToFileURL(join(here, 'hooks.mjs')).href
const update = process.argv.includes('--update')
const show = (v) => (v === undefined ? '(none)' : JSON.stringify(v).slice(0, 200))
let failed = false

for (const [runner, expected] of [['run.mjs', 'expected.json'], ['run-codex.mjs', 'expected-codex.json']]) {
  const work = mkdtempSync(join(tmpdir(), 'vidcc-replay-'))
  const r = spawnSync(process.execPath, [
    '--no-warnings', '--import', `data:text/javascript,import{register}from'node:module';register(${JSON.stringify(hooks)})`, join(here, runner)
  ], { cwd: root, encoding: 'utf-8', env: { ...process.env, TZ: 'UTC', LANG: 'C.UTF-8', VIDCC_SRC: root, VIDCC_HARNESS_DATA: join(work, 'data'), VIDCC_HARNESS_WORK: work }, maxBuffer: 64 << 20 })
  rmSync(work, { recursive: true, force: true })
  if (r.status !== 0) {
    process.stderr.write(r.stderr || r.stdout)
    console.error(`agent replay: ${runner} failed`)
    failed = true
    continue
  }
  const expectedFile = join(here, expected)
  if (update) {
    writeFileSync(expectedFile, r.stdout)
    console.log(`agent replay: ${expected} updated`)
    continue
  }
  const diff = []
  ;(function walk(a, b, path) {
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], `${path}${Array.isArray(a) ? `[${k}]` : `.${k}`}`)
    } else if (JSON.stringify(a) !== JSON.stringify(b)) diff.push(`${path}\n  expected: ${show(a)}\n  got:      ${show(b)}`)
  })(JSON.parse(readFileSync(expectedFile, 'utf-8')), JSON.parse(r.stdout), '')
  if (diff.length) {
    console.error(diff.slice(0, 20).join('\n') + (diff.length > 20 ? `\n… ${diff.length - 20} more` : ''))
    console.error(`agent replay: ${diff.length} difference(s) from ${expected}`)
    failed = true
  } else console.log(`agent replay: ${runner} ok`)
}
process.exit(failed ? 1 : 0)
