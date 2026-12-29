// Downloads the LGPL build of FFmpeg that ships with the Windows app.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NAME = 'ffmpeg-n8.1.3-1018-g945159fc5b-win64-lgpl-shared-8.1'
const URL = `https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/${NAME}.zip`
const SHA256 = 'ee25bbe9f737686b2184ff119cada3f3db3371e73d9a5839c63feaee84537d4e'
const out = 'apps/desktop/ffmpeg'

if (process.argv.includes('--about')) {
  console.log(JSON.stringify({ ffmpeg: NAME, url: URL }))
  process.exit()
}

if (existsSync(join(out, 'version.txt')) && readFileSync(join(out, 'version.txt'), 'utf8').trim() === NAME) process.exit()
console.log(`Downloading ${NAME}`)
const response = await fetch(URL)
if (!response.ok) throw new Error(`Download failed with status ${response.status}`)
const data = Buffer.from(await response.arrayBuffer())
const actual = createHash('sha256').update(data).digest('hex')
if (actual !== SHA256) throw new Error(`Checksum mismatch: ${actual}`)

const work = 'target/ffmpeg'
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'ffmpeg.zip'), data)
// Windows ships bsdtar, which reads zip files; plain `tar` may be Git's.
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'bsdtar'
execFileSync(tar, ['-xf', 'ffmpeg.zip'], { cwd: work })

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const bin = join(work, NAME, 'bin')
for (const file of readdirSync(bin)) if (file === 'ffmpeg.exe' || file.endsWith('.dll')) cpSync(join(bin, file), join(out, file))
cpSync(join(work, NAME, 'LICENSE.txt'), join(out, 'LICENSE.txt'))
writeFileSync(join(out, 'version.txt'), `${NAME}\n`)
rmSync(work, { recursive: true, force: true })
