import type { Net } from '../engine/wasm'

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

export function exitApp() {
  const system = window.webOSSystem ?? window.PalmSystem
  if (system?.platformBack) system.platformBack()
  else window.close()
}
