import { BrowserWindow } from 'electron'
import type { PushEvent } from '@shared/types'

export function push(ev: PushEvent): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('vidcc:push', ev)
  }
}
