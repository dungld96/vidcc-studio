// Copying user files without blocking the main process (H4): a 2 GB input used to freeze the
// whole app (every window, every project, the agent feed) for as long as the disk took.
import { createReadStream, createWriteStream } from 'node:fs'
import { readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** Files a folder copy never takes: OS clutter and hidden files. */
export function isSystemFile(name: string): boolean {
  return name.startsWith('.') || /^(thumbs\.db|desktop\.ini|ehthumbs\.db|icon\r)$/i.test(name) || name.startsWith('~$')
}

export interface CopyItem { src: string; dest: string; size: number }

/** The plain files of a folder (no sub-folders, no system files), with their sizes. */
export async function folderFiles(src: string, destDir: string): Promise<CopyItem[]> {
  const out: CopyItem[] = []
  for (const name of await readdir(src)) {
    if (isSystemFile(name)) continue
    try {
      const st = await stat(join(src, name))
      if (st.isFile()) out.push({ src: join(src, name), dest: join(destDir, name), size: st.size })
    } catch { /* vanished or unreadable: skipped */ }
  }
  return out
}

/** A destination that already holds a file of the same size is taken as copied ("Nhập lại"). */
export async function alreadyThere(dest: string, size: number): Promise<boolean> {
  try { return (await stat(dest)).size === size } catch { return false }
}

/**
 * Copy files one by one through `<dest>.part` (renamed when complete), reporting bytes as they
 * go. Aborting stops at once and removes the partial file; nothing half-copied keeps a real name.
 */
export async function copyFiles(items: CopyItem[], signal: AbortSignal,
  onProgress: (done: number, total: number, name: string) => void, skipExisting = false): Promise<string[]> {
  const total = items.reduce((a, b) => a + b.size, 0)
  let done = 0
  const copied: string[] = []
  for (const it of items) {
    signal.throwIfAborted()
    const name = basename(it.dest)
    if (skipExisting && await alreadyThere(it.dest, it.size)) {
      done += it.size
      onProgress(done, total, name)
      continue
    }
    const part = `${it.dest}.part`
    let last = 0
    const count = new Transform({
      transform(chunk: Buffer, _e, cb) {
        done += chunk.length
        if (Date.now() - last > 200) { last = Date.now(); onProgress(done, total, name) }
        cb(null, chunk)
      }
    })
    try {
      await pipeline(createReadStream(it.src), count, createWriteStream(part), { signal })
      await rename(part, it.dest)
    } catch (e) {
      await rm(part, { force: true })
      throw e
    }
    copied.push(name)
    onProgress(done, total, name)
  }
  return copied
}

/** Copy one file without blocking (music track, intro/outro clip). */
export async function copyOne(src: string, dest: string, signal?: AbortSignal): Promise<void> {
  const { size } = await stat(src)
  await copyFiles([{ src, dest, size }], signal ?? new AbortController().signal, () => {})
}
