// Node module hooks that load src/main/*.ts outside Electron for the agent replay test: TypeScript is
// transpiled with rolldown (already installed for the build), `@shared/*` and extensionless imports are
// resolved like electron-vite does, and `electron` is replaced by electron-stub.mjs.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = process.env.VIDCC_SRC
const STUB = new URL('./electron-stub.mjs', import.meta.url).href
const req = createRequire(`${ROOT}/package.json`)
const { transformSync } = await import(pathToFileURL(req.resolve('rolldown/experimental')).href)

export async function resolve(spec, ctx, next) {
  if (spec === 'electron') return { url: STUB, shortCircuit: true }
  if (spec.startsWith('@shared/')) return { url: pathToFileURL(`${ROOT}/src/shared/${spec.slice(8)}.ts`).href, shortCircuit: true, format: 'module' }
  if ((spec.startsWith('.') || spec.startsWith('file:')) && ctx.parentURL?.endsWith('.ts')) {
    const u = new URL(spec, ctx.parentURL)
    if (!u.pathname.endsWith('.ts') && existsSync(fileURLToPath(u) + '.ts')) return { url: u.href + '.ts', shortCircuit: true, format: 'module' }
  }
  return next(spec, ctx)
}

export async function load(url, ctx, next) {
  if (!url.endsWith('.ts')) return next(url, ctx)
  const file = fileURLToPath(url)
  const out = transformSync(file, readFileSync(file, 'utf-8'), { lang: 'ts' })
  if (out.errors?.length) throw new Error(`${file}: ${JSON.stringify(out.errors[0])}`)
  return { format: 'module', source: out.code, shortCircuit: true }
}
