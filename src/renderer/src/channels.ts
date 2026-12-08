import { useEffect, useState } from 'react'
import type { ChannelSummary } from '@shared/types'
import { api } from './lib'

/** The channels (3.5), kept current; null while loading. */
export function useChannels(): ChannelSummary[] | null {
  const [list, setList] = useState<ChannelSummary[] | null>(null)
  useEffect(() => {
    const load = () => api.channels.list().then(setList).catch(() => setList([]))
    load()
    return api.onPush((ev) => { if (ev.kind === 'channels-changed' || ev.kind === 'projects-changed') load() })
  }, [])
  return list
}
