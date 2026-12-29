import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { PairProblem, type Tv, type TvFinder } from '../pair'

type PairEvent = ({ type: 'found' } & Tv) | { type: 'ended'; id: string }

/** Windows: the network side is in apps/desktop/src/pair.rs. */
export function tvFinder(): TvFinder {
  let on: (event: PairEvent) => void = () => {}
  let listening: Promise<unknown> | null = null
  return {
    async search(found, ended) {
      on = (event) => (event.type === 'found' ? found({ id: event.id, name: event.name, address: event.address }) : ended(event.id))
      listening ??= listen<PairEvent>('pair', ({ payload }) => on(payload))
      await listening
      await invoke('pair_search')
    },
    connect: (id) => invoke('pair_connect', { id }),
    async send(code) {
      try {
        return await invoke<string[]>('pair_send', { code })
      } catch (error) {
        const { message, wrong } = error as { message?: string; wrong?: boolean }
        throw new PairProblem(message ?? String(error), wrong)
      }
    },
    stop() {
      on = () => {}
      void invoke('pair_stop')
    },
  }
}
