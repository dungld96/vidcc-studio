import type { ReactNode } from 'react'

export interface ConfirmState {
  title: string
  body: ReactNode
  confirm: string
  cancel: string
  onConfirm: () => void
}

export default function ConfirmModal({ state, close }: { state: ConfirmState | null; close: () => void }) {
  if (!state) return null
  return (
    <div className="modal" onClick={close}>
      <div className="modal-body confirm" onClick={(e) => e.stopPropagation()} role="alertdialog" aria-labelledby="confirm-title">
        <h3 id="confirm-title">⚠ {state.title}</h3>
        <div className="confirm-body">{state.body}</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="primary" autoFocus onClick={close}>{state.cancel}</button>
          <button className="ghost" onClick={() => { close(); state.onConfirm() }}>{state.confirm}</button>
        </div>
      </div>
    </div>
  )
}

/** Build the "intro/outro not chosen" warning, or null when both are set. */
export function introOutroWarning(intro: unknown, outro: unknown, proceedLabel: string, onConfirm: () => void): ConfirmState | null {
  const missing = [!intro && 'intro', !outro && 'outro'].filter(Boolean) as string[]
  if (!missing.length) return null
  return {
    title: `Chưa chọn ${missing.join(' và ')}`,
    body: (
      <>
        <p>Video sẽ được ghép <b>không có {missing.join(' và ')}</b> của kênh.</p>
        <p className="small muted">Bạn có thể chọn hoặc đổi intro/outro bất cứ lúc nào ở tab Bàn giao rồi ghép lại; phần hình không phải render lại.</p>
      </>
    ),
    cancel: 'Quay lại chọn',
    confirm: `Tiếp tục không có ${missing.join('/')} — ${proceedLabel}`,
    onConfirm
  }
}
