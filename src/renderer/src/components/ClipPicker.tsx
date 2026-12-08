import { useEffect, useState } from 'react'
import type { StockClip, StockKind } from '@shared/types'
import { api, errMsg } from '../lib'

const ADD = '__add__'

/** Two selects (intro / outro) backed by the channel's clip library (3.5). "" means none. */
export default function ClipPicker(props: { channelId: string; intro: string | null; outro: string | null; onChange: (kind: StockKind, id: string | null) => void }) {
  const [clips, setClips] = useState<StockClip[]>([])
  const [err, setErr] = useState('')
  useEffect(() => { api.stock.list(props.channelId).then(setClips).catch((e) => setErr(errMsg(e))) }, [props.channelId])

  const pick = async (kind: StockKind, v: string) => {
    setErr('')
    if (v === ADD) {
      try {
        const c = await api.stock.add(props.channelId, kind)
        if (c) {
          setClips(await api.stock.list(props.channelId))
          props.onChange(kind, c.id)
        }
      } catch (e) { setErr(errMsg(e)) }
      return
    }
    props.onChange(kind, v || null)
  }

  const one = (kind: StockKind, value: string | null) => {
    const list = clips.filter((c) => c.kind === kind)
    const cur = list.find((c) => c.id === value)
    return (
      <label className="field">
        <span>{kind === 'intro' ? 'Intro (đầu video)' : 'Outro (cuối video)'}</span>
        <select value={value || ''} onChange={(e) => pick(kind, e.target.value)} className={!value ? 'unset' : ''}>
          <option value="">— Không dùng —</option>
          {value && !cur && <option value={value}>(clip không còn trong thư viện kênh)</option>}
          {list.map((c) => <option key={c.id} value={c.id}>{c.name}{c.missing ? ' (mất file)' : ''}</option>)}
          <option value={ADD}>+ Thêm {kind} mới từ file…</option>
        </select>
        {cur && <video className="clip-preview" src={`vidcc://stock/${cur.id}`} muted preload="metadata" controls />}
      </label>
    )
  }

  return (
    <div>
      <div className="grid2">
        {one('intro', props.intro)}
        {one('outro', props.outro)}
      </div>
      {err && <div className="banner error" onClick={() => setErr('')}>{err}</div>}
    </div>
  )
}
