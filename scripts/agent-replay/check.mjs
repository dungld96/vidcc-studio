#!/usr/bin/env node
// Agent replay test: runs src/main/agent.ts against a fake Claude Code (fake-claude.mjs) through fixed
// scenarios (run.mjs) and compares everything it leaves behind with expected.json: the feed, usage.json,
// agent_run.json, session.json, limits.json, the CLI's arguments and stdin, the UI pushes, the prompts.
//   node scripts/agent-replay/check.mjs            compare
//   node scripts/agent-replay/check.mjs --update   rewrite expected.json (only for an intended change)
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = join(here, '..', '..')
const work = mkdtempSync(join(tmpdir(), 'vidcc-replay-'))
const hooks = pathToFileURL(join(here, 'hooks.mjs')).href
const r = spawnSync(process.execPath, [
  '--no-warnings', '--import', `data:text/javascript,import{register}from'node:module';register(${JSON.stringify(hooks)})`, join(here, 'run.mjs')
], { cwd: root, encoding: 'utf-8', env: { ...process.env, TZ: 'UTC', LANG: 'C.UTF-8', VIDCC_SRC: root, VIDCC_HARNESS_DATA: join(work, 'data'), VIDCC_HARNESS_WORK: work }, maxBuffer: 64 << 20 })
rmSync(work, { recursive: true, force: true })
if (r.status !== 0) {
  process.stderr.write(r.stderr || r.stdout)
  console.error('agent replay: the run failed')
  process.exit(1)
}
const expectedFile = join(here, 'expected.json')
if (process.argv.includes('--update')) {
  writeFileSync(expectedFile, r.stdout)
  console.log('agent replay: expected.json updated')
  process.exit(0)
}
const want = JSON.parse(readFileSync(expectedFile, 'utf-8'))
const got = JSON.parse(r.stdout)
const diff = []
const show = (v) => (v === undefined ? '(none)' : JSON.stringify(v).slice(0, 200))
;(function walk(a, b, path) {
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], `${path}${Array.isArray(a) ? `[${k}]` : `.${k}`}`)
  } else if (JSON.stringify(a) !== JSON.stringify(b)) diff.push(`${path}\n  expected: ${show(a)}\n  got:      ${show(b)}`)
})(want, got, '')
if (diff.length) {
  console.error(diff.slice(0, 20).join('\n') + (diff.length > 20 ? `\n… ${diff.length - 20} more` : ''))
  console.error(`agent replay: ${diff.length} difference(s) from expected.json`)
  process.exit(1)
}
console.log('agent replay: ok')
