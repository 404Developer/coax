// Builds the webOS package: node tools/build-webos.mjs
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const run = (script, ...args) => execFileSync(process.execPath, [script, ...args], { stdio: 'inherit' })
run('tools/build-wasm.mjs')
run('node_modules/vite/bin/vite.js', 'build', '--mode', 'webos', '--logLevel', 'warn')

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const out = 'apps/webos/build'
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'app'), { recursive: true })
cpSync('dist/webos', join(out, 'app'), { recursive: true })
cpSync('apps/webos/app', join(out, 'app'), { recursive: true })
cpSync('apps/webos/service', join(out, 'service'), { recursive: true })
cpSync('THIRD-PARTY.md', join(out, 'app/THIRD-PARTY.md'))
for (const file of ['app/appinfo.json', 'service/package.json']) {
  const path = join(out, file)
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), version }, null, 2))
}
// The page is already minified, and ares' own minifier predates this syntax.
run('node_modules/@webos-tools/cli/bin/ares-package.js', '--no-minify', '--outdir', out, join(out, 'app'), join(out, 'service'))
console.log(readdirSync(out).filter((f) => f.endsWith('.ipk')).join('\n'))
