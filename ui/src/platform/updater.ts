import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { Updates } from '../updates'

/** Windows and Mac: the work is in apps/desktop/src/update.rs. */
export const updater: Updates = {
  check: () => invoke<string | null>('update_check'),
  async install(on) {
    const stop = await listen<{ done: number; size: number | null }>('update', ({ payload }) => on(payload.size ? payload.done / payload.size : 0))
    try {
      // Coax closes before this returns, unless something went wrong.
      await invoke('update_install')
    } finally {
      stop()
    }
  },
}
