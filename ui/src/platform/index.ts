import type { Engine } from '../engine/types'
import type { Backend } from '../playback/manager'
import type { Classify } from '../playback/mse'
import type { Net } from '../engine/wasm'
import { Giver, type CallerLine, type DeviceFinder, type Receiver } from '../pair'
import type { Updates } from '../updates'

export interface Platform {
  name: typeof __PLATFORM__
  engine: Engine
  backend(classify: Classify): Backend
  /** Remote-first devices start in key mode and hide pointer-only affordances. */
  tv: boolean
  exit(): void
  /** Finds devices to copy sources to. */
  finder?: DeviceFinder
  /** On a computer: another device that wants to do that. */
  receiver?: Receiver
  /** On a TV: other devices that want to do that. */
  callers?: CallerLine
  updates?: Updates
  /** Whether the screen follows the channel's own rate of pictures. */
  matchRate?(on: boolean): void
  fullscreen?: { toggle(): Promise<void>; enter(): Promise<void>; leave(): Promise<boolean> }
  /** On a computer: picture in picture. */
  pip?: SmallWindow
}

export interface SmallWindow {
  enter(): Promise<void>
  /** Back to how the window was, or `away`: out of sight, to open like that later. */
  leave(away: boolean): Promise<void>
  /** The viewer has taken hold of the picture to move it. */
  drag(): void
  /** Somebody opened Coax while it was running. */
  onagain(then: () => void): void
}

// The engine's own cache would write private links to disk.
const direct: Net = { get: (url, headers) => fetch(url, { headers: strip(headers), cache: 'no-store' }) }

/** Browsers refuse to set some headers; requests still work without them. */
function strip(headers: Record<string, string>) {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !['user-agent', 'referer'].includes(key.toLowerCase())))
}

async function desktop(): Promise<Platform> {
  const [{ TauriEngine }, { MseBackend }, { deviceFinder, receiver }, { getCurrentWindow }, { updater }, { smallWindow }] = await Promise.all([
    import('../engine/tauri'), import('../playback/mse'), import('./finder'), import('@tauri-apps/api/window'), import('./updater'), import('./pip'),
  ])
  const win = getCurrentWindow()
  return {
    name: 'desktop',
    tv: false,
    engine: new TauriEngine(),
    backend: (classify) => new MseBackend(9, true, classify),
    exit: () => void win.close(),
    finder: deviceFinder(),
    receiver: receiver(),
    updates: updater,
    fullscreen: {
      toggle: async () => win.setFullscreen(!(await win.isFullscreen())),
      enter: () => win.setFullscreen(true),
      leave: async () => {
        const was = await win.isFullscreen()
        if (was) await win.setFullscreen(false)
        return was
      },
    },
    pip: smallWindow(),
  }
}

async function android(): Promise<Platform> {
  const [{ AndroidBackend }, { androidCallers, androidUpdates }, { WasmEngine }] = await Promise.all([import('../playback/android'), import('./android'), import('../engine/wasm')])
  const native = window.CoaxNative!
  const callers = androidCallers(native)
  // The shell answers this same-origin path, following redirects and sending
  // the headers a page may not set.
  const net: Net = {
    get: (url, headers) => fetch(`/__net__?u=${encodeURIComponent(url)}&h=${encodeURIComponent(JSON.stringify(headers))}`, { cache: 'no-store' }),
  }
  const engine = new WasmEngine(net, ['native'])
  return {
    name: 'android',
    tv: true,
    engine,
    finder: new Giver(callers, (method, params) => engine.call(method, params)),
    backend: (classify) => new AndroidBackend(native, classify),
    exit: () => native.exit(),
    callers,
    updates: androidUpdates(native, net),
    matchRate: (on) => native.match(on),
  }
}

async function webos(): Promise<Platform> {
  const [{ WebosBackend }, { webosNet, webosCallers, webosUpdates, exitApp }, { WasmEngine }] = await Promise.all([import('../playback/webos'), import('./webos'), import('../engine/wasm')])
  const net = webosNet(direct)
  const engine = new WasmEngine(net, ['native', 'mse'])
  const callers = webosCallers()
  return {
    name: 'webos',
    tv: true,
    engine,
    finder: new Giver(callers, (method, params) => engine.call(method, params)),
    backend: (classify) => new WebosBackend(classify),
    exit: exitApp,
    callers,
    updates: webosUpdates(net),
  }
}

async function web(): Promise<Platform> {
  const [{ MseBackend }, { WasmEngine }] = await Promise.all([import('../playback/mse'), import('../engine/wasm')])
  return {
    name: 'web',
    tv: new URLSearchParams(location.search).has('tv'),
    engine: new WasmEngine(direct, ['mse']),
    // Browsers open six connections to one server at most, and pictures need some.
    backend: (classify) => new MseBackend(5, false, classify),
    exit: () => {},
  }
}

export function loadPlatform(): Promise<Platform> {
  if (__PLATFORM__ === 'desktop') return desktop()
  if (__PLATFORM__ === 'android') return android()
  if (__PLATFORM__ === 'webos') return webos()
  return web()
}
