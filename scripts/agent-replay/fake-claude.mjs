#!/usr/bin/env node
// Stands in for `claude -p --input-format stream-json`: logs argv and every stdin line, and answers each
// user message with the next scripted turn of $FAKE_SCRIPT (a JSON array of turns; a turn is a list of
// stream-json objects, or {"$write": path, "json": …} to write a file in cwd, {"$exit": code, "stderr": "…"}).
import { appendFileSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
const log = process.env.FAKE_LOG
const script = JSON.parse(readFileSync(process.env.FAKE_SCRIPT, 'utf-8'))
const posFile = process.env.FAKE_LOG + '.pos'
let pos = existsSync(posFile) ? Number(readFileSync(posFile, 'utf-8')) : 0
appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2) }) + '\n')
let buf = ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let chain = Promise.resolve()
process.stdin.setEncoding('utf-8')
process.stdin.on('data', (d) => {
  buf += d
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    appendFileSync(log, JSON.stringify({ stdin: JSON.parse(line) }) + '\n')
    const m = JSON.parse(line)
    if (m.type !== 'user') continue
    chain = chain.then(async () => {
      const turn = script[pos++] ?? []
      writeFileSync(posFile, String(pos))
      for (const ev of turn) {
        await sleep(5)
        if (ev.$exit !== undefined) { if (ev.stderr) process.stderr.write(ev.stderr); await sleep(20); process.exit(ev.$exit) }
        if (ev.$write) { const f = join(process.cwd(), ev.$write); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(ev.json)); continue }
        if (ev.$sleep) { await sleep(ev.$sleep); continue }
        process.stdout.write(JSON.stringify(ev) + '\n')
      }
    })
  }
})
process.stdin.on('end', () => chain.then(() => process.exit(0)))
