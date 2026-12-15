#!/usr/bin/env node
// Stands in for `codex app-server` (JSON-RPC over stdio, one object per line): logs argv and every line it gets,
// answers initialize / thread/start / thread/resume / turn/interrupt, and answers each turn/start and
// thread/compact/start with the next scripted turn of $FAKE_SCRIPT: a list of notifications ({method, params};
// "$THREAD" and "$TURN" are replaced), or {"$exit": code} / {"$sleep": ms} / {"$write": path, "json": …} (a file in
// cwd). A thread id "gone" cannot be resumed; a turn/start whose input says REFUSE is refused.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const log = process.env.FAKE_LOG
const script = JSON.parse(readFileSync(process.env.FAKE_SCRIPT, 'utf-8'))
const posFile = log + '.pos'
let pos = existsSync(posFile) ? Number(readFileSync(posFile, 'utf-8')) : 0
appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), codexHome: process.env.CODEX_HOME ? '<set>' : null }) + '\n')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let thread = '', turns = 0, chain = Promise.resolve(), buf = ''

function runTurn() {
  const turn = script[pos++] ?? []
  writeFileSync(posFile, String(pos))
  const id = `turn-${++turns}`
  chain = chain.then(async () => {
    for (const ev of turn) {
      await sleep(5)
      if (ev.$exit !== undefined) { await sleep(20); process.exit(ev.$exit) }
      if (ev.$sleep) { await sleep(ev.$sleep); continue }
      if (ev.$write) { const f = join(process.cwd(), ev.$write); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(ev.json)); continue }
      out(JSON.parse(JSON.stringify(ev).replaceAll('$THREAD', thread).replaceAll('$TURN', id)))
    }
  })
  return id
}

process.stdin.setEncoding('utf-8')
process.stdin.on('data', (d) => {
  buf += d
  let nl
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
    if (!line.trim()) continue
    const m = JSON.parse(line)
    // the playbook and hooks hold machine paths: logged by name only
    const p = m.params ?? {}
    appendFileSync(log, JSON.stringify({ in: { ...m, params: m.method?.startsWith('thread/') && p.developerInstructions !== undefined
      ? { ...p, developerInstructions: { playbook: /production agent playbook|channel assistant/i.test(p.developerInstructions), codexAddendum: p.developerInstructions.includes('# When you run as Codex') },
        config: { ...p.config, hooks: Object.keys(p.config?.hooks ?? {}) } } : p } }) + '\n')
    if (m.id === undefined) continue
    switch (m.method) {
      case 'initialize': out({ id: m.id, result: { userAgent: 'fake', codexHome: '<home>' } }); break
      case 'thread/start': thread = 'thread-new'; out({ id: m.id, result: { thread: { id: thread }, model: 'gpt-fake', instructionSources: [] } }); break
      case 'thread/resume':
        if (p.threadId === 'gone') out({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${p.threadId}` } })
        else { thread = p.threadId; out({ id: m.id, result: { thread: { id: thread }, model: 'gpt-fake', instructionSources: [] } }) }
        break
      case 'turn/start':
        // a message that says REFUSE is refused, as Codex does when it cannot start a turn (signed out, …)
        if (JSON.stringify(p.input ?? '').includes('REFUSE')) { out({ id: m.id, error: { code: -32603, message: 'not signed in' } }); break }
        { const id = runTurn(); out({ id: m.id, result: { turn: { id, status: 'inProgress' } } }) }
        break
      case 'thread/compact/start': runTurn(); out({ id: m.id, result: {} }); break
      case 'turn/interrupt': out({ id: m.id, result: {} }); break
      default: out({ id: m.id, error: { code: -32601, message: 'unknown' } })
    }
  }
})
process.stdin.on('end', () => chain.then(() => process.exit(0)))
