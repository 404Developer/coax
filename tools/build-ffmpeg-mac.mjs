// Builds the FFmpeg that ships with the Mac app, from the official source and
// under the LGPL. Nobody publishes such a build. Takes a few minutes, once.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'

const NAME = 'ffmpeg-8.1.3'
const URL = `https://ffmpeg.org/releases/${NAME}.tar.xz`
const SHA256 = '7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3'
// Nothing from Homebrew may slip in: other Macs don't have it.
const OPTIONS = ['--disable-autodetect', '--enable-videotoolbox', '--enable-audiotoolbox', '--enable-zlib', '--disable-doc', '--disable-ffplay', '--disable-ffprobe', '--disable-debug', '--extra-cflags=-mmacosx-version-min=12.0', '--extra-ldflags=-mmacosx-version-min=12.0']
const out = 'apps/desktop/ffmpeg'
if (process.argv.includes('--about')) {
  console.log(JSON.stringify({ ffmpeg: NAME, url: URL }))
  process.exit()
}

const label = `${NAME} ${process.arch} ${OPTIONS.join(' ')}`

if (existsSync(join(out, 'version.txt')) && readFileSync(join(out, 'version.txt'), 'utf8').trim() === label) process.exit()
console.log(`Building ${NAME}`)
const response = await fetch(URL)
if (!response.ok) throw new Error(`Download failed with status ${response.status}`)
const data = Buffer.from(await response.arrayBuffer())
const actual = createHash('sha256').update(data).digest('hex')
if (actual !== SHA256) throw new Error(`Checksum mismatch: ${actual}`)

const work = 'target/ffmpeg'
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'ffmpeg.tar.xz'), data)
execFileSync('tar', ['-xf', 'ffmpeg.tar.xz'], { cwd: work })
const source = resolve(work, NAME)
// A neutral prefix: it ends up inside the program.
execFileSync('./configure', ['--prefix=/usr/local', ...OPTIONS], { cwd: source, stdio: ['ignore', 'ignore', 'inherit'] })
execFileSync('make', [`-j${cpus().length}`, 'ffmpeg'], { cwd: source, stdio: ['ignore', 'ignore', 'ignore'] })

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(source, 'ffmpeg'), join(out, 'ffmpeg'))
cpSync(join(source, 'COPYING.LGPLv2.1'), join(out, 'LICENSE.txt'))
writeFileSync(join(out, 'version.txt'), `${label}\n`)
rmSync(work, { recursive: true, force: true })
