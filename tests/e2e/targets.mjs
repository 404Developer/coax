// Starts one isolated copy of the app: own profile, own mock provider.
import { execFileSync, spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect, createServer as createProbe } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { attach, sleep, until } from './cdp.mjs'

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium-browser']
/** The system knows which ports are free; several runs share this computer. */
export const freePort = () => new Promise((done) => {
  const probe = createProbe().listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => done(port))
  })
})

export async function startMock({ host = '127.0.0.1', args = [] } = {}) {
  const port = await freePort()
  const child = spawn(process.execPath, ['tools/mock-provider/server.mjs', ...args], { env: { ...process.env, PORT: String(port), HOST: host }, stdio: ['ignore', 'pipe', 'inherit'] })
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

// A window another one covers counts as hidden, and a hidden app shows no previews.
// Repeats what tauri.conf.json switches off, as only the last list counts.
const UNCOVERED = '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding'

const wipe = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* still locked; the system cleans its temp folder */ } }

const everyFile = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))

/** The interface alone in a browser; `exe` can be an old Chromium. */
async function inBrowser(build, { exe = process.env.COAX_BROWSER ?? BROWSERS.find(existsSync), file = false, query = '', args = [], before = '', codecs = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'coax-e2e-'))
  const server = file ? null : await serve(`dist/${build}`)
  const url = file ? `file:///${resolve(`dist/${build}/index.html`).replace(/\\/g, '/').replace(/^\//, '')}${query}` : `http://127.0.0.1:${server.address().port}/${query}`
  let child
  const open = async () => {
    const port = await freePort()
    child = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
      // A window another one covers counts as hidden, and hidden TV apps stop playing.
      '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--window-size=1920,1080', ...args, 'about:blank'], { stdio: 'ignore' })
    const page = await attach(port)
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
    // Headless Edge hides its page after a few seconds, and hidden TV apps stop playing.
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
    if (before) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: before })
    await page.send('Page.navigate', { url })
    page.codecs = codecs
    if (!codecs) page.moving = async () => ({ skipped: 'this engine build has no video codecs' })
    return page
  }
  const shut = async (page) => {
    // Old engines close without answering.
    await Promise.race([page.send('Browser.close').catch(() => {}), sleep(1500)])
    page.close()
    // A browser started while the old one still runs would just join it.
    const gone = () => child.exitCode !== null || child.signalCode !== null
    await until('the browser to exit', gone, 4000).catch(() => child.kill())
    await until('the browser to exit', gone, 8000)
    await sleep(200)
  }
  return { open, shut, files: () => everyFile(profile), clean: () => { server?.close(); wipe(profile) } }
}

/** What Windows itself says about a program's window. It only looks. */
function windowOf(pid) {
  const script = `Add-Type -Namespace W -Name U -MemberDefinition '
    [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
    [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int i);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr after, string c, IntPtr n);'
  $h = [IntPtr]::Zero; $of = [uint32]0
  do { $h = [W.U]::FindWindowExW([IntPtr]::Zero, $h, 'Tauri Window', [IntPtr]::Zero); [void][W.U]::GetWindowThreadProcessId($h, [ref]$of) } while ($h -ne [IntPtr]::Zero -and $of -ne ${pid})
  if ($h -eq [IntPtr]::Zero) { exit 1 }
  $r = New-Object W.U+R; [void][W.U]::GetWindowRect($h, [ref]$r)
  @{ onTop = [bool]([W.U]::GetWindowLongW($h, -20) -band 8); away = [W.U]::IsIconic($h); left = $r.l; top = $r.t; width = $r.r - $r.l; height = $r.b - $r.t } | ConvertTo-Json -Compress`
  return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
}

