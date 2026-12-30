import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { PairProblem, type CallerEvent, type Device, type DeviceFinder, type Receiver } from '../pair'

type PairEvent = ({ type: 'found' } & Device) | { type: 'ended'; id: string }

/** Passes on what the host says, to whoever wants to know at the time. */
function events<T>(name: string) {
  let on: ((event: T) => void) | null = null
  let listening: Promise<unknown> | null = null
  return async (next: ((event: T) => void) | null) => {
    on = next
    if (next) await (listening ??= listen<T>(name, ({ payload }) => on?.(payload)))
  }
}
/** Sending and receiving take turns, so they share this one. */
const problems = events<string>('pair-problem')

/** Sending: the network side is in apps/desktop/src/pair.rs. */
export function deviceFinder(): DeviceFinder {
  const devices = events<PairEvent>('pair')
  return {
    async search({ found, ended, problem }) {
      await Promise.all([devices((event) => (event.type === 'found' ? found(event) : ended(event.id))), problems(problem)])
      await invoke('pair_search')
    },
    connect: (id) => invoke('pair_connect', { id }),
    async send(code, sources) {
      try {
        return await invoke<string[]>('pair_send', { code, sources })
      } catch (error) {
        const { message, wrong } = error as { message?: string; wrong?: boolean }
        throw new PairProblem(message ?? String(error), wrong)
      }
    },
    stop() {
      void devices(null)
      void problems(null)
      void invoke('pair_stop')
    },
  }
}

/** Receiving: the network side is in apps/desktop/src/receive.rs. */
export function receiver(): Receiver {
  const lines = events<CallerEvent>('pair-line')
  let ready: Promise<void> = Promise.resolve()
  return {
    listen(on) { ready = lines(on) },
    async begin(ask, problem) {
      await Promise.all([ready, problems(problem)])
      const { name, must_ask: mustAsk } = await invoke<{ name: string; must_ask: boolean }>('receive_listen', { ask })
      return { name, mustAsk }
    },
    rest() {
      void lines(null)
      void problems(null)
      void invoke('receive_rest')
    },
    send: (id, line) => void invoke('receive_say', { id, line }),
    close: (id) => void invoke('receive_hang_up', { id }),
  }
}
