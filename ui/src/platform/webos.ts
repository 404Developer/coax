import type { Net } from '../engine/wasm'
import type { CallerEvent, CallerLine, GivingLine } from '../pair'
import { latest, type Release, type Updates } from '../updates'

interface LunaRequest { onservicecallback: (message: string) => void; call(uri: string, params: string): void; cancel(): void }
declare global {
  interface Window {
    PalmServiceBridge?: new () => LunaRequest
    webOSSystem?: { platformBack?(): void }
    PalmSystem?: { platformBack?(): void }
  }
}

const SERVICE = 'luna://app.coaxtv.player.service'

/** Starts the bundled service, which relays downloads the page may not make. */
let relay: Promise<string | null> | null = null
function startRelay(): Promise<string | null> {
  relay ??= new Promise((resolve) => {
    if (!window.PalmServiceBridge) return resolve(null)
    const bridge = new window.PalmServiceBridge()
    const timer = setTimeout(() => resolve(null), 6000)
    bridge.onservicecallback = (message) => {
      clearTimeout(timer)
      const reply = JSON.parse(message) as { port?: number; key?: string }
      resolve(reply.port ? `http://127.0.0.1:${reply.port}/${reply.key}` : null)
    }
    // A subscription keeps the service alive while Coax runs.
    bridge.call(`${SERVICE}/start`, JSON.stringify({ subscribe: true }))
  })
  return relay
}

/** Swaps a link for a local address that says nothing about it. */
async function through(url: string, headers: Record<string, string>, type?: string) {
  const base = await startRelay()
  if (!base) return null
  try {
    const reply = await fetch(base, { method: 'POST', body: JSON.stringify({ url, headers, type }), cache: 'no-store' })
    return reply.ok ? `${base}/${await reply.text()}` : null
  } catch {
    return null
  }
}

/**
 * Packaged apps can usually read other origins directly, but that differs
 * between webOS versions, so a refused request goes through the relay.
 */
export function webosNet(direct: Net): Net {
  return {
    async get(url, headers) {
      const custom = Object.keys(headers).length > 0
      if (!custom) {
        try {
          return await direct.get(url, headers)
        } catch {
          // Blocked or offline; the relay tells the two apart.
        }
      }
      const address = await through(url, headers)
      return address ? fetch(address, { cache: 'no-store' }) : direct.get(url, headers)
    },
    relay: through,
  }
}

/** Other devices, by way of the service's pair.js: those that call this TV, and those it looks for. */
export function webosCallers(): CallerLine & GivingLine {
  let events: EventSource | null = null
  /** The last wish counts: the service may take a while to start. */
  let wish = 0
  // One at a time, or a goodbye could overtake the line before it.
  let last: Promise<unknown> = Promise.resolve()
  const post = (say: { id: number; open?: { address: string; port: number }; line?: string; close?: boolean }) => {
    last = last.then(async () => fetch(`${await startRelay()}/pair`, { method: 'POST', body: JSON.stringify(say) })).catch(() => {})
  }
  const hear = (path: string, on: (event: CallerEvent) => void) => {
    const mine = ++wish
    void startRelay().then((base) => {
      if (!base || mine !== wish) return
      events?.close()
      events = new EventSource(`${base}/${path}`)
      events.onmessage = ({ data }) => on(JSON.parse(data) as CallerEvent)
    })
  }
  return {
    name: 'LG TV',
    listen: (on) => hear('pair', on),
    seek: (on) => hear('pair/give', on),
    open: (id, address, port) => post({ id, open: { address, port } }),
    rest() {
      wish++
      events?.close()
      events = null
    },
    send: (id, line) => post({ id, line }),
    close: (id) => post({ id, close: true }),
  }
}

/** On rooted TVs this installs apps for others: https://github.com/webosbrew/webos-homebrew-channel#luna-service */
const HOMEBREW = 'luna://org.webosbrew.hbchannel.service'

interface HomebrewReply { returnValue?: boolean; errorText?: string; progress?: number; finished?: boolean }

function homebrew(method: string, params: object, on: (reply: HomebrewReply) => void) {
  const bridge = new window.PalmServiceBridge!()
  bridge.onservicecallback = (message) => on(JSON.parse(message) as HomebrewReply)
  bridge.call(`${HOMEBREW}/${method}`, JSON.stringify(params))
  return bridge
}

const rooted = () => new Promise<boolean>((resolve) => {
  if (!window.PalmServiceBridge) return resolve(false)
  setTimeout(() => resolve(false), 6000)
  homebrew('checkRoot', {}, (reply) => resolve(reply.returnValue === true))
})

/** A Developer Mode app can't replace itself, so without root this only says that there is something new. */
export function webosUpdates(net: Net): Updates {
  let found: Release | null = null
  let running: LunaRequest | null = null
  const install = (on: (part: number) => void) => new Promise<void>((resolve, reject) => {
    const { url, sha256 } = found!.webos!
    // The TV closes Coax while it installs, so a good end is rarely heard.
    running = homebrew('install', { ipkUrl: url, ipkHash: sha256, subscribe: true }, (reply) => {
      if (reply.returnValue === false || reply.errorText) {
        running?.cancel()
        reject(new Error("The TV couldn't install the update. Coax is unchanged."))
      } else if (reply.finished) resolve()
      else if (reply.progress !== undefined) on(reply.progress / 100)
    })
  })
  const updates: Updates = {
    async check() {
      found = await latest(net)
      updates.install = found?.webos && (await rooted()) ? install : undefined
      return found?.version ?? null
    },
  }
  return updates
}

export function exitApp() {
  const system = window.webOSSystem ?? window.PalmSystem
  if (system?.platformBack) system.platformBack()
  else window.close()
}
