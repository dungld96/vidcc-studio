// Channel clip library (intros / outros). Files are copied into
// <userData>/stock/files so projects keep working if the original is moved.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { StockClip, StockKind } from '@shared/types'
import { copyOne } from './copy'

const root = () => join(app.getPath('userData'), 'stock')
const libFile = () => join(root(), 'library.json')

export function listStock(): StockClip[] {
  try {
    const items = JSON.parse(readFileSync(libFile(), 'utf-8')) as StockClip[]
    return items.map((c) => ({ ...c, missing: !existsSync(c.path) }))
  } catch {
    return []
  }
}

function save(items: StockClip[]) {
  mkdirSync(root(), { recursive: true })
  writeFileSync(libFile(), JSON.stringify(items.map(({ missing: _m, ...c }) => c), null, 1), 'utf-8')
}

export async function addStock(kind: StockKind, src: string, name?: string): Promise<StockClip> {
  const id = randomUUID()
  const dir = join(root(), 'files')
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, `${kind}_${id.slice(0, 8)}${extname(src).toLowerCase() || '.mp4'}`)
  await copyOne(src, dest)   // intros can be large: never block the app
  const clip: StockClip = {
    id, kind, name: name || basename(src, extname(src)), path: dest, size: statSync(dest).size, addedAt: Date.now()
  }
  save([...listStock(), clip])
  return clip
}

export function renameStock(id: string, name: string): void {
  save(listStock().map((c) => (c.id === id ? { ...c, name } : c)))
}

export function removeStock(id: string): void {
  const items = listStock()
  const c = items.find((x) => x.id === id)
  if (c && existsSync(c.path)) unlinkSync(c.path)
  save(items.filter((x) => x.id !== id))
}

export function getStock(id: string | null | undefined): StockClip | null {
  if (!id) return null
  return listStock().find((c) => c.id === id) ?? null
}
