// Copies the fonts the renderer and the thumbnail skill draw text with into toolkit/fonts (M3):
// Noto Serif JP Bold + Noto Sans JP Bold for Japanese, and (3.5) Be Vietnam Pro ExtraBold + Noto Serif
// Bold for Latin-script channels (English, Vietnamese with every diacritic, …), all SIL OFL 1.1, from
// exact-pinned npm packages, so every machine renders the same typeface. Runs on postinstall; the files
// are not committed.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'toolkit', 'fonts')
const fonts = [
  ['@expo-google-fonts/noto-serif-jp/700Bold/NotoSerifJP_700Bold.ttf', 'NotoSerifJP-Bold.ttf'],
  ['@expo-google-fonts/noto-sans-jp/700Bold/NotoSansJP_700Bold.ttf', 'NotoSansJP-Bold.ttf'],
  ['@expo-google-fonts/noto-sans-jp/LICENSE_FONT', 'OFL.txt'],
  ['@expo-google-fonts/be-vietnam-pro/800ExtraBold/BeVietnamPro_800ExtraBold.ttf', 'BeVietnamPro-ExtraBold.ttf'],
  ['@expo-google-fonts/be-vietnam-pro/LICENSE_FONT', 'OFL-BeVietnamPro.txt'],
  ['@expo-google-fonts/noto-serif/700Bold/NotoSerif_700Bold.ttf', 'NotoSerif-Bold.ttf'],
  ['@expo-google-fonts/noto-serif/LICENSE_FONT', 'OFL-NotoSerif.txt']
]
mkdirSync(out, { recursive: true })
let missing = 0
for (const [src, name] of fonts) {
  const from = join(root, 'node_modules', src)
  if (!existsSync(from)) { console.warn(`fonts: ${src} not installed; text falls back to system fonts`); missing++; continue }
  copyFileSync(from, join(out, name))
}
if (!missing) console.log(`fonts: Noto Serif/Sans JP Bold, Be Vietnam Pro ExtraBold, Noto Serif Bold -> ${out}`)
