// Builds the Windows installer: node tools/build-windows.mjs
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { masked, refusePaths } from './private-paths.mjs'

execFileSync(process.execPath, ['tools/fetch-ffmpeg.mjs'], { stdio: 'inherit' })

const env = { ...process.env, ...masked }
const build = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', ...process.argv.slice(2)], { stdio: 'inherit', env })
if (build.status !== 0) process.exit(build.status ?? 1)

refusePaths('coax.exe', readFileSync('target/release/coax.exe'))
