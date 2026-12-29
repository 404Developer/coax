// Builds the Mac app and its disk image, on a Mac: node tools/build-mac.mjs
// Set APPLE_SIGNING_IDENTITY to sign it; without, it only runs after the viewer
// allows it in System Settings.
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { masked, refusePaths } from './private-paths.mjs'

if (process.platform !== 'darwin') throw new Error('The Mac app can only be built on a Mac.')
execFileSync(process.execPath, ['tools/build-ffmpeg-mac.mjs'], { stdio: 'inherit' })

// Apple's chips only run signed programs; "-" is a signature without a name.
// CI keeps the disk image tool from opening Finder windows to arrange icons.
const env = { APPLE_SIGNING_IDENTITY: '-', CI: 'true', ...process.env, ...masked }
// Tauri signs the app but not the programs among its resources.
if (env.APPLE_SIGNING_IDENTITY !== '-') {
  execFileSync('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', env.APPLE_SIGNING_IDENTITY, 'apps/desktop/ffmpeg/ffmpeg'], { stdio: 'inherit' })
}
const build = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', ...process.argv.slice(2)], { stdio: 'inherit', env })
if (build.status !== 0) process.exit(build.status ?? 1)

const app = readFileSync('target/release/coax')
refusePaths('coax', app)
if (app.includes('COAX_DRIVE_PORT')) throw new Error('This build can be driven by tests. Build it without that feature.')
refusePaths('ffmpeg', readFileSync('apps/desktop/ffmpeg/ffmpeg'))
// What an installed Coax downloads to update itself. Without the variable, tar adds hidden files that break the signature.
execFileSync('tar', ['-czf', 'Coax.app.tar.gz', 'Coax.app'], { cwd: 'target/release/bundle/macos', env: { ...process.env, COPYFILE_DISABLE: '1' } })
