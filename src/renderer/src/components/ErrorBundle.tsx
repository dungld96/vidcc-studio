import { useState } from 'react'
import { api, errMsg } from '../lib'

const HINT = 'Gom log, trạng thái và nhật ký hoạt động thành một file .zip để gửi khi gặp sự cố. ' +
  'Không có ảnh, video, audio, kịch bản hay mật khẩu/token; có đường dẫn thư mục và nội dung trò chuyện với agent.'

/** "Gói lỗi" (0.4): a project's bundle, or the app's alone when projectId is null. */
export function ErrorBundleButton(props: { projectId: string | null }) {
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle')
  const [msg, setMsg] = useState('')
  const make = async () => {
    setState('busy')
    try {
      const path = await api.errorBundle(props.projectId)
      if (path) { setState('saved'); setMsg(`Đã lưu: ${path}`) } else setState('idle')
    } catch (e) {
      setState('failed'); setMsg(errMsg(e))
    }
  }
  return (
    <button className="ghost" title={state === 'saved' || state === 'failed' ? msg : HINT} disabled={state === 'busy'} onClick={make}>
      {state === 'busy' ? 'Đang gom…' : state === 'saved' ? '✓ Gói lỗi' : state === 'failed' ? '✗ Gói lỗi' : 'Gói lỗi'}
    </button>
  )
}
