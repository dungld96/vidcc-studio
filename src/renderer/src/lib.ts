import type { LockInfo, ProjectSnapshot, StageName, StageStatus } from '@shared/types'

export const api = window.vidcc

export const STAGE_LABEL: Record<StageName, string> = {
  ingest: 'Tiếp nhận',
  analyze: 'Phân tích',
  research: 'Tìm tư liệu',
  review_assets: 'Duyệt tư liệu',
  plan: 'Kế hoạch cảnh',
  render: 'Dựng video',
  qa: 'Kiểm tra',
  deliver: 'Bàn giao'
}

export const STATUS_LABEL: Record<StageStatus, string> = {
  pending: 'Chưa làm',
  running: 'Đang chạy',
  waiting: 'Chờ bạn',
  done: 'Xong',
  failed: 'Lỗi',
  skipped: 'Bỏ qua',
  interrupted: 'Bị ngắt'
}

/** URL for a file inside a project, served by the main process with Range support. */
export function fileUrl(projectId: string, rel: string | null | undefined, bust?: number | string): string {
  if (!rel) return ''
  const path = rel.split('/').map(encodeURIComponent).join('/')
  return `vidcc://p/${projectId}/${path}${bust ? `?v=${bust}` : ''}`
}

/** The agent's render / assemble / music run holds the render lock (an app job shows as a job). */
export function agentRendering(locks: Record<string, LockInfo>): LockInfo | null {
  const l = locks.render
  return l && l.owner !== 'app' ? l : null
}

/** How far the rendered segments lag behind the current plan (from work/segments/status.json). */
export function segmentSummary(snap: ProjectSnapshot) {
  const stale = snap.segments.filter((s) => s.state === 'stale').length
  const missing = snap.segments.filter((s) => s.state === 'missing' || (!s.state && !s.rendered)).length
  const final = snap.outputs.find((o) => o.name === 'final.mp4')
  return { stale, missing, todo: stale + missing, checking: snap.segmentsChecking, final }
}

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export function fmtBytes(n: number): string {
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} MB`
  return `${Math.ceil(n / 1e3)} KB`
}

export function ago(ms: number): string {
  const d = (Date.now() - ms) / 1000
  if (d < 60) return 'vừa xong'
  if (d < 3600) return `${Math.floor(d / 60)} phút trước`
  if (d < 86400) return `${Math.floor(d / 3600)} giờ trước`
  return new Date(ms).toLocaleDateString('vi-VN')
}

export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}
