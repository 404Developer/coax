// Copies the built interface into the Android project and runs Gradle.
//   node tools/android.mjs assembleRelease
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const www = 'apps/android/app/src/main/assets/www'
if (!existsSync('dist/android/index.html')) throw new Error('Build the interface first: npm run ui:android')
rmSync(www, { recursive: true, force: true })
cpSync('dist/android', www, { recursive: true })
cpSync('THIRD-PARTY.md', join(www, 'THIRD-PARTY.md'))

const env = { ...process.env }
const sdk = env.ANDROID_HOME ?? [join(env.LOCALAPPDATA ?? '', 'Android/Sdk'), join(homedir(), 'Android/Sdk'), join(homedir(), 'Library/Android/sdk')].find(existsSync)
if (!sdk) throw new Error('Android SDK not found. Set ANDROID_HOME.')
env.ANDROID_HOME = sdk
const jdk = join(env.LOCALAPPDATA ?? '', 'Programs/coax-toolchain/jdk-21')
if (!env.JAVA_HOME && existsSync(jdk)) env.JAVA_HOME = jdk

const wrapper = resolve('apps/android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
const run = spawnSync(`"${wrapper}"`, process.argv.slice(2), { cwd: 'apps/android', env, stdio: 'inherit', shell: true })
process.exit(run.status ?? 1)
