#!/usr/bin/env node
// A/B test (3.8, stage 4): turns one project that has not started into two with the same inputs, channel copy and
// settings, one run by Claude Code and one by Codex. Then both go into the production queue (autonomous mode) and
// scripts/ab/report.py compares them. Close VidCC Studio first.
//
//   node scripts/ab/pair.mjs "<projects root>/<channel>/<project>"
//
// The original stays as it is (it can be deleted after). The copies sit next to it, in the same channel:
// "<name> [A/B Claude]" and "<name> [A/B Codex]". Nothing of the original's agent state is copied.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'

const src = process.argv[2]
const fail = (m) => { console.error(m); process.exit(1) }
if (!src || !existsSync(join(src, 'project.json'))) fail('Cần đường dẫn tới thư mục một dự án (có project.json).')
const meta = JSON.parse(readFileSync(join(src, 'project.json'), 'utf-8'))
if (meta.kind === 'channel-assistant') fail('Đây là thư mục trợ lý kênh, không phải dự án video.')
if (existsSync(join(src, '.vidcc', 'session.json'))) fail('Dự án này đã chạy agent: hãy dùng một dự án mới tạo, chưa bắt đầu (tạo dự án, không bấm bắt đầu).')
if (meta.import && meta.import.status !== 'done') fail('Dự án chưa nhập xong đầu vào: mở app, chờ nhập xong rồi đóng app và chạy lại.')

const pair = randomUUID()
const SKIP = new Set(['.vidcc', '.claude', '.agents', 'output'])
for (const [kind, label] of [['claude', 'Claude'], ['codex', 'Codex']]) {
  const name = `${meta.name} [A/B ${label}]`
  const dest = join(dirname(src), `${basename(src)} [AB ${label}]`)
  if (existsSync(dest)) fail(`Đã có ${dest}: xoá nó trước nếu muốn tạo lại.`)
  cpSync(src, dest, { recursive: true, filter: (from) => !SKIP.has(basename(from)) || dirname(from) !== src })
  mkdirSync(join(dest, '.vidcc'), { recursive: true })
  const { autoRun: _run, ...rest } = meta
  writeFileSync(join(dest, 'project.json'), JSON.stringify({
    ...rest, id: randomUUID(), name, createdAt: Date.now(), agentKind: kind, mode: 'guided', autoStart: false,
    ab: { pair, agent: kind, from: meta.id }
  }, null, 2))
  console.log(`✓ ${name}\n  ${dest}`)
}
console.log('\nTiếp theo: mở VidCC Studio → Hàng đợi → thêm hai dự án trên → Chạy hàng đợi. Khi cả hai xong:')
console.log(`  <python của VidCC> scripts/ab/report.py "${join(dirname(src), `${basename(src)} [AB Claude]`)}" "${join(dirname(src), `${basename(src)} [AB Codex]`)}"`)
