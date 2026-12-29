// Prepares the files in release/ for publishing: signs what the desktop apps
// install by themselves, and writes the list every app reads to find updates.
//   node tools/release.mjs
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const key = process.env.COAX_UPDATER_KEY ?? join(homedir(), '.coax/updater.key')
const { pubkey } = JSON.parse(readFileSync('apps/desktop/tauri.conf.json', 'utf8')).plugins.updater
// Signed with any other key, no installed Coax would accept them.
if (readFileSync(`${key}.pub`, 'utf8').trim() !== pubkey) throw new Error('This is not the key the apps know.')

const files = {
  windows: `Coax_${version}_x64-setup.exe`,
  mac: `Coax_${version}_aarch64.app.tar.gz`,
  dmg: `Coax_${version}_aarch64.dmg`,
  android: 'coax-android-tv.apk',
  webos: `app.coaxtv.player_${version}_all.ipk`,
}
const missing = Object.values(files).filter((name) => !existsSync(join('release', name)))
if (missing.length) throw new Error(`Missing from release/: ${missing.join(', ')}`)

const url = (name) => `https://github.com/404Developer/coax/releases/download/v${version}/${name}`
const hash = (name) => createHash('sha256').update(readFileSync(join('release', name))).digest('hex')
const signed = (name) => {
  execFileSync(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'signer', 'sign', '--app-version', version, '-f', key, '-p', '', join('release', name)], { stdio: 'ignore' })
  return { url: url(name), signature: readFileSync(join('release', `${name}.sig`), 'utf8').trim() }
}

writeFileSync('release/latest.json', `${JSON.stringify({
  version,
  pub_date: new Date().toISOString(),
  platforms: { 'windows-x86_64': signed(files.windows), 'darwin-aarch64': signed(files.mac) },
  // Android checks the signature inside the file; the Homebrew Channel wants a checksum.
  android: { url: url(files.android) },
  webos: { url: url(files.webos), sha256: hash(files.webos) },
}, null, 2)}\n`)
const all = [...Object.values(files), 'latest.json']
writeFileSync('release/SHA256SUMS.txt', all.map((name) => `${hash(name)} *${name}\n`).join(''))
console.log(`Publish together as v${version}:\n${[...all, 'SHA256SUMS.txt'].map((name) => `  release/${name}`).join('\n')}`)
