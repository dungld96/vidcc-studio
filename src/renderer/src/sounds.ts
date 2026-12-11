// Vietnamese names of the sounds made by toolkit/sfx.py (the toolkit's own descriptions are in English, for the agent).
export const SOUND_VI: Record<string, string> = {
  whoosh: 'Vút (chuyển cảnh êm)', swoosh: 'Vút nhanh (chuyển cảnh gọn)', boom: 'Bùm trầm (tiêu đề, tiết lộ)',
  riser: 'Dâng lên (dồn tới một khoảnh khắc)', pop: 'Bụp nhẹ (hiện chữ, hiện bản đồ)', ding: 'Đinh (con số bất ngờ)',
  click: 'Tách (mục trong danh sách)', tick: 'Đồng hồ tích tắc (nền)', heartbeat: 'Nhịp tim (nền, hồi hộp)',
  wind: 'Gió (nền)', rain: 'Mưa (nền)', sea: 'Sóng biển (nền)', fire: 'Lửa lách tách (nền)',
  rumble: 'Ầm ì xa (nền: sấm, pháo xa)', drone: 'Âm trầm kéo dài (nền, bí ẩn)'
}
export const soundName = (s: string | null | undefined) => (s ? SOUND_VI[s] ?? s : '— không —')

export const PALETTES: [string, string][] = [
  ['chamber', 'Piano mộc + dàn dây (trầm, chậm: tài liệu, kể chuyện)'],
  ['bright', 'Tươi sáng: marimba rải, bass gảy, shaker (nhanh, vui)'],
  ['ambient', 'Ambient: nền dây kéo dài, không nhịp, nốt piano lẻ (bí ẩn, khoa học, ru ngủ, hiện đại)']
]
