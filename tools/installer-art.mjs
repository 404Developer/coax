// Draws the installer's pictures from the brand files, for each screen scale:
//   node tools/installer-art.mjs
// Needs ffmpeg on the path. Run it again only when the brand files change.
import { execFileSync } from 'node:child_process'

const out = 'apps/desktop/installer/art'
const draw = (args, file) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, '-frames:v', '1', '-pix_fmt', 'bgr24', `${out}/${file}`], { stdio: 'inherit' })

for (const scale of [100, 125, 150, 200]) {
  const px = (n) => Math.round((n * scale) / 100)
  draw(['-f', 'lavfi', '-i', `color=0x14120F:s=${px(148)}x${px(38)}`, '-i', 'brand/wordmarks/coax-wordmark-on-dark.png', '-filter_complex',
    `[1]scale=${px(148)}:${px(38)}:flags=lanczos[w];[0][w]overlay=format=rgb`], `wordmark-${scale}.bmp`)
  draw(['-f', 'lavfi', '-i', `color=0x1E1B17:s=${px(260)}x${px(400)}`, '-i', 'brand/logos/coax-mark-on-dark.png', '-filter_complex',
    `[1]scale=${px(420)}:${px(420)}:flags=lanczos[m];[0][m]overlay=x=${px(44)}:y=${px(-10)}:format=rgb`], `side-${scale}.bmp`)
}
