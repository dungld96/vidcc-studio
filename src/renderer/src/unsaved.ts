// Unsaved edits on a page (the channel page): leaving it asks first, so nothing is lost without a word.
let guard: (() => boolean) | null = null

/** The page with edits registers a check (true = there is something unsaved); null when it goes away. */
export function setUnsavedGuard(fn: (() => boolean) | null): void {
  guard = fn
}

/** Before navigating: true when there is nothing unsaved, or the human agrees to drop it. */
export function confirmLeave(): boolean {
  if (!guard?.()) return true
  const ok = window.confirm('Trang kênh còn thay đổi chưa lưu. Rời trang và bỏ các thay đổi đó?')
  if (ok) guard = null
  return ok
}
