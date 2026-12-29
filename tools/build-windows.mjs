// Builds the Windows installer: node tools/build-windows.mjs
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

execFileSync(process.execPath, ['tools/fetch-ffmpeg.mjs'], { stdio: 'inherit' })

// Rust keeps source paths for crash messages, which would publish the name of
// the account that built it.
const flags = [[process.env.CARGO_HOME ?? join(homedir(), '.cargo'), 'cargo'], [resolve('.'), 'coax']]
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.map(([from, to]) => `--remap-path-prefix=${from}=${to}`).join('\x1f') }
const build = spawnSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', ...process.argv.slice(2)], { stdio: 'inherit', env })
if (build.status !== 0) process.exit(build.status ?? 1)

const program = readFileSync('target/release/coax.exe').toString('latin1').toLowerCase()
for (const path of [homedir(), homedir().replaceAll('\\', '/')]) {
  if (program.includes(path.toLowerCase())) throw new Error('coax.exe still contains a path from this computer')
}
