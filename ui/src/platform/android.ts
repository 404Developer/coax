import type { CallerEvent, CallerLine, GivingLine } from '../pair'
import type { Net } from '../engine/wasm'
import type { NativeBridge } from '../playback/android'
import { latest, type Release, type Updates } from '../updates'

declare global {
  interface Window {
    coaxPairEvent?: (id: number, type: CallerEvent['type'], line: string) => void
    coaxUpdateEvent?: (type: 'part' | 'failed' | 'declined', value: string) => void
  }
}

/** Other devices, by way of Pairing.kt: those that call this TV, and those it looks for. */
export const androidCallers = (native: NativeBridge): CallerLine & GivingLine => ({
  name: native.deviceName(),
  listen(on) {
    window.coaxPairEvent = (id, type, line) => on({ id, type, line })
    native.pairing(true)
  },
  seek(on) {
    window.coaxPairEvent = (id, type, line) => on({ id, type, line })
    native.giving()
  },
  open: (id, address, port) => native.pairOpen(id, address, port),
  rest() {
    window.coaxPairEvent = undefined
    native.pairing(false)
  },
  send: (id, line) => native.pairSend(id, line),
  close: (id) => native.pairClose(id),
})

/** Updater.kt downloads it; Android checks who signed it and may ask the viewer. */
export function androidUpdates(native: NativeBridge, net: Net): Updates {
  let found: Release | null = null
  return {
    async check() {
      found = await latest(net)
      return found?.android ? found.version : null
    },
    install: (on) => new Promise((_, reject) => {
      window.coaxUpdateEvent = (type, value) => {
        if (type === 'part') return on(Number(value))
        window.coaxUpdateEvent = undefined
        reject(new Error(type === 'declined' ? "The update wasn't allowed. Coax is unchanged." : "The update couldn't be installed. Coax is unchanged."))
      }
      native.update(found!.android!.url)
    }),
  }
}