async function inWindows({ pairPort, pairAs = '' } = {}) {
  // A port of their own keeps tests away from each other and from real TVs.
  pairPort ??= await freePort()
  const exe = resolve(process.env.COAX_EXE ?? 'target/release/coax.exe')
  const data = mkdtempSync(join(tmpdir(), 'coax-e2e-'))
  let child
  return {
    pairPort,
    /** How it finds others from the next start on; see `test` in apps/desktop/src/near.rs. */
    pairAs,
    async open() {
      const port = await freePort()
      child = spawn(exe, [], {
        stdio: 'ignore',
        env: { ...process.env, COAX_DATA_DIR: join(data, 'coax'), COAX_PAIR_TEST: `${pairPort}${this.pairAs}`, WEBVIEW2_USER_DATA_FOLDER: join(data, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --mute-audio ${UNCOVERED}` },
      })
      const page = await attach(port, (t) => t.url.includes('tauri.localhost'))
      // Tests hold a fixed layout whatever the screen scaling.
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 0, mobile: false })
      page.window = () => windowOf(child.pid)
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

// ---- Mac ---------------------------------------------------------------------

/** What a key types and its number on a Mac keyboard. */
const MAC_KEYS = {
  ArrowUp: ['\uF700', 126], ArrowDown: ['\uF701', 125], ArrowLeft: ['\uF702', 123], ArrowRight: ['\uF703', 124], PageUp: ['\uF72C', 116], PageDown: ['\uF72D', 121],
  Enter: ['\r', 36], Escape: ['\x1b', 53], Backspace: ['\x7f', 51], Tab: ['\t', 48], ' ': [' ', 49], '/': ['/', 44], f: ['f', 3], g: ['g', 5], p: ['p', 35],
  ...Object.fromEntries([29, 18, 19, 20, 21, 23, 22, 26, 28, 25].map((code, digit) => [digit, [String(digit), code]])),
}

/** The app built with `--features drive`; see apps/desktop/src/drive.rs. */
async function onMac({ pairPort, pairAs = '' } = {}) {
  pairPort ??= await freePort()
  const bundle = resolve(process.env.COAX_APP ?? 'target/drive/release/bundle/macos/Coax.app')
  const data = mkdtempSync(join(tmpdir(), 'coax-e2e-'))
  // Started the way a viewer does: the keychain is closed to background sessions.
  const launch = (env) => execFileSync('open', ['-n', '-g', ...Object.entries({ COAX_DATA_DIR: join(data, 'coax'), ...env }).flatMap(([name, value]) => ['--env', `${name}=${value}`]), bundle])
  let pid
  return {
    pairPort,
    pairAs,
    async open() {
      const port = await freePort()
      launch({ COAX_DRIVE_PORT: port, COAX_PAIR_TEST: `${pairPort}${this.pairAs}` })
      const ask = async (path, body) => {
        const response = await fetch(`http://127.0.0.1:${port}/${path}`, body === undefined ? {} : { method: 'POST', body })
        if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`)
        return response
      }
      pid = Number(await until('the app', async () => (await ask('pid')).text(), 30000))
      const logs = []
      const act = (path, what) => ask(path, JSON.stringify(what))
      const tap = async (key, down, repeat = false) => {
        const known = MAC_KEYS[key]
        if (known) return act('key', { down, repeat, text: known[0], code: known[1] })
        // Media keys go to the system on a Mac, never to a window.
        await page.eval(`void (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('${down ? 'keydown' : 'keyup'}', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`)
      }
      const page = {
        logs,
        async eval(expression) {
          const answer = await (await ask('eval', expression)).json()
          logs.push(...answer.logs)
          if (answer.error) throw new Error(answer.error)
          return answer.value
        },
        async key(key) { await tap(key, true); await tap(key, false); await sleep(60) },
        async hold() {
          await tap('Enter', true)
          for (let i = 0; i < 9; i++) { await sleep(100); await tap('Enter', true, true) }
          await tap('Enter', false)
          await sleep(100)
        },
        async type(text) { for (const char of text) for (const down of [true, false]) await act('key', { down, text: char, code: MAC_KEYS[char]?.[1] ?? 0 }) },
        mouse: (type, x, y) => act('mouse', { type, x, y }),
        async click(x, y) { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.mouse(type, x, y) },
        async send(method, { type, x, y, button }) {
          if (method !== 'Input.dispatchMouseEvent' || button !== 'back') throw new Error(`${method} has no stand-in on a Mac`)
          // The window host passes this button on as a page event, too.
          await page.eval(`void document.elementFromPoint(${x}, ${y}).dispatchEvent(new MouseEvent('${type === 'mousePressed' ? 'mousedown' : 'mouseup'}', { button: 3, clientX: ${x}, clientY: ${y}, bubbles: true, cancelable: true }))`)
        },
        shot: async (file) => writeFileSync(file, Buffer.from(await (await ask('shot')).arrayBuffer())),
        close() {},
        buttons: async () => (await ask('buttons')).json(),
        window: async () => (await ask('window')).json(),
      }
      await until('the page', () => page.eval(`document.readyState === 'complete'`))
      return page
    },
    async shut() {
      process.kill(pid)
      await until('the app to exit', () => { try { process.kill(pid, 0) } catch { return true } }, 8000)
      await sleep(200)
    },
    files: () => readdirSync(join(data, 'coax')).map((name) => join(data, 'coax', name)).filter((f) => statSync(f).isFile()),
    clean() {
      launch({ COAX_DRIVE_FORGET: 1 })
      wipe(data)
    },
  }
}

// ---- LG webOS ------------------------------------------------------------------

/**
 * The packaged files, opened from disk as a TV does, in a given engine. The
 * real relay service runs in this process behind a stand-in for LG's bridge.
 */
async function asWebos(exe, codecs, { pairPort } = {}) {
  pairPort ??= await freePort()
  const { server, key } = createRequire(import.meta.url)('../../apps/webos/service/relay.js')(pairPort)
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  const before = `window.PalmServiceBridge = function () {
    const reply = (data) => setTimeout(() => this.onservicecallback(JSON.stringify(data)), 30)
    this.cancel = () => {}
    this.call = (uri, params) => {
      if (!/hbchannel/.test(uri)) return reply({ returnValue: true, port: ${server.address().port}, key: '${key}' })
      // The Homebrew Channel of a rooted TV, when a test plugs one in.
      if (window.homebrew) window.homebrew(uri.split('/').pop(), JSON.parse(params), reply)
      else reply({ returnValue: false, errorCode: -1, errorText: 'Service does not exist' })
    }
  }`
  const app = await inBrowser('webos', { exe, file: true, before, codecs, args: codecs ? [] : ['--no-sandbox', '--disable-gpu'] })
  const hide = (page, hidden) => page.eval(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${hidden} }); document.dispatchEvent(new Event('visibilitychange')) })()`)
  return { ...app, pairPort, decoders: 1, together: exe ? 1 : 2, leave: (page) => hide(page, true), comeBack: (page) => hide(page, false), clean: () => { server.close(); app.clean() } }
}

// ---- Android TV --------------------------------------------------------------

const APP = 'app.coaxtv.player'
const REMOTE = {
  ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Enter: 23, Escape: 4, PageUp: 166, PageDown: 167, MediaLast: 229, MediaStop: 86, g: 172, '/': 84,
  ...Object.fromEntries([...'0123456789'].map((n) => [n, 7 + Number(n)])),
}

/**
 * An emulator sits behind a router of its own, where nothing on the network can
 * call it. This answers the computer's calls in its place and carries them in.
 */
async function carryIn(run) {
  const [pairPort, inside] = [await freePort(), await freePort()]
  run('emu', 'redir', 'add', `udp:${inside}:26290`)
  const open = [], forwards = []
  const door = createSocket('udp4')
  door.on('message', (call, caller) => {
    const line = createSocket('udp4')
    open.push(line)
    line.on('message', (answer) => {
      const tv = JSON.parse(answer)
      const port = Number(run('forward', 'tcp:0', `tcp:${tv.port}`))
      forwards.push(port)
      const way = createProbe((from) => {
        const to = connect(port, '127.0.0.1')
        from.pipe(to).pipe(from)
        for (const end of [from, to]) end.on('error', () => { from.destroy(); to.destroy() })
      })
      open.push(way)
      way.listen(0, () => door.send(JSON.stringify({ ...tv, port: way.address().port }), caller.port, caller.address))
    })
    line.send(call, inside, '127.0.0.1')
  })
  await new Promise((ready) => door.bind(pairPort, ready))
  return {
    pairPort,
    close() {
      door.close()
      for (const end of open) end.close()
      for (const port of new Set(forwards)) run('forward', '--remove', `tcp:${port}`)
      run('emu', 'redir', 'del', `udp:${inside}`)
    },
  }
}

/** A device or emulator over adb, driven with real remote keys. */
async function onAndroid() {
  const adb = process.env.ADB ?? join(process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk'), 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
  const run = (...args) => execFileSync(adb, args, { maxBuffer: 1 << 28 })
  const shell = (...args) => run('shell', ...args).toString().trim()
  shell('pm', 'clear', APP)
  /** Raw RGBA screen, cropped to a page rectangle. */
  const grab = (r) => {
    const raw = run('exec-out', 'screencap')
    const [width] = [raw.readUInt32LE(0)]
    const head = raw.length - width * raw.readUInt32LE(4) * 4
    const out = []
    for (let y = Math.ceil(r.top); y < r.bottom; y += 6) for (let x = Math.ceil(r.left); x < r.right; x += 6) out.push(raw[head + (y * width + x) * 4], raw[head + (y * width + x) * 4 + 1], raw[head + (y * width + x) * 4 + 2])
    return out
  }
  let port, remote
  /** A virtual remote with an OK key. Android repeats its keys itself, which `input keyevent` doesn't show. */
  const plugIn = async () => {
    const OK = 353
    const tool = spawn(adb, ['shell', 'uinput', '-'], { stdio: ['pipe', 'ignore', 'inherit'] })
    const send = (command) => tool.stdin.write(`${JSON.stringify({ id: 1, ...command })}\n`)
    send({ command: 'register', name: 'Test remote', vid: 6353, pid: 43981, bus: 'usb', configuration: [{ type: 100, data: [1] }, { type: 101, data: [OK] }] })
    await sleep(1500)
    return { ok: (down) => send({ command: 'inject', events: [1, OK, down, 0, 0, 0] }), unplug: () => { tool.stdin.end(); tool.kill() } }
  }
  let door
  return {
    reach: (p) => `http://10.0.2.2:${p}`,
    /** The debugging link instead of the emulator's own network, which can lose single bytes of a long download. */
    link(mock) {
      run('reverse', `tcp:${mock.port}`, `tcp:${mock.port}`)
      return `http://127.0.0.1:${mock.port}`
    },
    /** Puts the device on one network with this computer: the same provider link works on both. */
    async join(mock) {
      const url = this.link(mock)
      if (run('get-serialno').toString().startsWith('emulator-')) door = await carryIn(run)
      return { url, pairPort: door?.pairPort ?? 26290 }
    },
    async open() {
      port = await freePort()
      const start = () => shell('am', 'start', '-n', `${APP}/.MainActivity`, ...(process.env.COAX_DECODERS ? ['--ei', 'decoders', process.env.COAX_DECODERS] : []))
      const running = () => { try { return shell('pidof', APP) } catch { return '' } }
      start()
      // Clearing the app's data ends its last task a little later, which can take a new one with it.
      await sleep(700)
      if (!running()) start()
      const pid = await until('the app process', running)
      await until('the page', () => { run('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`); return true })
      const page = await attach(port, (t) => t.url.includes('coax.androidplatform.net'))
      await until('the native bridge', () => page.eval(`!!window.coaxPlayerEvent`))
      // Keep the player's own reports, which say what the hardware is doing.
      await page.eval(`(() => {
        const pass = window.coaxPlayerEvent
        window.__players = {}
        window.coaxPlayerEvent = (id, type, data) => {
          const p = window.__players[id] = window.__players[id] || {}
          if (type === 'playing') p.playing = true
          if (type === 'closed') delete window.__players[id]
          if (type === 'state') Object.assign(p, JSON.parse(data))
          pass(id, type, data)
        }
      })()`)
      page.key = async (key) => { shell('input', 'keyevent', String(REMOTE[key])); await sleep(80) }
      page.keys = async (keys) => { shell('input', 'keyevent', ...keys.map((k) => String(REMOTE[k]))); await sleep(80) }
      page.hold = async (ms = 1200) => {
        remote ??= await plugIn()
        remote.ok(1)
        await sleep(ms)
        remote.ok(0)
        await sleep(300)
      }
      page.shot = async (file) => writeFileSync(file, run('exec-out', 'screencap', '-p'))
      // A silent player has its audio track switched off, and reports so.
      page.walls = () => page.eval(`Object.keys(window.__players).map(Number).sort((a, b) => a - b).map((id) => window.__players[id]).map((p) => ({ time: p.playing ? Date.now() / 1000 : 0, width: p.playing ? 1 : 0, muted: !(p.audio || []).some((t) => t.active) }))`)
      page.moving = async (selector, timeout) => {
        const [host] = [selector.replace(/^\.(theatre|dock|guide__stage)$/, '.$1 .theatre__video, .$1 .dock__video, .$1 .card__preview')]
        const state = await until(`${selector} to report playing`, () => page.eval(`Object.values(window.__players).filter((p) => p.playing).pop()`), timeout)
        const box = await page.eval(`(() => { const b = document.querySelector(${JSON.stringify(host)}).getBoundingClientRect(), k = 1920 / innerWidth; return { left: b.left * k, top: b.top * k, right: Math.min(1920, b.right * k), bottom: Math.min(1080, b.bottom * k) } })()`)
        const change = await until(`${selector} to move on screen`, async () => {
          const a = grab(box)
          await sleep(400)
          const b = grab(box)
          const bright = a.reduce((n, v) => n + v, 0) / a.length
          const moved = a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length
          return bright > 4 && moved > 0.15 && { bright: +bright.toFixed(1), moved: +moved.toFixed(2) }
        }, timeout)
        return { ...state, ...change, width: 1, sound: state.silent ? 0 : 1 }
      }
      return page
    },
    async shut(page) {
      page.close()
      remote?.unplug()
      remote = null
      shell('am', 'force-stop', APP)
      run('forward', '--remove', `tcp:${port}`)
      await sleep(500)
    },
    files: () => [],
    async leave() { shell('input', 'keyevent', '3') },
    async comeBack() { shell('am', 'start', '-n', `${APP}/.MainActivity`) },
    /** Everything in the app's private folder, as one archive. */
    archive: () => run('exec-out', 'run-as', APP, 'tar', 'c', '.'),
    clean() {
      door?.close()
      run('reverse', '--remove-all')
      shell('pm', 'clear', APP)
    },
  }
}

export const TARGETS = {
  webos: (_, options) => asWebos(undefined, undefined, options),
  webos5: () => asWebos(process.env.CHROMIUM_68, false),
  webos6: () => asWebos(process.env.CHROMIUM_79, false),
  android: onAndroid,
  web: () => inBrowser('web'),
  webtv: () => inBrowser('web', { query: '?tv' }),
  windows: (_, options) => inWindows(options),
  mac: (_, options) => onMac(options),
}
