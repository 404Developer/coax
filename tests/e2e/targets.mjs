// Starts one isolated copy of the app: own profile, own mock provider.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { attach, sleep, until } from './cdp.mjs'

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium-browser']
let nextPort = 21000 + Math.floor(Math.random() * 20000)
export const freePort = () => nextPort++

export async function startMock(host = '127.0.0.1') {
  const port = freePort()
  const child = spawn(process.execPath, ['tools/mock-provider/server.mjs'], { env: { ...process.env, PORT: String(port), HOST: host }, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((ready, fail) => {
    child.stdout.on('data', (text) => String(text).includes('ready') && ready())
    child.on('exit', (code) => fail(new Error(`The mock provider stopped with code ${code}`)))
  })
  const local = `http://127.0.0.1:${port}`
  return {
    port,
    url: local,
    stats: async (provider = 'harbour') => (await (await fetch(`${local}/stats`)).json())[provider],
    control: (query) => fetch(`${local}/${query}`),
    stop: () => child.kill(),
  }
}

function serve(dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp4': 'video/mp4' }
  const server = createServer((request, response) => {
    const file = join(dir, new URL(request.url, 'http://x').pathname.replace(/\/$/, '/index.html'))
    if (!resolve(file).startsWith(resolve(dir)) || !existsSync(file)) return response.writeHead(404).end()
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file))
  })
  return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)))
}

const wipe = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* still locked; the system cleans its temp folder */ } }

/** The interface alone in a browser; `exe` can be an old Chromium. */
async function inBrowser(build, { exe = process.env.COAX_BROWSER ?? BROWSERS.find(existsSync), file = false, query = '', args = [] } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'coax-e2e-'))
  const server = file ? null : await serve(`dist/${build}`)
  const url = file ? `file:///${resolve(`dist/${build}/index.html`).replace(/\\/g, '/')}${query}` : `http://127.0.0.1:${server.address().port}/${query}`
  let child
  const open = async () => {
    const port = freePort()
    child = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1920,1080', ...args, 'about:blank'], { stdio: 'ignore' })
    const page = await attach(port)
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
    await page.send('Page.navigate', { url })
    return page
  }
  const shut = async (page) => {
    await page.send('Browser.close').catch(() => {})
    page.close()
    await sleep(300)
    child.kill()
  }
  return { open, shut, files: () => [], clean: () => { server?.close(); wipe(profile) } }
}

async function inWindows() {
  const exe = resolve(process.env.COAX_EXE ?? 'target/release/coax.exe')
  const data = mkdtempSync(join(tmpdir(), 'coax-e2e-'))
  let child
  return {
    async open() {
      const port = freePort()
      child = spawn(exe, [], {
        stdio: 'ignore',
        env: { ...process.env, COAX_DATA_DIR: join(data, 'coax'), WEBVIEW2_USER_DATA_FOLDER: join(data, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --mute-audio` },
      })
      const page = await attach(port, (t) => t.url.includes('tauri.localhost'))
      // Tests hold a fixed layout whatever the screen scaling.
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 0, mobile: false })
      return page
    },
    async shut(page) {
      page.close()
      child.kill()
      await until('the app to exit', () => child.exitCode !== null || child.signalCode !== null, 8000)
      await sleep(400)
    },
    /** Everything the app itself wrote to disk. */
    files: () => readdirSync(join(data, 'coax')).map((name) => join(data, 'coax', name)).filter((f) => statSync(f).isFile()),
    clean: () => wipe(data),
  }
}

export const TARGETS = {
  web: () => inBrowser('web'),
  webtv: () => inBrowser('web', { query: '?tv' }),
  windows: inWindows,
}
