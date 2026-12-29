import type { CallerEvent, CallerLine } from '../pair'
import type { NativeBridge } from '../playback/android'

declare global {
  interface Window { coaxPairEvent?: (id: number, type: CallerEvent['type'], line: string) => void }
}

/** Computers that call this TV, by way of Pairing.kt. */
export const androidCallers = (native: NativeBridge): CallerLine => ({
  listen(on) {
    window.coaxPairEvent = (id, type, line) => on({ id, type, line })
    native.pairing(true)
  },
  rest() {
    window.coaxPairEvent = undefined
    native.pairing(false)
  },
  send: (id, line) => native.pairSend(id, line),
  close: (id) => native.pairClose(id),
})
